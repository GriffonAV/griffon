pub mod dbus;
pub mod fake;

use std::fmt;
use std::sync::Arc;

use crate::api::{BooleanAttributeId, PlatformProfile, SystemCapabilities, SystemState};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BackendErrorKind {
    MissingService,
    IncompatibleService,
    PermissionDenied,
    Timeout,
    MalformedResponse,
    UnsupportedCapability,
    BackendFailure,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BackendError {
    pub kind: BackendErrorKind,
    pub message: String,
}

impl BackendError {
    pub fn new(kind: BackendErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
}

impl fmt::Display for BackendError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for BackendError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DetectedSystem {
    pub version: String,
    pub capabilities: SystemCapabilities,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SignalUpdate {
    PlatformProfile(PlatformProfile),
    ChargeLimit(u8),
    BooleanAttribute {
        id: BooleanAttributeId,
        enabled: bool,
    },
    Dirty,
    ServiceUnavailable,
}

pub type SignalKeepRunning = Arc<dyn Fn() -> bool + Send + Sync>;
pub type SignalPublisher = Arc<dyn Fn(SignalUpdate) + Send + Sync>;

pub trait SignalSource: Send {
    fn run(
        self: Box<Self>,
        keep_running: SignalKeepRunning,
        publish: SignalPublisher,
    ) -> Result<(), BackendError>;
}

pub trait AsusdBackend: Send + Sync + 'static {
    fn probe(&self) -> Result<DetectedSystem, BackendError>;
    fn read_system(&self, capabilities: &SystemCapabilities) -> Result<SystemState, BackendError>;
    fn set_platform_profile(&self, value: PlatformProfile) -> Result<(), BackendError>;
    fn set_charge_limit(&self, value: u8) -> Result<(), BackendError>;
    fn set_boolean_attribute(
        &self,
        id: BooleanAttributeId,
        enabled: bool,
    ) -> Result<(), BackendError>;
    fn signal_source(
        &self,
        capabilities: &SystemCapabilities,
    ) -> Result<Box<dyn SignalSource>, BackendError>;
}
