use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::api::SystemModule;
use crate::backend::{AsusdBackend, BackendError, BackendErrorKind};
use crate::cache::{CacheSnapshot, SystemCache};

const LEASE_MS: u64 = 10_000;
const RECONCILIATION_MS: u64 = 30_000;

pub trait Clock: Send + Sync + 'static {
    fn monotonic_ms(&self) -> u64;
    fn unix_ms(&self) -> u64;
}

#[derive(Default)]
pub struct SystemClock {
    started: Mutex<Option<std::time::Instant>>,
}

impl Clock for SystemClock {
    fn monotonic_ms(&self) -> u64 {
        let mut guard = self.started.lock().expect("system clock lock");
        let started = guard.get_or_insert_with(std::time::Instant::now);
        started.elapsed().as_millis() as u64
    }

    fn unix_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SessionMode {
    Signals,
    PollingFallback,
}

#[derive(Clone, Debug)]
struct SessionState {
    generation: u64,
    active: bool,
    lease_expires_ms: u64,
    mode: SessionMode,
}

impl Default for SessionState {
    fn default() -> Self {
        Self {
            generation: 0,
            active: false,
            lease_expires_ms: 0,
            mode: SessionMode::PollingFallback,
        }
    }
}

pub struct SessionLease<B: AsusdBackend, C: Clock> {
    backend: Arc<B>,
    clock: Arc<C>,
    cache: Arc<SystemCache>,
    state: Arc<Mutex<SessionState>>,
}

impl<B: AsusdBackend, C: Clock> SessionLease<B, C> {
    pub fn new(backend: Arc<B>, clock: Arc<C>) -> Self {
        Self {
            backend,
            clock,
            cache: Arc::new(SystemCache::default()),
            state: Arc::new(Mutex::new(SessionState::default())),
        }
    }

    pub fn bootstrap(&self) -> Result<CacheSnapshot, BackendError> {
        self.deactivate();
        let detected = self.backend.probe()?;
        let state = self.backend.read_system(&detected.capabilities)?;
        let now = self.clock.monotonic_ms();
        let generation = {
            let mut session = self.state.lock().map_err(|_| session_failure())?;
            session.generation = session.generation.wrapping_add(1);
            session.active = true;
            session.lease_expires_ms = now.saturating_add(LEASE_MS);
            session.generation
        };
        let snapshot = CacheSnapshot {
            module: SystemModule {
                capabilities: detected.capabilities.clone(),
                state,
            },
            version: detected.version,
            updated_monotonic_ms: now,
            updated_unix_ms: self.clock.unix_ms(),
            generation,
            reconciliation_due_ms: now.saturating_add(RECONCILIATION_MS),
            dirty: false,
            service_available: true,
        };
        self.cache.replace(snapshot.clone());

        match self.backend.signal_source(&detected.capabilities) {
            Ok(source) => {
                self.state.lock().map_err(|_| session_failure())?.mode = SessionMode::Signals;
                self.spawn_signal_worker(generation, source);
            }
            Err(_) => {
                self.state.lock().map_err(|_| session_failure())?.mode =
                    SessionMode::PollingFallback;
            }
        }
        Ok(snapshot)
    }

    pub fn poll(&self) -> Result<CacheSnapshot, BackendError> {
        let now = self.clock.monotonic_ms();
        let mode = {
            let mut state = self.state.lock().map_err(|_| session_failure())?;
            if !state.active || now >= state.lease_expires_ms {
                state.active = false;
                return Err(BackendError::new(
                    BackendErrorKind::BackendFailure,
                    "The ASUS Control session expired",
                ));
            }
            state.lease_expires_ms = now.saturating_add(LEASE_MS);
            state.mode
        };

        let cached = self.cache.snapshot().ok_or_else(session_failure)?;
        if !cached.service_available {
            return Err(BackendError::new(
                BackendErrorKind::MissingService,
                "asusd is not available",
            ));
        }
        let must_read = mode == SessionMode::PollingFallback
            || cached.dirty
            || now >= cached.reconciliation_due_ms;
        if must_read {
            let state = self.backend.read_system(&cached.module.capabilities)?;
            let refreshed = CacheSnapshot {
                module: SystemModule {
                    capabilities: cached.module.capabilities,
                    state,
                },
                updated_monotonic_ms: now,
                updated_unix_ms: self.clock.unix_ms(),
                reconciliation_due_ms: now.saturating_add(RECONCILIATION_MS),
                dirty: false,
                ..cached
            };
            self.cache.replace(refreshed.clone());
            Ok(refreshed)
        } else {
            Ok(cached)
        }
    }

    pub fn deactivate(&self) {
        if let Ok(mut state) = self.state.lock() {
            let generation = state.generation;
            state.active = false;
            state.generation = state.generation.wrapping_add(1);
            self.cache.retire_generation(generation);
        }
    }

    pub fn active_snapshot(&self) -> Result<CacheSnapshot, BackendError> {
        let now = self.clock.monotonic_ms();
        let state = self.state.lock().map_err(|_| session_failure())?;
        let snapshot = self.cache.snapshot().ok_or_else(session_failure)?;
        if !state.active
            || now >= state.lease_expires_ms
            || snapshot.generation != state.generation
            || !snapshot.service_available
        {
            return Err(BackendError::new(
                BackendErrorKind::BackendFailure,
                "Refresh ASUS Control before changing a setting",
            ));
        }
        Ok(snapshot)
    }

    pub fn mode(&self) -> SessionMode {
        self.state.lock().expect("session lock").mode
    }

    pub fn cache(&self) -> Arc<SystemCache> {
        Arc::clone(&self.cache)
    }

    fn spawn_signal_worker(&self, generation: u64, source: Box<dyn crate::backend::SignalSource>) {
        let state = Arc::clone(&self.state);
        let cache = Arc::clone(&self.cache);
        let clock = Arc::clone(&self.clock);
        thread::spawn(move || {
            let keep_state = Arc::clone(&state);
            let keep_clock = Arc::clone(&clock);
            let keep_running = Arc::new(move || {
                let now = keep_clock.monotonic_ms();
                keep_state.lock().is_ok_and(|session| {
                    session.active
                        && session.generation == generation
                        && now < session.lease_expires_ms
                })
            });
            let publish_clock = Arc::clone(&clock);
            let publish = Arc::new(move |update| {
                cache.apply_signal(generation, update, publish_clock.monotonic_ms());
            });
            if source.run(keep_running, publish).is_err()
                && let Ok(mut session) = state.lock()
                && session.active
                && session.generation == generation
            {
                session.mode = SessionMode::PollingFallback;
            }
        });
    }
}

fn session_failure() -> BackendError {
    BackendError::new(
        BackendErrorKind::BackendFailure,
        "The ASUS Control session is unavailable",
    )
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use crate::api::{
        BooleanAttributeId, PlatformProfile, SelectOption, SystemCapabilities, SystemState,
    };
    use crate::backend::fake::FakeAsusdBackend;
    use crate::backend::{DetectedSystem, SignalUpdate};

    use super::*;

    #[derive(Default)]
    struct FakeClock {
        monotonic: AtomicU64,
        unix: AtomicU64,
    }

    impl FakeClock {
        fn advance(&self, milliseconds: u64) {
            self.monotonic.fetch_add(milliseconds, Ordering::SeqCst);
            self.unix.fetch_add(milliseconds, Ordering::SeqCst);
        }
    }

    impl Clock for FakeClock {
        fn monotonic_ms(&self) -> u64 {
            self.monotonic.load(Ordering::SeqCst)
        }

        fn unix_ms(&self) -> u64 {
            self.unix.load(Ordering::SeqCst)
        }
    }

    fn capabilities() -> SystemCapabilities {
        SystemCapabilities {
            has_platform_profile: true,
            platform_profiles: vec![SelectOption {
                label: "Balanced".to_string(),
                value: "balanced".to_string(),
            }],
            has_charge_limit: true,
            has_panel_overdrive: true,
            has_boot_sound: true,
        }
    }

    fn backend() -> FakeAsusdBackend {
        FakeAsusdBackend::new(
            DetectedSystem {
                version: "6.3.8".to_string(),
                capabilities: capabilities(),
            },
            SystemState {
                platform_profile: Some(PlatformProfile::Balanced),
                charge_limit: Some(80),
                panel_overdrive: Some(false),
                boot_sound: Some(true),
            },
        )
    }

    #[test]
    fn bootstrap_populates_cache_and_starts_one_signal_worker() {
        let backend = Arc::new(backend());
        let session = SessionLease::new(Arc::clone(&backend), Arc::new(FakeClock::default()));
        let snapshot = session.bootstrap().unwrap();
        assert_eq!(snapshot.module.state.charge_limit, Some(80));
        assert_eq!(backend.calls().signal_sources, 1);
        assert_eq!(session.mode(), SessionMode::Signals);
    }

    #[test]
    fn signal_updates_apply_only_to_the_active_generation() {
        let backend = Arc::new(backend());
        backend.push_signal(SignalUpdate::ChargeLimit(90));
        let session = SessionLease::new(Arc::clone(&backend), Arc::new(FakeClock::default()));
        let generation = session.bootstrap().unwrap().generation;
        for _ in 0..100 {
            if session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .charge_limit
                == Some(90)
            {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(1));
        }
        assert_eq!(
            session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .charge_limit,
            Some(90)
        );
        session.deactivate();
        session
            .cache()
            .apply_signal(generation, SignalUpdate::ChargeLimit(40), 1);
        assert_eq!(
            session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .charge_limit,
            Some(90)
        );
    }

    #[test]
    fn polling_fallback_reads_every_two_second_frontend_tick() {
        let backend = Arc::new(backend());
        backend.set_signal_error(Some(BackendError::new(
            BackendErrorKind::BackendFailure,
            "signals unavailable",
        )));
        let clock = Arc::new(FakeClock::default());
        let session = SessionLease::new(Arc::clone(&backend), Arc::clone(&clock));
        session.bootstrap().unwrap();
        clock.advance(2_000);
        session.poll().unwrap();
        assert_eq!(session.mode(), SessionMode::PollingFallback);
        assert_eq!(backend.calls().reads, 2);
    }

    #[test]
    fn signal_mode_reconciles_at_thirty_seconds_and_on_dirty() {
        let backend = Arc::new(backend());
        let clock = Arc::new(FakeClock::default());
        let session = SessionLease::new(Arc::clone(&backend), Arc::clone(&clock));
        let generation = session.bootstrap().unwrap().generation;
        clock.advance(9_000);
        session.poll().unwrap();
        assert_eq!(backend.calls().reads, 1);
        session
            .cache()
            .apply_signal(generation, SignalUpdate::Dirty, 9_000);
        session.poll().unwrap();
        assert_eq!(backend.calls().reads, 2);
        for advance in [9_000, 9_000, 9_000, 3_000] {
            clock.advance(advance);
            session.poll().unwrap();
        }
        assert_eq!(backend.calls().reads, 3);
    }

    #[test]
    fn lease_expiry_and_deactivation_stop_the_session_without_sleeping() {
        let backend = Arc::new(backend());
        let clock = Arc::new(FakeClock::default());
        let session = SessionLease::new(backend, Arc::clone(&clock));
        session.bootstrap().unwrap();
        clock.advance(10_000);
        assert_eq!(
            session.poll().unwrap_err().kind,
            BackendErrorKind::BackendFailure
        );
        session.bootstrap().unwrap();
        session.deactivate();
        assert!(session.poll().is_err());
    }

    #[test]
    fn service_disappearance_is_reported_without_replacing_cached_state() {
        let backend = Arc::new(backend());
        let session = SessionLease::new(backend, Arc::new(FakeClock::default()));
        let generation = session.bootstrap().unwrap().generation;
        session
            .cache()
            .apply_signal(generation, SignalUpdate::ServiceUnavailable, 1);
        assert_eq!(
            session.poll().unwrap_err().kind,
            BackendErrorKind::MissingService
        );
        assert_eq!(
            session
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
    fn failed_rebootstrap_retires_the_previous_generation() {
        let backend = Arc::new(backend());
        let session = SessionLease::new(Arc::clone(&backend), Arc::new(FakeClock::default()));
        let old_generation = session.bootstrap().unwrap().generation;
        backend.set_probe_result(Err(BackendError::new(
            BackendErrorKind::MissingService,
            "missing",
        )));

        assert_eq!(
            session.bootstrap().unwrap_err().kind,
            BackendErrorKind::MissingService
        );
        session
            .cache()
            .apply_signal(old_generation, SignalUpdate::ChargeLimit(40), 1);
        assert_eq!(
            session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .charge_limit,
            Some(80)
        );
        assert!(session.poll().is_err());
    }

    #[test]
    fn signal_worker_startup_failure_switches_to_polling_fallback() {
        let backend = Arc::new(backend());
        backend.set_signal_run_error(Some(BackendError::new(
            BackendErrorKind::BackendFailure,
            "worker failed",
        )));
        let session = SessionLease::new(backend, Arc::new(FakeClock::default()));
        session.bootstrap().unwrap();
        for _ in 0..100 {
            if session.mode() == SessionMode::PollingFallback {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(1));
        }
        assert_eq!(session.mode(), SessionMode::PollingFallback);
    }

    #[test]
    fn boolean_signals_update_the_cached_state() {
        let backend = Arc::new(backend());
        backend.push_signal(SignalUpdate::BooleanAttribute {
            id: BooleanAttributeId::PanelOverdrive,
            enabled: true,
        });
        let session = SessionLease::new(backend, Arc::new(FakeClock::default()));
        session.bootstrap().unwrap();
        for _ in 0..100 {
            if session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .panel_overdrive
                == Some(true)
            {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(1));
        }
        assert_eq!(
            session
                .cache()
                .snapshot()
                .unwrap()
                .module
                .state
                .panel_overdrive,
            Some(true)
        );
    }
}
