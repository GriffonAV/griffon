use std::collections::HashMap;
use std::io::ErrorKind;
use std::sync::Mutex;
use std::time::Duration;

use futures_util::future::{Either, select};
use futures_util::{StreamExt, pin_mut, stream};
use semver::{Version, VersionReq};
use zbus::blocking::Connection;
use zbus::zvariant::OwnedObjectPath;

use crate::api::{
    BooleanAttributeId, PlatformProfile, SUPPORTED_ASUSD, SelectOption, SystemCapabilities,
    SystemState,
};

use super::{
    AsusdBackend, BackendError, BackendErrorKind, DetectedSystem, SignalKeepRunning,
    SignalPublisher, SignalSource, SignalUpdate,
};

const SERVICE: &str = "xyz.ljones.Asusd";
const PLATFORM_PATH: &str = "/xyz/ljones";
const OBJECT_MANAGER_PATH: &str = "/";
const ARMOURY_INTERFACE: &str = "xyz.ljones.AsusArmoury";
const ARMOURY_PATH_PREFIX: &str = "/xyz/ljones/asus_armoury/";
const METHOD_TIMEOUT: Duration = Duration::from_secs(2);

#[zbus::proxy(
    interface = "xyz.ljones.Platform",
    default_service = "xyz.ljones.Asusd",
    default_path = "/xyz/ljones"
)]
trait Platform {
    #[zbus(property)]
    fn version(&self) -> zbus::Result<String>;

    fn supported_properties(&self) -> zbus::Result<Vec<String>>;

    #[zbus(property)]
    fn platform_profile_choices(&self) -> zbus::Result<Vec<u32>>;

    #[zbus(property)]
    fn platform_profile(&self) -> zbus::Result<u32>;

    #[zbus(property)]
    fn set_platform_profile(&self, value: u32) -> zbus::Result<()>;

    #[zbus(property)]
    fn charge_control_end_threshold(&self) -> zbus::Result<u8>;

    #[zbus(property)]
    fn set_charge_control_end_threshold(&self, value: u8) -> zbus::Result<()>;
}

#[zbus::proxy(
    interface = "xyz.ljones.AsusArmoury",
    default_service = "xyz.ljones.Asusd"
)]
trait AsusArmoury {
    #[zbus(property)]
    fn name(&self) -> zbus::Result<String>;

    #[zbus(property)]
    fn available_attrs(&self) -> zbus::Result<Vec<String>>;

    #[zbus(property)]
    fn current_value(&self) -> zbus::Result<i32>;

    #[zbus(property)]
    fn set_current_value(&self, value: i32) -> zbus::Result<()>;

    #[zbus(property)]
    fn min_value(&self) -> zbus::Result<i32>;

    #[zbus(property)]
    fn max_value(&self) -> zbus::Result<i32>;

    #[zbus(property)]
    fn possible_values(&self) -> zbus::Result<Vec<i32>>;

    #[zbus(property)]
    fn scalar_increment(&self) -> zbus::Result<i32>;
}

#[derive(Clone, Debug, Default)]
struct CapabilityRegistry {
    booleans: HashMap<BooleanAttributeId, OwnedObjectPath>,
}

pub struct DbusAsusdBackend {
    connection: Mutex<Option<Connection>>,
    registry: Mutex<CapabilityRegistry>,
}

impl Default for DbusAsusdBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl DbusAsusdBackend {
    pub fn new() -> Self {
        Self {
            connection: Mutex::new(None),
            registry: Mutex::new(CapabilityRegistry::default()),
        }
    }

    fn connect() -> Result<Connection, BackendError> {
        zbus::blocking::connection::Builder::system()
            .map_err(map_zbus_error)?
            .method_timeout(METHOD_TIMEOUT)
            .build()
            .map_err(map_zbus_error)
    }

    fn with_connection<T>(
        &self,
        operation: impl FnOnce(&Connection) -> Result<T, BackendError>,
    ) -> Result<T, BackendError> {
        let mut guard = self.connection.lock().map_err(|_| backend_failure())?;
        if guard.is_none() {
            *guard = Some(Self::connect()?);
        }
        operation(guard.as_ref().expect("connection initialized"))
    }

    fn armoury_proxy<'a>(
        connection: &'a Connection,
        path: &OwnedObjectPath,
    ) -> Result<AsusArmouryProxyBlocking<'a>, BackendError> {
        AsusArmouryProxyBlocking::builder(connection)
            .path(path.clone())
            .map_err(map_zbus_error)?
            .build()
            .map_err(map_zbus_error)
    }

    fn read_boolean(connection: &Connection, path: &OwnedObjectPath) -> Result<bool, BackendError> {
        normalize_boolean_value(
            Self::armoury_proxy(connection, path)?
                .current_value()
                .map_err(map_zbus_error)?,
        )
    }
}

impl AsusdBackend for DbusAsusdBackend {
    fn probe(&self) -> Result<DetectedSystem, BackendError> {
        self.with_connection(|connection| {
            let platform = PlatformProxyBlocking::new(connection).map_err(map_zbus_error)?;
            let version = platform.version().map_err(map_zbus_error)?;
            ensure_supported_version(&version)?;
            let supported = platform.supported_properties().map_err(map_zbus_error)?;
            let mut capabilities = capabilities_from_platform_properties(&supported);

            if capabilities.has_platform_profile {
                capabilities.platform_profiles = normalize_profile_choices(
                    &platform
                        .platform_profile_choices()
                        .map_err(map_zbus_error)?,
                );
                if capabilities.platform_profiles.is_empty() {
                    capabilities.has_platform_profile = false;
                }
            }

            let manager = zbus::blocking::fdo::ObjectManagerProxy::builder(connection)
                .destination(SERVICE)
                .map_err(map_zbus_error)?
                .path(OBJECT_MANAGER_PATH)
                .map_err(map_zbus_error)?
                .build()
                .map_err(map_zbus_error)?;
            let objects = manager
                .get_managed_objects()
                .map_err(|error| map_error_name(&error.to_string(), false))?;

            let mut registry = CapabilityRegistry::default();
            for (path, interfaces) in objects {
                if !is_armoury_object(
                    path.as_str(),
                    interfaces
                        .keys()
                        .any(|name| name.as_str() == ARMOURY_INTERFACE),
                ) {
                    continue;
                }
                let proxy = Self::armoury_proxy(connection, &path)?;
                let Ok(name) = proxy.name() else { continue };
                let Some(id) = normalize_boolean_attribute_name(&name) else {
                    continue;
                };
                let metadata = (
                    proxy.available_attrs(),
                    proxy.current_value(),
                    proxy.min_value(),
                    proxy.max_value(),
                    proxy.possible_values(),
                    proxy.scalar_increment(),
                );
                let (Ok(available), Ok(current), Ok(min), Ok(max), Ok(possible), Ok(increment)) =
                    metadata
                else {
                    continue;
                };
                if normalize_boolean_metadata(&available, current, min, max, &possible, increment)
                    .is_some()
                {
                    registry.booleans.insert(id, path);
                }
            }

            capabilities.has_panel_overdrive = registry
                .booleans
                .contains_key(&BooleanAttributeId::PanelOverdrive);
            capabilities.has_boot_sound = registry
                .booleans
                .contains_key(&BooleanAttributeId::BootSound);
            *self.registry.lock().map_err(|_| backend_failure())? = registry;

            Ok(DetectedSystem {
                version,
                capabilities,
            })
        })
    }

    fn read_system(&self, capabilities: &SystemCapabilities) -> Result<SystemState, BackendError> {
        self.with_connection(|connection| {
            let platform = PlatformProxyBlocking::new(connection).map_err(map_zbus_error)?;
            let registry = self.registry.lock().map_err(|_| backend_failure())?.clone();
            Ok(SystemState {
                platform_profile: if capabilities.has_platform_profile {
                    Some(
                        PlatformProfile::try_from(
                            platform.platform_profile().map_err(map_zbus_error)?,
                        )
                        .map_err(|_| {
                            malformed_response("asusd returned an unknown platform profile")
                        })?,
                    )
                } else {
                    None
                },
                charge_limit: if capabilities.has_charge_limit {
                    Some(normalize_charge_limit(
                        platform
                            .charge_control_end_threshold()
                            .map_err(map_zbus_error)?,
                    )?)
                } else {
                    None
                },
                panel_overdrive: if capabilities.has_panel_overdrive {
                    Some(Self::read_boolean(
                        connection,
                        boolean_path(&registry, BooleanAttributeId::PanelOverdrive)?,
                    )?)
                } else {
                    None
                },
                boot_sound: if capabilities.has_boot_sound {
                    Some(Self::read_boolean(
                        connection,
                        boolean_path(&registry, BooleanAttributeId::BootSound)?,
                    )?)
                } else {
                    None
                },
            })
        })
    }

    fn set_platform_profile(&self, value: PlatformProfile) -> Result<(), BackendError> {
        self.with_connection(|connection| {
            PlatformProxyBlocking::new(connection)
                .map_err(map_zbus_error)?
                .set_platform_profile(value.dbus_value())
                .map_err(map_zbus_error)
        })
    }

    fn set_charge_limit(&self, value: u8) -> Result<(), BackendError> {
        self.with_connection(|connection| {
            PlatformProxyBlocking::new(connection)
                .map_err(map_zbus_error)?
                .set_charge_control_end_threshold(value)
                .map_err(map_zbus_error)
        })
    }

    fn set_boolean_attribute(
        &self,
        id: BooleanAttributeId,
        enabled: bool,
    ) -> Result<(), BackendError> {
        self.with_connection(|connection| {
            let registry = self.registry.lock().map_err(|_| backend_failure())?.clone();
            Self::armoury_proxy(connection, boolean_path(&registry, id)?)?
                .set_current_value(i32::from(enabled))
                .map_err(map_zbus_error)
        })
    }

    fn signal_source(
        &self,
        _capabilities: &SystemCapabilities,
    ) -> Result<Box<dyn SignalSource>, BackendError> {
        let registry = self.registry.lock().map_err(|_| backend_failure())?.clone();
        let mut paths = vec![PLATFORM_PATH.to_string()];
        paths.extend(registry.booleans.values().map(ToString::to_string));
        Ok(Box::new(DbusSignalSource { paths }))
    }
}

struct DbusSignalSource {
    paths: Vec<String>,
}

impl SignalSource for DbusSignalSource {
    fn run(
        self: Box<Self>,
        keep_running: SignalKeepRunning,
        publish: SignalPublisher,
    ) -> Result<(), BackendError> {
        async_io::block_on(async move {
            let connection = zbus::connection::Builder::system()
                .map_err(map_zbus_error)?
                .method_timeout(METHOD_TIMEOUT)
                .build()
                .await
                .map_err(map_zbus_error)?;
            let properties_rule = "type='signal',sender='xyz.ljones.Asusd',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path_namespace='/xyz/ljones'";
            let owner_rule = "type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='xyz.ljones.Asusd'";
            let properties =
                zbus::MessageStream::for_match_rule(properties_rule, &connection, Some(32))
                    .await
                    .map_err(map_zbus_error)?;
            let owners = zbus::MessageStream::for_match_rule(owner_rule, &connection, Some(32))
                .await
                .map_err(map_zbus_error)?;
            let messages = stream::select(properties, owners);
            pin_mut!(messages);

            while keep_running() {
                let next = messages.next();
                let timer = async_io::Timer::after(Duration::from_millis(250));
                pin_mut!(next, timer);
                if let Either::Left((message, _)) = select(next, timer).await {
                    let Some(message) = message else {
                        return Err(signal_stream_ended());
                    };
                    let message = message.map_err(map_zbus_error)?;
                    let header = message.header();
                    let member = header.member().map(ToString::to_string);
                    match member.as_deref() {
                        Some("NameOwnerChanged") => {
                            if let Ok((name, _old_owner, new_owner)) =
                                message.body().deserialize::<(String, String, String)>()
                                && name == SERVICE
                                && new_owner.is_empty()
                            {
                                publish(SignalUpdate::ServiceUnavailable);
                                break;
                            }
                        }
                        Some("PropertiesChanged") => {
                            let path = header.path().map(ToString::to_string);
                            if path.as_ref().is_some_and(|path| self.paths.contains(path)) {
                                // Property payloads are reconciled through the typed proxies. This
                                // avoids guessing a value when a signal is invalidated or malformed.
                                publish(SignalUpdate::Dirty);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(())
        })
    }
}

fn boolean_path(
    registry: &CapabilityRegistry,
    id: BooleanAttributeId,
) -> Result<&OwnedObjectPath, BackendError> {
    registry.booleans.get(&id).ok_or_else(|| {
        BackendError::new(
            BackendErrorKind::UnsupportedCapability,
            "This control is not available on the current system",
        )
    })
}

fn ensure_supported_version(raw: &str) -> Result<Version, BackendError> {
    let version = Version::parse(raw).map_err(|_| {
        BackendError::new(
            BackendErrorKind::IncompatibleService,
            "The installed asusd version is not compatible",
        )
    })?;
    let requirement = VersionReq::parse(SUPPORTED_ASUSD).expect("static version requirement");
    if requirement.matches(&version) {
        Ok(version)
    } else {
        Err(BackendError::new(
            BackendErrorKind::IncompatibleService,
            "The installed asusd version is not compatible",
        ))
    }
}

fn capabilities_from_platform_properties(properties: &[String]) -> SystemCapabilities {
    SystemCapabilities {
        has_platform_profile: properties.iter().any(|value| value == "ThrottlePolicy"),
        has_charge_limit: properties
            .iter()
            .any(|value| value == "ChargeControlEndThreshold"),
        ..SystemCapabilities::default()
    }
}

fn normalize_profile_choices(values: &[u32]) -> Vec<SelectOption> {
    values
        .iter()
        .filter_map(|value| PlatformProfile::try_from(*value).ok())
        .map(|profile| SelectOption {
            label: profile_label(profile).to_string(),
            value: profile.wire_name().to_string(),
        })
        .collect()
}

const fn profile_label(profile: PlatformProfile) -> &'static str {
    match profile {
        PlatformProfile::Balanced => "Balanced",
        PlatformProfile::Performance => "Performance",
        PlatformProfile::Quiet => "Quiet",
        PlatformProfile::LowPower => "Low power",
        PlatformProfile::Custom => "Custom",
    }
}

fn is_armoury_object(path: &str, has_interface: bool) -> bool {
    has_interface && path.starts_with(ARMOURY_PATH_PREFIX)
}

fn normalize_boolean_attribute_name(name: &str) -> Option<BooleanAttributeId> {
    match name {
        "PanelOverdrive" => Some(BooleanAttributeId::PanelOverdrive),
        "BootSound" => Some(BooleanAttributeId::BootSound),
        _ => None,
    }
}

fn normalize_boolean_metadata(
    available: &[String],
    current: i32,
    min: i32,
    max: i32,
    possible: &[i32],
    increment: i32,
) -> Option<bool> {
    let exposes_current = available
        .iter()
        .any(|name| name == "CurrentValue" || name == "current_value");
    let boolean_range =
        (min == 0 && max == 1 && increment == 1) || possible == [0, 1] || possible == [1, 0];
    if exposes_current && boolean_range {
        normalize_boolean_value(current).ok()
    } else {
        None
    }
}

fn normalize_boolean_value(value: i32) -> Result<bool, BackendError> {
    match value {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(malformed_response(
            "asusd returned a malformed boolean value",
        )),
    }
}

fn normalize_charge_limit(value: u8) -> Result<u8, BackendError> {
    if (20..=100).contains(&value) {
        Ok(value)
    } else {
        Err(malformed_response(
            "asusd returned a malformed charge limit",
        ))
    }
}

fn map_zbus_error(error: zbus::Error) -> BackendError {
    match &error {
        zbus::Error::InputOutput(io) if io.kind() == ErrorKind::TimedOut => {
            map_error_name("timeout", true)
        }
        zbus::Error::MethodError(name, _, _) => map_error_name(name.as_str(), false),
        zbus::Error::FDO(inner) => map_error_name(&inner.to_string(), false),
        _ => map_error_name(&error.to_string(), false),
    }
}

fn map_error_name(name: &str, timed_out: bool) -> BackendError {
    if timed_out {
        return BackendError::new(BackendErrorKind::Timeout, "asusd did not respond in time");
    }
    if name.contains("ServiceUnknown") || name.contains("NameHasNoOwner") {
        BackendError::new(BackendErrorKind::MissingService, "asusd is not available")
    } else if name.contains("AccessDenied") || name.contains("AuthFailed") {
        BackendError::new(
            BackendErrorKind::PermissionDenied,
            "Permission to access asusd was denied",
        )
    } else {
        backend_failure()
    }
}

fn malformed_response(message: &str) -> BackendError {
    BackendError::new(BackendErrorKind::MalformedResponse, message)
}

fn backend_failure() -> BackendError {
    BackendError::new(
        BackendErrorKind::BackendFailure,
        "The ASUS control service could not complete the request",
    )
}

fn signal_stream_ended() -> BackendError {
    BackendError::new(
        BackendErrorKind::BackendFailure,
        "The asusd signal stream ended",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_version_boundaries_are_strict() {
        assert!(ensure_supported_version("6.3.8").is_ok());
        assert!(ensure_supported_version("6.5.0").is_ok());
        assert!(ensure_supported_version("6.5.99").is_ok());
        for invalid in ["6.3.7", "6.6.0", "not-semver"] {
            assert_eq!(
                ensure_supported_version(invalid).unwrap_err().kind,
                BackendErrorKind::IncompatibleService
            );
        }
    }

    #[test]
    fn profile_values_are_allowlisted_without_fallback() {
        assert_eq!(normalize_profile_choices(&[0, 1, 2, 3, 4]).len(), 5);
        assert!(normalize_profile_choices(&[5]).is_empty());
    }

    #[test]
    fn platform_property_names_are_exact() {
        let capabilities = capabilities_from_platform_properties(&[
            "ThrottlePolicy".to_string(),
            "ChargeControlEndThreshold".to_string(),
        ]);
        assert!(capabilities.has_platform_profile);
        assert!(capabilities.has_charge_limit);
        assert!(
            !capabilities_from_platform_properties(&["PlatformProfile".to_string()])
                .has_platform_profile
        );
    }

    #[test]
    fn armoury_objects_must_be_in_namespace_and_have_the_interface() {
        assert_eq!(OBJECT_MANAGER_PATH, "/");
        assert!(is_armoury_object(
            "/xyz/ljones/asus_armoury/panel_overdrive",
            true
        ));
        assert!(!is_armoury_object("/arbitrary/panel_overdrive", true));
        assert!(!is_armoury_object(
            "/xyz/ljones/asus_armoury/panel_overdrive",
            false
        ));
    }

    #[test]
    fn upstream_armoury_names_map_to_the_closed_internal_allowlist() {
        assert_eq!(
            normalize_boolean_attribute_name("PanelOverdrive"),
            Some(BooleanAttributeId::PanelOverdrive)
        );
        assert_eq!(
            normalize_boolean_attribute_name("BootSound"),
            Some(BooleanAttributeId::BootSound)
        );
        assert_eq!(normalize_boolean_attribute_name("panel_overdrive"), None);
        assert_eq!(normalize_boolean_attribute_name("ArbitraryPath"), None);
    }

    #[test]
    fn boolean_metadata_accepts_only_zero_or_one() {
        let attrs = vec!["CurrentValue".to_string()];
        assert_eq!(
            normalize_boolean_metadata(&attrs, 0, 0, 1, &[], 1),
            Some(false)
        );
        assert_eq!(
            normalize_boolean_metadata(&attrs, 1, 0, 1, &[], 1),
            Some(true)
        );
        assert_eq!(normalize_boolean_metadata(&attrs, 2, 0, 1, &[], 1), None);
        assert_eq!(normalize_boolean_metadata(&attrs, 1, -1, -1, &[], -1), None);
    }

    #[test]
    fn charge_limit_accepts_only_the_public_control_range() {
        assert_eq!(normalize_charge_limit(20).unwrap(), 20);
        assert_eq!(normalize_charge_limit(100).unwrap(), 100);
        assert_eq!(
            normalize_charge_limit(19).unwrap_err().kind,
            BackendErrorKind::MalformedResponse
        );
        assert_eq!(
            normalize_charge_limit(101).unwrap_err().kind,
            BackendErrorKind::MalformedResponse
        );
    }

    #[test]
    fn dbus_errors_map_to_safe_kinds_and_messages() {
        assert_eq!(
            map_error_name("org.freedesktop.DBus.Error.ServiceUnknown", false).kind,
            BackendErrorKind::MissingService
        );
        assert_eq!(
            map_error_name("org.freedesktop.DBus.Error.NameHasNoOwner", false).kind,
            BackendErrorKind::MissingService
        );
        assert_eq!(
            map_error_name("org.freedesktop.DBus.Error.AccessDenied", false).kind,
            BackendErrorKind::PermissionDenied
        );
        assert_eq!(
            map_error_name("anything", true).kind,
            BackendErrorKind::Timeout
        );
        assert!(
            !map_error_name("secret payload", false)
                .message
                .contains("secret payload")
        );
    }

    #[test]
    fn ended_signal_stream_is_a_bounded_fallback_error() {
        let error = signal_stream_ended();
        assert_eq!(error.kind, BackendErrorKind::BackendFailure);
        assert_eq!(error.message, "The asusd signal stream ended");
    }
}
