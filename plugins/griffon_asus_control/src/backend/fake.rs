use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use crate::api::{BooleanAttributeId, PlatformProfile, SystemCapabilities, SystemState};

use super::{
    AsusdBackend, BackendError, DetectedSystem, SignalKeepRunning, SignalPublisher, SignalSource,
    SignalUpdate,
};

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct FakeCallCounts {
    pub probes: usize,
    pub reads: usize,
    pub profile_writes: usize,
    pub charge_writes: usize,
    pub boolean_writes: usize,
    pub signal_sources: usize,
}

#[derive(Clone)]
pub struct FakeAsusdBackend {
    inner: Arc<Mutex<FakeState>>,
}

struct FakeState {
    detected: Result<DetectedSystem, BackendError>,
    system: Result<SystemState, BackendError>,
    signal_error: Option<BackendError>,
    signal_run_error: Option<BackendError>,
    profile_write_error: Option<BackendError>,
    charge_write_error: Option<BackendError>,
    boolean_write_error: Option<BackendError>,
    signals: VecDeque<SignalUpdate>,
    calls: FakeCallCounts,
    profile_writes: Vec<PlatformProfile>,
    charge_writes: Vec<u8>,
    boolean_writes: Vec<(BooleanAttributeId, bool)>,
}

impl FakeAsusdBackend {
    pub fn new(detected: DetectedSystem, system: SystemState) -> Self {
        Self {
            inner: Arc::new(Mutex::new(FakeState {
                detected: Ok(detected),
                system: Ok(system),
                signal_error: None,
                signal_run_error: None,
                profile_write_error: None,
                charge_write_error: None,
                boolean_write_error: None,
                signals: VecDeque::new(),
                calls: FakeCallCounts::default(),
                profile_writes: Vec::new(),
                charge_writes: Vec::new(),
                boolean_writes: Vec::new(),
            })),
        }
    }

    pub fn calls(&self) -> FakeCallCounts {
        self.inner.lock().unwrap().calls.clone()
    }

    pub fn profile_writes(&self) -> Vec<PlatformProfile> {
        self.inner.lock().unwrap().profile_writes.clone()
    }

    pub fn charge_writes(&self) -> Vec<u8> {
        self.inner.lock().unwrap().charge_writes.clone()
    }

    pub fn boolean_writes(&self) -> Vec<(BooleanAttributeId, bool)> {
        self.inner.lock().unwrap().boolean_writes.clone()
    }

    pub fn set_probe_result(&self, result: Result<DetectedSystem, BackendError>) {
        self.inner.lock().unwrap().detected = result;
    }

    pub fn set_system_result(&self, result: Result<SystemState, BackendError>) {
        self.inner.lock().unwrap().system = result;
    }

    pub fn set_signal_error(&self, error: Option<BackendError>) {
        self.inner.lock().unwrap().signal_error = error;
    }

    pub fn set_signal_run_error(&self, error: Option<BackendError>) {
        self.inner.lock().unwrap().signal_run_error = error;
    }

    pub fn push_signal(&self, signal: SignalUpdate) {
        self.inner.lock().unwrap().signals.push_back(signal);
    }

    pub fn set_profile_write_error(&self, error: Option<BackendError>) {
        self.inner.lock().unwrap().profile_write_error = error;
    }

    pub fn set_charge_write_error(&self, error: Option<BackendError>) {
        self.inner.lock().unwrap().charge_write_error = error;
    }

    pub fn set_boolean_write_error(&self, error: Option<BackendError>) {
        self.inner.lock().unwrap().boolean_write_error = error;
    }
}

impl AsusdBackend for FakeAsusdBackend {
    fn probe(&self) -> Result<DetectedSystem, BackendError> {
        let mut state = self.inner.lock().unwrap();
        state.calls.probes += 1;
        state.detected.clone()
    }

    fn read_system(&self, _capabilities: &SystemCapabilities) -> Result<SystemState, BackendError> {
        let mut state = self.inner.lock().unwrap();
        state.calls.reads += 1;
        state.system.clone()
    }

    fn set_platform_profile(&self, value: PlatformProfile) -> Result<(), BackendError> {
        let mut state = self.inner.lock().unwrap();
        state.calls.profile_writes += 1;
        state.profile_writes.push(value);
        state.profile_write_error.clone().map_or(Ok(()), Err)
    }

    fn set_charge_limit(&self, value: u8) -> Result<(), BackendError> {
        let mut state = self.inner.lock().unwrap();
        state.calls.charge_writes += 1;
        state.charge_writes.push(value);
        state.charge_write_error.clone().map_or(Ok(()), Err)
    }

    fn set_boolean_attribute(
        &self,
        id: BooleanAttributeId,
        enabled: bool,
    ) -> Result<(), BackendError> {
        let mut state = self.inner.lock().unwrap();
        state.calls.boolean_writes += 1;
        state.boolean_writes.push((id, enabled));
        state.boolean_write_error.clone().map_or(Ok(()), Err)
    }

    fn signal_source(
        &self,
        _capabilities: &SystemCapabilities,
    ) -> Result<Box<dyn SignalSource>, BackendError> {
        let mut state = self.inner.lock().unwrap();
        state.calls.signal_sources += 1;
        if let Some(error) = state.signal_error.clone() {
            return Err(error);
        }
        Ok(Box::new(FakeSignalSource {
            inner: Arc::clone(&self.inner),
            run_error: state.signal_run_error.clone(),
        }))
    }
}

struct FakeSignalSource {
    inner: Arc<Mutex<FakeState>>,
    run_error: Option<BackendError>,
}

impl SignalSource for FakeSignalSource {
    fn run(
        self: Box<Self>,
        keep_running: SignalKeepRunning,
        publish: SignalPublisher,
    ) -> Result<(), BackendError> {
        if let Some(error) = self.run_error {
            return Err(error);
        }
        while keep_running() {
            let signal = self.inner.lock().unwrap().signals.pop_front();
            match signal {
                Some(update) => publish(update),
                None => break,
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detected() -> DetectedSystem {
        DetectedSystem {
            version: "6.3.8".to_string(),
            capabilities: SystemCapabilities::default(),
        }
    }

    #[test]
    fn fake_records_reads_and_writes_without_external_io() {
        let backend = FakeAsusdBackend::new(detected(), SystemState::default());
        backend.probe().unwrap();
        backend.read_system(&SystemCapabilities::default()).unwrap();
        backend
            .set_platform_profile(PlatformProfile::Performance)
            .unwrap();
        backend.set_charge_limit(80).unwrap();
        backend
            .set_boolean_attribute(BooleanAttributeId::BootSound, true)
            .unwrap();

        assert_eq!(backend.calls().probes, 1);
        assert_eq!(backend.calls().reads, 1);
        assert_eq!(backend.profile_writes(), vec![PlatformProfile::Performance]);
        assert_eq!(backend.charge_writes(), vec![80]);
        assert_eq!(
            backend.boolean_writes(),
            vec![(BooleanAttributeId::BootSound, true)]
        );
    }
}
