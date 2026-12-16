use std::sync::Mutex;

use crate::api::{BooleanAttributeId, PlatformProfile, SystemModule};
use crate::backend::SignalUpdate;

#[derive(Clone, Debug)]
pub struct CacheSnapshot {
    pub module: SystemModule,
    pub version: String,
    pub updated_monotonic_ms: u64,
    pub updated_unix_ms: u64,
    pub generation: u64,
    pub reconciliation_due_ms: u64,
    pub dirty: bool,
    pub service_available: bool,
}

#[derive(Default)]
pub struct SystemCache {
    inner: Mutex<Option<CacheSnapshot>>,
}

impl SystemCache {
    pub fn replace(&self, snapshot: CacheSnapshot) {
        *self.inner.lock().expect("system cache lock") = Some(snapshot);
    }

    pub fn snapshot(&self) -> Option<CacheSnapshot> {
        self.inner.lock().expect("system cache lock").clone()
    }

    pub fn retire_generation(&self, generation: u64) {
        if let Some(snapshot) = self.inner.lock().expect("system cache lock").as_mut()
            && snapshot.generation == generation
        {
            snapshot.generation = generation.wrapping_add(1);
        }
    }

    pub fn apply_signal(&self, generation: u64, update: SignalUpdate, now_ms: u64) {
        let mut guard = self.inner.lock().expect("system cache lock");
        let Some(snapshot) = guard
            .as_mut()
            .filter(|value| value.generation == generation)
        else {
            return;
        };

        match update {
            SignalUpdate::PlatformProfile(value) => {
                snapshot.module.state.platform_profile = Some(value);
                snapshot.updated_monotonic_ms = now_ms;
            }
            SignalUpdate::ChargeLimit(value) => {
                snapshot.module.state.charge_limit = Some(value);
                snapshot.updated_monotonic_ms = now_ms;
            }
            SignalUpdate::BooleanAttribute { id, enabled } => {
                match id {
                    BooleanAttributeId::PanelOverdrive => {
                        snapshot.module.state.panel_overdrive = Some(enabled);
                    }
                    BooleanAttributeId::BootSound => {
                        snapshot.module.state.boot_sound = Some(enabled);
                    }
                }
                snapshot.updated_monotonic_ms = now_ms;
            }
            SignalUpdate::Dirty => snapshot.dirty = true,
            SignalUpdate::ServiceUnavailable => {
                snapshot.service_available = false;
                snapshot.dirty = true;
            }
        }
    }

    pub fn update_profile(&self, value: PlatformProfile, now_ms: u64, unix_ms: u64) {
        if let Some(snapshot) = self.inner.lock().expect("system cache lock").as_mut() {
            snapshot.module.state.platform_profile = Some(value);
            snapshot.updated_monotonic_ms = now_ms;
            snapshot.updated_unix_ms = unix_ms;
        }
    }

    pub fn update_charge_limit(&self, value: u8, now_ms: u64, unix_ms: u64) {
        if let Some(snapshot) = self.inner.lock().expect("system cache lock").as_mut() {
            snapshot.module.state.charge_limit = Some(value);
            snapshot.updated_monotonic_ms = now_ms;
            snapshot.updated_unix_ms = unix_ms;
        }
    }

    pub fn update_boolean(&self, id: BooleanAttributeId, enabled: bool, now_ms: u64, unix_ms: u64) {
        if let Some(snapshot) = self.inner.lock().expect("system cache lock").as_mut() {
            match id {
                BooleanAttributeId::PanelOverdrive => {
                    snapshot.module.state.panel_overdrive = Some(enabled);
                }
                BooleanAttributeId::BootSound => snapshot.module.state.boot_sound = Some(enabled),
            }
            snapshot.updated_monotonic_ms = now_ms;
            snapshot.updated_unix_ms = unix_ms;
        }
    }
}
