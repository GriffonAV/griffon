use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use plugin_sdk::PluginError;
use serde::Serialize;

use crate::api::{
    AsusResponse, Availability, BooleanAttributeId, Freshness, Modules, PlatformProfile,
    SUPPORTED_ASUSD, ServiceInfo, SetBooleanArgs, SetValueArgs, SystemCapabilities,
};
use crate::backend::{AsusdBackend, BackendError, BackendErrorKind};
use crate::cache::CacheSnapshot;
use crate::session::{Clock, SessionLease};

const INVALID_VALUE: i32 = 1101;
const PERMISSION_DENIED: i32 = 1102;
const TIMEOUT: i32 = 1103;
const BUSY: i32 = 1104;
const BACKEND_FAILURE: i32 = 1199;

#[derive(Debug, Serialize)]
pub struct DeactivateResponse {
    pub schema_version: u8,
    pub deactivated: bool,
}

pub struct AsusControlService<B: AsusdBackend, C: Clock> {
    backend: Arc<B>,
    clock: Arc<C>,
    session: SessionLease<B, C>,
    write_in_progress: AtomicBool,
}

impl<B: AsusdBackend, C: Clock> AsusControlService<B, C> {
    pub fn new(backend: Arc<B>, clock: Arc<C>) -> Self {
        Self {
            session: SessionLease::new(Arc::clone(&backend), Arc::clone(&clock)),
            backend,
            clock,
            write_in_progress: AtomicBool::new(false),
        }
    }

    pub fn bootstrap(&self) -> Result<AsusResponse, PluginError> {
        match self.session.bootstrap() {
            Ok(snapshot) if snapshot.module.capabilities.is_empty() => {
                self.session.deactivate();
                Ok(unavailable_response(
                    Availability::UnsupportedHardware,
                    Some(snapshot.version),
                    "No supported ASUS System controls were discovered",
                ))
            }
            Ok(snapshot) => Ok(response_from_snapshot(snapshot)),
            Err(error) if error.kind == BackendErrorKind::MissingService => {
                Ok(unavailable_response(
                    Availability::MissingService,
                    None,
                    "asusd is not available; install and start it outside Griffon, then retry",
                ))
            }
            Err(error) if error.kind == BackendErrorKind::IncompatibleService => {
                Ok(unavailable_response(
                    Availability::IncompatibleService,
                    None,
                    "The installed asusd version is not supported",
                ))
            }
            Err(error) => Err(map_backend_error(error)),
        }
    }

    pub fn poll(&self) -> Result<AsusResponse, PluginError> {
        self.session
            .poll()
            .map(response_from_snapshot)
            .map_err(map_backend_error)
    }

    pub fn deactivate(&self) -> Result<DeactivateResponse, PluginError> {
        self.session.deactivate();
        Ok(DeactivateResponse {
            schema_version: crate::api::SCHEMA_VERSION,
            deactivated: true,
        })
    }

    pub fn set_platform_profile(
        &self,
        args: SetValueArgs<String>,
    ) -> Result<AsusResponse, PluginError> {
        let _guard = self.begin_write()?;
        let profile = PlatformProfile::try_from(args.value.as_str())
            .map_err(|_| invalid_value("Unknown platform profile"))?;
        let snapshot = self.ready_snapshot()?;
        let allowed = snapshot
            .module
            .capabilities
            .platform_profiles
            .iter()
            .any(|option| option.value == profile.wire_name());
        if !snapshot.module.capabilities.has_platform_profile || !allowed {
            return Err(invalid_value("This platform profile is not available"));
        }
        self.backend
            .set_platform_profile(profile)
            .map_err(map_backend_error)?;
        let readback = self
            .backend
            .read_system(&snapshot.module.capabilities)
            .map_err(map_backend_error)?;
        let authoritative = readback
            .platform_profile
            .ok_or_else(|| backend_error("asusd did not return the written profile"))?;
        self.session.cache().update_profile(
            authoritative,
            self.clock.monotonic_ms(),
            self.clock.unix_ms(),
        );
        self.current_response()
    }

    pub fn set_charge_limit(&self, args: SetValueArgs<u8>) -> Result<AsusResponse, PluginError> {
        let _guard = self.begin_write()?;
        if !(20..=100).contains(&args.value) {
            return Err(invalid_value(
                "Charge limit must be between 20 and 100 percent",
            ));
        }
        let snapshot = self.ready_snapshot()?;
        if !snapshot.module.capabilities.has_charge_limit {
            return Err(invalid_value("Charge limit is not available"));
        }
        self.backend
            .set_charge_limit(args.value)
            .map_err(map_backend_error)?;
        let readback = self
            .backend
            .read_system(&snapshot.module.capabilities)
            .map_err(map_backend_error)?;
        let authoritative = readback
            .charge_limit
            .ok_or_else(|| backend_error("asusd did not return the written charge limit"))?;
        self.session.cache().update_charge_limit(
            authoritative,
            self.clock.monotonic_ms(),
            self.clock.unix_ms(),
        );
        self.current_response()
    }

    pub fn set_boolean_attribute(&self, args: SetBooleanArgs) -> Result<AsusResponse, PluginError> {
        let _guard = self.begin_write()?;
        let id = BooleanAttributeId::try_from(args.id.as_str())
            .map_err(|_| invalid_value("Unknown boolean control"))?;
        let snapshot = self.ready_snapshot()?;
        if !supports_boolean(&snapshot.module.capabilities, id) {
            return Err(invalid_value("This boolean control is not available"));
        }
        self.backend
            .set_boolean_attribute(id, args.checked)
            .map_err(map_backend_error)?;
        let readback = self
            .backend
            .read_system(&snapshot.module.capabilities)
            .map_err(map_backend_error)?;
        let authoritative = match id {
            BooleanAttributeId::PanelOverdrive => readback.panel_overdrive,
            BooleanAttributeId::BootSound => readback.boot_sound,
        }
        .ok_or_else(|| backend_error("asusd did not return the written boolean value"))?;
        self.session.cache().update_boolean(
            id,
            authoritative,
            self.clock.monotonic_ms(),
            self.clock.unix_ms(),
        );
        self.current_response()
    }

    fn begin_write(&self) -> Result<WriteGuard<'_>, PluginError> {
        self.write_in_progress
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| {
                PluginError::new(BUSY, "Another ASUS control write is active".to_string())
            })?;
        Ok(WriteGuard {
            active: &self.write_in_progress,
        })
    }

    fn ready_snapshot(&self) -> Result<CacheSnapshot, PluginError> {
        self.session.active_snapshot().map_err(map_backend_error)
    }

    fn current_response(&self) -> Result<AsusResponse, PluginError> {
        self.ready_snapshot().map(response_from_snapshot)
    }
}

struct WriteGuard<'a> {
    active: &'a AtomicBool,
}

impl Drop for WriteGuard<'_> {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
    }
}

fn supports_boolean(capabilities: &SystemCapabilities, id: BooleanAttributeId) -> bool {
    match id {
        BooleanAttributeId::PanelOverdrive => capabilities.has_panel_overdrive,
        BooleanAttributeId::BootSound => capabilities.has_boot_sound,
    }
}

fn response_from_snapshot(snapshot: CacheSnapshot) -> AsusResponse {
    AsusResponse {
        schema_version: crate::api::SCHEMA_VERSION,
        availability: Availability::Ready,
        availability_flags: Availability::Ready.into(),
        service: ServiceInfo {
            detected_version: Some(snapshot.version),
            supported_versions: SUPPORTED_ASUSD.to_string(),
            status_message: "Connected to asusd".to_string(),
        },
        modules: Modules {
            system: Some(snapshot.module),
        },
        freshness: Freshness {
            updated_at_unix_ms: Some(snapshot.updated_unix_ms),
            stale: snapshot.dirty,
        },
    }
}

fn unavailable_response(
    availability: Availability,
    detected_version: Option<String>,
    message: &str,
) -> AsusResponse {
    AsusResponse::new(
        availability,
        ServiceInfo {
            detected_version,
            supported_versions: SUPPORTED_ASUSD.to_string(),
            status_message: message.to_string(),
        },
        Modules::default(),
    )
}

fn invalid_value(message: &str) -> PluginError {
    PluginError::new(INVALID_VALUE, message.to_string())
}

fn backend_error(message: &str) -> PluginError {
    PluginError::new(BACKEND_FAILURE, message.to_string())
}

fn map_backend_error(error: BackendError) -> PluginError {
    let code = match error.kind {
        BackendErrorKind::PermissionDenied => PERMISSION_DENIED,
        BackendErrorKind::Timeout => TIMEOUT,
        BackendErrorKind::UnsupportedCapability => INVALID_VALUE,
        _ => BACKEND_FAILURE,
    };
    PluginError::new(code, error.message)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use crate::api::{SelectOption, SystemState};
    use crate::backend::DetectedSystem;
    use crate::backend::fake::FakeAsusdBackend;

    use super::*;

    #[derive(Default)]
    struct FakeClock {
        now: AtomicU64,
    }

    impl Clock for FakeClock {
        fn monotonic_ms(&self) -> u64 {
            self.now.load(Ordering::SeqCst)
        }

        fn unix_ms(&self) -> u64 {
            self.now.load(Ordering::SeqCst)
        }
    }

    impl FakeClock {
        fn advance(&self, milliseconds: u64) {
            self.now.fetch_add(milliseconds, Ordering::SeqCst);
        }
    }

    fn capabilities() -> SystemCapabilities {
        SystemCapabilities {
            has_platform_profile: true,
            platform_profiles: vec![
                SelectOption {
                    label: "Balanced".into(),
                    value: "balanced".into(),
                },
                SelectOption {
                    label: "Performance".into(),
                    value: "performance".into(),
                },
            ],
            has_charge_limit: true,
            has_panel_overdrive: true,
            has_boot_sound: true,
        }
    }

    fn state() -> crate::api::SystemState {
        SystemState {
            platform_profile: Some(PlatformProfile::Balanced),
            charge_limit: Some(80),
            panel_overdrive: Some(false),
            boot_sound: Some(true),
        }
    }

    fn fixture() -> (
        Arc<FakeAsusdBackend>,
        AsusControlService<FakeAsusdBackend, FakeClock>,
    ) {
        let backend = Arc::new(FakeAsusdBackend::new(
            DetectedSystem {
                version: "6.3.8".into(),
                capabilities: capabilities(),
            },
            state(),
        ));
        let service = AsusControlService::new(Arc::clone(&backend), Arc::new(FakeClock::default()));
        (backend, service)
    }

    #[test]
    fn bootstrap_returns_ready_missing_incompatible_and_unsupported_states() {
        let (backend, service) = fixture();
        assert_eq!(
            service.bootstrap().unwrap().availability,
            Availability::Ready
        );
        backend.set_probe_result(Err(BackendError::new(
            BackendErrorKind::MissingService,
            "missing",
        )));
        assert_eq!(
            service.bootstrap().unwrap().availability,
            Availability::MissingService
        );
        backend.set_probe_result(Err(BackendError::new(
            BackendErrorKind::IncompatibleService,
            "old",
        )));
        assert_eq!(
            service.bootstrap().unwrap().availability,
            Availability::IncompatibleService
        );
        backend.set_probe_result(Ok(DetectedSystem {
            version: "6.3.8".into(),
            capabilities: SystemCapabilities::default(),
        }));
        assert_eq!(
            service.bootstrap().unwrap().availability,
            Availability::UnsupportedHardware
        );
    }

    #[test]
    fn charge_limit_and_profile_inputs_are_allowlisted() {
        let (_backend, service) = fixture();
        service.bootstrap().unwrap();
        for value in [19, 101] {
            assert_eq!(
                service
                    .set_charge_limit(SetValueArgs { value })
                    .unwrap_err()
                    .code,
                INVALID_VALUE
            );
        }
        assert!(service.set_charge_limit(SetValueArgs { value: 20 }).is_ok());
        assert!(
            service
                .set_charge_limit(SetValueArgs { value: 100 })
                .is_ok()
        );
        assert_eq!(
            service
                .set_platform_profile(SetValueArgs {
                    value: "custom".into()
                })
                .unwrap_err()
                .code,
            INVALID_VALUE
        );
    }

    #[test]
    fn boolean_ids_and_capabilities_are_validated() {
        let (_backend, service) = fixture();
        service.bootstrap().unwrap();
        assert_eq!(
            service
                .set_boolean_attribute(SetBooleanArgs {
                    id: "unknown".into(),
                    checked: true
                })
                .unwrap_err()
                .code,
            INVALID_VALUE
        );
    }

    #[test]
    fn writes_return_authoritative_differing_readback() {
        let (backend, service) = fixture();
        service.bootstrap().unwrap();
        let response = service
            .set_charge_limit(SetValueArgs { value: 90 })
            .unwrap();
        assert_eq!(backend.charge_writes(), vec![90]);
        assert_eq!(
            response.modules.system.unwrap().state.charge_limit,
            Some(80)
        );
    }

    #[test]
    fn failed_readback_does_not_replace_cached_state() {
        let (backend, service) = fixture();
        service.bootstrap().unwrap();
        backend.set_system_result(Err(BackendError::new(
            BackendErrorKind::Timeout,
            "read timeout",
        )));
        assert_eq!(
            service
                .set_charge_limit(SetValueArgs { value: 90 })
                .unwrap_err()
                .code,
            TIMEOUT
        );
        assert_eq!(
            service
                .session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .charge_limit,
            Some(80)
        );
    }

    #[test]
    fn permission_timeout_and_busy_have_stable_codes() {
        let (backend, service) = fixture();
        service.bootstrap().unwrap();
        backend.set_charge_write_error(Some(BackendError::new(
            BackendErrorKind::PermissionDenied,
            "denied",
        )));
        assert_eq!(
            service
                .set_charge_limit(SetValueArgs { value: 80 })
                .unwrap_err()
                .code,
            PERMISSION_DENIED
        );
        backend.set_charge_write_error(Some(BackendError::new(
            BackendErrorKind::Timeout,
            "timeout",
        )));
        assert_eq!(
            service
                .set_charge_limit(SetValueArgs { value: 80 })
                .unwrap_err()
                .code,
            TIMEOUT
        );
        service.write_in_progress.store(true, Ordering::SeqCst);
        assert_eq!(
            service
                .set_charge_limit(SetValueArgs { value: 80 })
                .unwrap_err()
                .code,
            BUSY
        );
        service.write_in_progress.store(false, Ordering::SeqCst);
    }

    #[test]
    fn writes_require_an_active_unexpired_session() {
        let backend = Arc::new(FakeAsusdBackend::new(
            DetectedSystem {
                version: "6.3.8".into(),
                capabilities: capabilities(),
            },
            state(),
        ));
        let clock = Arc::new(FakeClock::default());
        let service = AsusControlService::new(Arc::clone(&backend), Arc::clone(&clock));

        service.bootstrap().unwrap();
        service.deactivate().unwrap();
        assert_eq!(
            service
                .set_charge_limit(SetValueArgs { value: 80 })
                .unwrap_err()
                .code,
            BACKEND_FAILURE
        );
        assert!(backend.charge_writes().is_empty());

        service.bootstrap().unwrap();
        clock.advance(10_000);
        assert_eq!(
            service
                .set_charge_limit(SetValueArgs { value: 80 })
                .unwrap_err()
                .code,
            BACKEND_FAILURE
        );
        assert!(backend.charge_writes().is_empty());
    }

    #[test]
    fn ready_response_matches_the_versioned_schema_fixture() {
        let (_backend, service) = fixture();
        let actual = serde_json::to_value(service.bootstrap().unwrap()).unwrap();
        let expected: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/schema-v1-ready.json")).unwrap();
        assert_eq!(actual, expected);
    }
}
