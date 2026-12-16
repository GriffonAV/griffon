use serde::{Deserialize, Serialize};

pub const SCHEMA_VERSION: u8 = 1;
pub const SUPPORTED_ASUSD: &str = ">=6.3.8, <6.6.0";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Availability {
    Loading,
    Ready,
    MissingService,
    IncompatibleService,
    UnsupportedHardware,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct AvailabilityFlags {
    pub is_loading: bool,
    pub is_ready: bool,
    pub is_missing_service: bool,
    pub is_incompatible_service: bool,
    pub is_unsupported_hardware: bool,
}

impl From<Availability> for AvailabilityFlags {
    fn from(value: Availability) -> Self {
        Self {
            is_loading: value == Availability::Loading,
            is_ready: value == Availability::Ready,
            is_missing_service: value == Availability::MissingService,
            is_incompatible_service: value == Availability::IncompatibleService,
            is_unsupported_hardware: value == Availability::UnsupportedHardware,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlatformProfile {
    Balanced,
    Performance,
    Quiet,
    LowPower,
    Custom,
}

impl PlatformProfile {
    pub const fn dbus_value(self) -> u32 {
        match self {
            Self::Balanced => 0,
            Self::Performance => 1,
            Self::Quiet => 2,
            Self::LowPower => 3,
            Self::Custom => 4,
        }
    }

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Balanced => "balanced",
            Self::Performance => "performance",
            Self::Quiet => "quiet",
            Self::LowPower => "low_power",
            Self::Custom => "custom",
        }
    }
}

impl TryFrom<u32> for PlatformProfile {
    type Error = ();

    fn try_from(value: u32) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Balanced),
            1 => Ok(Self::Performance),
            2 => Ok(Self::Quiet),
            3 => Ok(Self::LowPower),
            4 => Ok(Self::Custom),
            _ => Err(()),
        }
    }
}

impl TryFrom<&str> for PlatformProfile {
    type Error = ();

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "balanced" => Ok(Self::Balanced),
            "performance" => Ok(Self::Performance),
            "quiet" => Ok(Self::Quiet),
            "low_power" => Ok(Self::LowPower),
            "custom" => Ok(Self::Custom),
            _ => Err(()),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct SetValueArgs<T> {
    pub value: T,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SetBooleanArgs {
    pub id: String,
    pub checked: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BooleanAttributeId {
    PanelOverdrive,
    BootSound,
}

impl TryFrom<&str> for BooleanAttributeId {
    type Error = ();

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "panel_overdrive" => Ok(Self::PanelOverdrive),
            "boot_sound" => Ok(Self::BootSound),
            _ => Err(()),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SelectOption {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct SystemCapabilities {
    pub has_platform_profile: bool,
    pub platform_profiles: Vec<SelectOption>,
    pub has_charge_limit: bool,
    pub has_panel_overdrive: bool,
    pub has_boot_sound: bool,
}

impl SystemCapabilities {
    pub fn is_empty(&self) -> bool {
        !self.has_platform_profile
            && !self.has_charge_limit
            && !self.has_panel_overdrive
            && !self.has_boot_sound
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct SystemState {
    pub platform_profile: Option<PlatformProfile>,
    pub charge_limit: Option<u8>,
    pub panel_overdrive: Option<bool>,
    pub boot_sound: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SystemModule {
    pub capabilities: SystemCapabilities,
    pub state: SystemState,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Modules {
    pub system: Option<SystemModule>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ServiceInfo {
    pub detected_version: Option<String>,
    pub supported_versions: String,
    pub status_message: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Freshness {
    pub updated_at_unix_ms: Option<u64>,
    pub stale: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AsusResponse {
    pub schema_version: u8,
    pub availability: Availability,
    pub availability_flags: AvailabilityFlags,
    pub service: ServiceInfo,
    pub modules: Modules,
    pub freshness: Freshness,
}

impl AsusResponse {
    pub fn new(availability: Availability, service: ServiceInfo, modules: Modules) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            availability,
            availability_flags: availability.into(),
            service,
            modules,
            freshness: Freshness::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_have_stable_wire_names_and_dbus_values() {
        let expected = [
            (PlatformProfile::Balanced, "balanced", 0),
            (PlatformProfile::Performance, "performance", 1),
            (PlatformProfile::Quiet, "quiet", 2),
            (PlatformProfile::LowPower, "low_power", 3),
            (PlatformProfile::Custom, "custom", 4),
        ];
        for (profile, wire, dbus) in expected {
            assert_eq!(profile.wire_name(), wire);
            assert_eq!(profile.dbus_value(), dbus);
            assert_eq!(PlatformProfile::try_from(dbus), Ok(profile));
        }
        assert!(PlatformProfile::try_from(5).is_err());
    }

    #[test]
    fn every_availability_sets_exactly_one_flag() {
        for availability in [
            Availability::Loading,
            Availability::Ready,
            Availability::MissingService,
            Availability::IncompatibleService,
            Availability::UnsupportedHardware,
        ] {
            let flags = AvailabilityFlags::from(availability);
            let count = [
                flags.is_loading,
                flags.is_ready,
                flags.is_missing_service,
                flags.is_incompatible_service,
                flags.is_unsupported_hardware,
            ]
            .into_iter()
            .filter(|flag| *flag)
            .count();
            assert_eq!(count, 1);
        }
    }

    #[test]
    fn response_schema_is_snake_case_and_versioned() {
        let response = AsusResponse::new(
            Availability::MissingService,
            ServiceInfo {
                detected_version: None,
                supported_versions: SUPPORTED_ASUSD.to_string(),
                status_message: "asusd is not available".to_string(),
            },
            Modules::default(),
        );
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["schema_version"], 1);
        assert_eq!(value["availability"], "missing_service");
        assert_eq!(value["availability_flags"]["is_missing_service"], true);
    }

    #[test]
    fn unknown_boolean_ids_are_rejected() {
        assert_eq!(
            BooleanAttributeId::try_from("boot_sound"),
            Ok(BooleanAttributeId::BootSound)
        );
        assert!(BooleanAttributeId::try_from("arbitrary_path").is_err());
    }
}
