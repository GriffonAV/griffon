pub mod paths;
pub mod scanner_engine;
pub mod scanner_quarantine;
pub mod scanner_updater;
pub mod threat_removal;

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU8, Ordering};

use plugin_sdk::params::NoParams;
use plugin_sdk::{PluginRouter, export_plugin};
use serde::{Deserialize, Serialize};

use crate::scanner_engine::ScanEngine;
use crate::scanner_engine::scanargs::{PrepArgs, ScanArgs, ThreadMode};
use crate::scanner_engine::yara_engine::threat_category::ThreatCategory;
use crate::scanner_quarantine::Quarantine;
use crate::scanner_updater::ScannerUpdater;

// =========================================================
// Engine state
// =========================================================

static ENGINE_STATE: AtomicU8 = AtomicU8::new(0);

const STATE_STOPPED: u8 = 0;
const STATE_LOADING: u8 = 1;
const STATE_READY: u8 = 2;
const STATE_ERROR: u8 = 3;

fn engine_state_label(state: u8) -> &'static str {
    match state {
        STATE_STOPPED => "stopped",
        STATE_LOADING => "loading",
        STATE_READY => "ready",
        STATE_ERROR => "error",
        _ => "unknown",
    }
}

lazy_static::lazy_static! {
    static ref ENGINE: Mutex<Option<ScanEngine>> = Mutex::new(None);
    /// Reason of the last failed engine initialization, if any.
    static ref ENGINE_ERROR: Mutex<Option<String>> = Mutex::new(None);
}

fn engine_error_message() -> String {
    match ENGINE_ERROR.lock().ok().and_then(|e| e.clone()) {
        Some(reason) => format!("Engine failed to initialize: {reason}"),
        None => "Engine failed to initialize".into(),
    }
}

/// Returned whenever a function requires the engine and it isn't ready.
/// `Some(EngineStatus)` short-circuits the caller with that error;
/// `None` means the engine is ready to use.
fn engine_not_ready() -> Option<EngineStatus> {
    match ENGINE_STATE.load(Ordering::SeqCst) {
        STATE_READY => None,
        other => Some(EngineStatus {
            state: engine_state_label(other).to_string(),
            message: match other {
                STATE_LOADING => "Engine is still loading signatures, try again shortly".into(),
                STATE_STOPPED => "Engine is not running, call start first".into(),
                STATE_ERROR => engine_error_message(),
                _ => "Engine is in an unknown state".into(),
            },
        }),
    }
}

/// Placeholder for the user's Downloads folder. Clients (GUI) must replace it
/// with a real path before calling `scan`: the daemon runs as a system
/// service and cannot know which user's Downloads folder is meant.
const DOWNLOAD_PLACEHOLDER: &str = "##/download";

/// Validates the paths requested by a `scan` call.
fn resolve_scan_paths(paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() {
        return Err("No paths provided for scan".into());
    }
    if let Some(p) = paths.iter().find(|p| p.starts_with(DOWNLOAD_PLACEHOLDER)) {
        return Err(format!(
            "Unresolved path placeholder \"{p}\": the client must replace it with a real path"
        ));
    }
    Ok(paths.iter().map(PathBuf::from).collect())
}

// =========================================================
// Shared response / request types
// =========================================================

#[derive(Serialize)]
struct EngineStatus {
    state: String,
    message: String,
}

#[derive(Serialize)]
struct Ack {
    ok: bool,
    message: String,
}

impl Ack {
    fn ok(message: impl Into<String>) -> Self {
        Self {
            ok: true,
            message: message.into(),
        }
    }
}

/// Outcome of an action applied to several selected items.
///
/// `processed` lists the requested identifiers that were handled so clients
/// can drop them from their views; `error` describes every item that failed.
/// A call where every item fails is returned as a plugin error instead.
#[derive(Serialize, Debug, PartialEq)]
struct BatchOutcome {
    message: String,
    error: String,
    processed: Vec<String>,
}

impl BatchOutcome {
    fn from_parts(
        verb: &str,
        total: usize,
        processed: Vec<String>,
        failures: Vec<String>,
    ) -> Result<Self, String> {
        if processed.is_empty() {
            return Err(format!(
                "Failed to {verb} {total} file(s): {}",
                failures.join("; ")
            ));
        }
        let past = match verb {
            "quarantine" => "Quarantined",
            "delete" => "Deleted",
            other => other,
        };
        let message = if failures.is_empty() {
            format!("{past} {} file(s)", processed.len())
        } else {
            format!("{past} {} of {total} file(s)", processed.len())
        };
        Ok(Self {
            message,
            error: failures.join("; "),
            processed,
        })
    }
}

/// Deduplicates a selection while keeping its order.
fn unique_paths(paths: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    paths
        .iter()
        .filter(|p| seen.insert(p.as_str()))
        .cloned()
        .collect()
}

fn quarantine_selection(q: &Quarantine, paths: &[String]) -> Result<BatchOutcome, String> {
    let paths = unique_paths(paths);
    if paths.is_empty() {
        return Err("No paths provided for quarantine".into());
    }
    let mut processed = Vec::new();
    let mut failures = Vec::new();
    for path in &paths {
        match q.quarantine_file(std::path::Path::new(path)) {
            Ok(_) => processed.push(path.clone()),
            Err(e) => failures.push(e),
        }
    }
    BatchOutcome::from_parts("quarantine", paths.len(), processed, failures)
}

/// Permanently deletes the files behind the selected threat paths. Several
/// members of one archive resolve to the same file, which is deleted once.
fn delete_selection(paths: &[String]) -> Result<BatchOutcome, String> {
    let paths = unique_paths(paths);
    if paths.is_empty() {
        return Err("No paths provided for delete".into());
    }

    let mut processed = Vec::new();
    let mut failures = Vec::new();
    // Resolve every target before deleting anything: once an archive is gone,
    // its other members can no longer be resolved.
    let mut targets: Vec<(PathBuf, Vec<String>)> = Vec::new();
    for path in &paths {
        match threat_removal::resolve_threat_target(std::path::Path::new(path)) {
            Ok(target) => match targets.iter_mut().find(|(t, _)| *t == target) {
                Some((_, group)) => group.push(path.clone()),
                None => targets.push((target, vec![path.clone()])),
            },
            Err(e) => failures.push(format!("Failed to delete {path}: {e}")),
        }
    }

    for (target, group) in targets {
        match threat_removal::delete_threat_file(&target) {
            Ok(_) => processed.extend(group),
            Err(e) => failures.push(e),
        }
    }
    BatchOutcome::from_parts("delete", paths.len(), processed, failures)
}

/// Threat rows in a stable order (path, then rule name, then severity), so that
/// identical scans render identically whatever the scan thread scheduling.
fn sort_threats(threats: &mut [GuiThreat]) {
    threats.sort_by(|a, b| {
        (a.path.as_str(), a.name.as_str(), a.severity.as_str()).cmp(&(
            b.path.as_str(),
            b.name.as_str(),
            b.severity.as_str(),
        ))
    });
}

/// Local view of the signature database; never touches the network so the
/// GUI can poll it while the engine reloads.
#[derive(Serialize, Debug)]
struct DatabaseStatus {
    /// Engine state label (`stopped`, `loading`, `ready`, `error`).
    state: String,
    message: String,
    /// Compiled YARA rules; only known once the engine is ready.
    rules_count: Option<usize>,
    /// Installed rules release, `None` when no rules are installed.
    version: Option<String>,
    release_date: Option<String>,
    rules_dir: String,
    /// Problem reading the installed release, empty otherwise.
    error: String,
}

fn database_status() -> DatabaseStatus {
    let state = ENGINE_STATE.load(Ordering::SeqCst);
    let message = match state {
        STATE_READY => "Engine is ready".to_string(),
        STATE_LOADING => "Loading signatures...".to_string(),
        STATE_ERROR => engine_error_message(),
        _ => "Engine is not running".to_string(),
    };
    let rules_count = if state == STATE_READY {
        ENGINE.lock().ok().and_then(|lock| {
            lock.as_ref()
                .and_then(|e| e.yara_rules.as_ref().map(|r| r.rule_count()))
        })
    } else {
        None
    };

    let default_dir = paths::default_rules_dir();
    // Read-only: do not create the directory just to report on it.
    let rules_dir = default_dir.canonicalize().unwrap_or(default_dir);
    let updater = ScannerUpdater {
        rules_dir: rules_dir.clone(),
    };
    let (release, error) = match updater.local_release() {
        Ok(release) => (release, String::new()),
        Err(e) => (None, e),
    };

    DatabaseStatus {
        state: engine_state_label(state).to_string(),
        message,
        rules_count,
        version: release.as_ref().map(|r| r.version.clone()),
        release_date: release.map(|r| r.release_date),
        rules_dir: rules_dir.to_string_lossy().into_owned(),
        error,
    }
}

#[derive(Serialize, Debug, PartialEq)]
struct UpdateResult {
    message: String,
    error: String,
    /// `false` when the installed rules were already the latest release.
    updated: bool,
    version: String,
    release_date: String,
}

impl UpdateResult {
    fn from_outcome(outcome: &scanner_updater::UpdateOutcome, reloading: bool) -> Self {
        let release = &outcome.release;
        let mut message = if outcome.updated {
            format!("Rules updated to version {}", release.version)
        } else {
            format!("Rules are up to date (version {})", release.version)
        };
        if reloading {
            message.push_str(". The engine is reloading signatures.");
        }
        Self {
            message,
            error: String::new(),
            updated: outcome.updated,
            version: release.version.clone(),
            release_date: release.release_date.clone(),
        }
    }
}

#[derive(Deserialize)]
pub struct ScanOptions {
    paths: Vec<String>,

    #[serde(default)]
    archive: bool,

    #[serde(default)]
    folder: bool,

    #[serde(default)]
    threading: String,

    #[serde(default)]
    threads: String,

    #[serde(default)]
    threats: Vec<String>,
}

fn gui_thread_setting(threading: &str, threads: &str) -> Result<String, String> {
    match threading.trim().to_ascii_lowercase().as_str() {
        "" | "auto" => Ok("auto".into()),
        "max" => Ok("max".into()),
        "off" => Ok("off".into()),
        "custom" => ThreadMode::fixed(threads).map(|_| threads.trim().to_string()),
        other => Err(format!("Unknown thread mode '{other}'")),
    }
}

#[derive(Deserialize)]
struct PathTarget {
    paths: Vec<String>,
}

#[derive(Deserialize)]
struct QuarantineTarget {
    /// Name of the quarantined item, as returned by `q_list`.
    file_name: Vec<String>,
}

// =========================================================
// Generic command registry
// =========================================================

#[derive(Serialize, Debug, PartialEq)]
struct GuiThreat {
    path: String,
    name: String,
    severity: String,
}

#[derive(Serialize)]
struct GuiScanResponse {
    message: String,
    total_scanned: u64,
    total_skipped: u64,
    total_errors: u64,
    total_threats: u64,
    time_taken: f64,
    threats: Vec<GuiThreat>,
}

fn build_router() -> PluginRouter {
    PluginRouter::new()
        .method("check", |_: NoParams| -> Result<EngineStatus, String> {
            let state = ENGINE_STATE.load(Ordering::SeqCst);
            Ok(EngineStatus {
                state: engine_state_label(state).to_string(),
                message: match state {
                    STATE_READY => "Engine is ready".into(),
                    STATE_LOADING => "Engine is still loading signatures".into(),
                    STATE_ERROR => engine_error_message(),
                    _ => "Engine is not running".into(),
                },
            })
        })
        .method("stop", |_: NoParams| -> Result<Ack, String> {
            Ok(stop_engine())
        })
        .method(
            "scan",
            |opts: ScanOptions| -> Result<GuiScanResponse, String> {
                let paths = resolve_scan_paths(&opts.paths)?;
                let threads = gui_thread_setting(&opts.threading, &opts.threads)?;

                if let Some(status) = engine_not_ready() {
                    return Err(status.message);
                }

                let mut lock = ENGINE.lock().unwrap();
                let engine = lock.as_mut().ok_or("Engine state is invalid")?;

                let scanargs = ScanArgs {
                    archives: opts.archive,
                    recursive: opts.folder,
                    paths,
                    threads,
                    include: opts
                        .threats
                        .iter()
                        .filter_map(|s| ThreatCategory::try_from_str(s))
                        .collect(),
                    exclude: Vec::new(),
                    yara_only: false,
                };

                let report = engine.scan(&scanargs)?;

                let mut gui_threats: Vec<GuiThreat> = report
                    .results
                    .iter()
                    .flat_map(|res| {
                        res.threats.iter().map(|t| GuiThreat {
                            path: res.path.to_string_lossy().to_string(), // Use the file path
                            name: t.name.clone(),
                            severity: t.severity.to_string(),
                        })
                    })
                    .collect();
                sort_threats(&mut gui_threats);

                Ok(GuiScanResponse {
                    message: format!(
                        "Scan completed: {} files scanned, {} threats found",
                        report.total_scanned, report.total_threats
                    ),
                    total_scanned: report.total_scanned,
                    total_skipped: report.total_skipped,
                    total_errors: report.total_errors,
                    total_threats: report.total_threats,
                    threats: gui_threats,
                    time_taken: report.time_taken,
                })
            },
        )
        .method(
            "db_state",
            |_: NoParams| -> Result<DatabaseStatus, String> { Ok(database_status()) },
        )
        .method("db_update", |_: NoParams| -> Result<UpdateResult, String> {
            let updater =
                ScannerUpdater::with_default_dir().map_err(|e| format!("Update failed: {e}"))?;
            let outcome = updater
                .update()
                .map_err(|e| format!("Update failed: {e}"))?;

            // Reload when new rules were installed, and retry after a failed
            // start (e.g. fresh install without rules) even if unchanged.
            let state = ENGINE_STATE.load(Ordering::SeqCst);
            let reload = (outcome.updated && state == STATE_READY) || state == STATE_ERROR;
            if reload {
                log::info!("[LIBSCANNER] Restarting engine to apply signatures...");
                stop_engine();
                std::thread::spawn(start_engine);
            }

            Ok(UpdateResult::from_outcome(&outcome, reload))
        })
        .method(
            "quarantine",
            |target: PathTarget| -> Result<BatchOutcome, String> {
                if target.paths.is_empty() {
                    return Err("No paths provided for quarantine".into());
                }
                let q = Quarantine::new(&Quarantine::default_dir())
                    .map_err(|e| format!("Failed to initialize quarantine: {e}"))?;
                quarantine_selection(&q, &target.paths)
            },
        )
        .method(
            "delete",
            |target: PathTarget| -> Result<BatchOutcome, String> {
                delete_selection(&target.paths)
            },
        )
        .method(
            "q_list",
            |_: NoParams| -> Result<serde_json::Value, String> {
                let q = Quarantine::new(&Quarantine::default_dir())
                    .map_err(|e| format!("Failed to initialize quarantine: {e}"))?;
                let manifests = q.list_sorted();

                Ok(serde_json::json!({
                    "quarantined_items": manifests,
                }))
            },
        )
        .method(
            "q_restore",
            |target: QuarantineTarget| -> Result<Ack, String> {
                let q = Quarantine::new(&Quarantine::default_dir())
                    .map_err(|e| format!("Failed to initialize quarantine: {e}"))?;
                if target.file_name.is_empty() {
                    return Err("No names provided for restore".into());
                }
                q.restore_files(&target.file_name)
                    .map(|_path| Ack::ok("Files restored"))
                    .map_err(|e| format!("Failed to restore {}: {e}", target.file_name[0]))
            },
        )
        .method(
            "q_delete",
            |target: QuarantineTarget| -> Result<Ack, String> {
                let q = Quarantine::new(&Quarantine::default_dir())
                    .map_err(|e| format!("Failed to initialize quarantine: {e}"))?;
                if target.file_name.is_empty() {
                    return Err("No names provided for delete".into());
                }
                q.delete_quarantined_files(&target.file_name)
                    .map(|_| Ack::ok("Deleted quarantined files"))
                    .map_err(|e| format!("Failed to delete quarantined file: {e}"))
            },
        )
}

fn init_background_engine() {
    std::thread::spawn(|| {
        start_engine();
    });
}

export_plugin! {
    meta: PluginMeta {
        name: "GriffonScan",
        uuid: "a75fcda4-4e8d-4988-b524-8bbd9ce09aeb",
        author: "DiaboloAB",
        description: "YARA & Hash Antivirus Scanner",
    },
    router: build_router,
    // 2. Pass the function name directly
    on_init: init_background_engine,
}
// =========================================================
// Engine lifecycle (unchanged logic, just no longer returns RString)
// =========================================================

fn start_engine() {
    if ENGINE_STATE.load(Ordering::SeqCst) == STATE_LOADING
        || ENGINE_STATE.load(Ordering::SeqCst) == STATE_READY
    {
        log::warn!("[LIBSCANNER] Engine already starting or running");
        return;
    }

    ENGINE_STATE.store(STATE_LOADING, Ordering::SeqCst);
    log::info!("[LIBSCANNER] Loading signatures into memory...");

    let mut engine = ScanEngine::new();
    let args = PrepArgs::default();

    match engine.prepare(&args) {
        Ok((hashes, rules)) => {
            log::info!("[LIBSCANNER] Ready — {} hashes, {} rulesets", hashes, rules);
            *ENGINE.lock().unwrap() = Some(engine);
            if let Ok(mut err) = ENGINE_ERROR.lock() {
                *err = None;
            }
            ENGINE_STATE.store(STATE_READY, Ordering::SeqCst);
        }
        Err(e) => {
            log::error!("[LIBSCANNER] Failed to prepare engine: {}", e);
            if let Ok(mut err) = ENGINE_ERROR.lock() {
                *err = Some(e);
            }
            ENGINE_STATE.store(STATE_ERROR, Ordering::SeqCst);
        }
    }
}

fn stop_engine() -> Ack {
    match ENGINE_STATE.load(Ordering::SeqCst) {
        STATE_STOPPED => return Ack::ok("Already stopped"),
        STATE_LOADING => {
            return Ack {
                ok: false,
                message: "Engine is still loading, wait for ready".into(),
            };
        }
        _ => {}
    }

    log::info!("[LIBSCANNER] Stopping engine...");
    *ENGINE.lock().unwrap() = None;
    ENGINE_STATE.store(STATE_STOPPED, Ordering::SeqCst);

    Ack::ok("Engine stopped")
}

#[cfg(test)]
mod router_tests {
    //! Router-level tests. They never start the engine, so ENGINE_STATE stays
    //! `stopped` and tests can run in parallel. The `quarantine` router method
    //! is left out because it writes to the real default quarantine dir; the
    //! helpers it wraps are tested against temporary directories instead.
    use super::*;
    use serde_json::json;
    use std::path::Path;

    fn call(method: &str, params: serde_json::Value) -> Result<serde_json::Value, (i32, String)> {
        build_router()
            .call_json(method, params)
            .map_err(|e| (e.code, e.message))
    }

    #[test]
    fn exposes_every_method() {
        let router = build_router();
        assert_eq!(
            router.method_names(),
            [
                "check",
                "stop",
                "scan",
                "db_state",
                "db_update",
                "quarantine",
                "delete",
                "q_list",
                "q_restore",
                "q_delete",
            ]
        );
    }

    #[test]
    fn check_reports_stopped_engine() {
        let status = call("check", json!(null)).unwrap();
        assert_eq!(status["state"], "stopped");
        assert_eq!(status["message"], "Engine is not running");
    }

    #[test]
    fn check_accepts_raw_wire_forms() {
        let router = build_router();
        for raw in ["fn:check", "fn:check {}", "check null", "  fn:check  "] {
            let out: serde_json::Value =
                serde_json::from_str(router.handle_raw(raw).as_str()).unwrap();
            assert_eq!(out["state"], "stopped", "raw message {raw:?}");
        }
    }

    #[test]
    fn stop_is_idempotent_when_stopped() {
        let ack = call("stop", json!({})).unwrap();
        assert_eq!(ack, json!({ "ok": true, "message": "Already stopped" }));
    }

    #[test]
    fn scan_requires_ready_engine() {
        let (code, msg) = call("scan", json!({ "paths": ["/tmp"] })).unwrap_err();
        assert_eq!(code, 1);
        assert_eq!(msg, "Engine is not running, call start first");
    }

    #[test]
    fn explicit_scan_paths_do_not_need_a_download_dir() {
        // Regression: scan used to resolve the daemon user's Downloads folder
        // before looking at the requested paths, failing every scan when the
        // daemon runs as root without XDG user dirs.
        let paths = resolve_scan_paths(&["/srv/a".into(), "relative/b".into()]).unwrap();
        assert_eq!(
            paths,
            [PathBuf::from("/srv/a"), PathBuf::from("relative/b")]
        );
    }

    #[test]
    fn scan_rejects_unresolved_download_placeholder() {
        let (code, msg) = call("scan", json!({ "paths": ["##/download"] })).unwrap_err();
        assert_eq!(code, 1);
        assert!(msg.contains("Unresolved path placeholder"), "{msg}");
    }

    #[test]
    fn scan_rejects_empty_paths() {
        let (code, msg) = call("scan", json!({ "paths": [] })).unwrap_err();
        assert_eq!(code, 1);
        assert_eq!(msg, "No paths provided for scan");
    }

    #[test]
    fn db_state_reports_local_status_while_engine_is_stopped() {
        // The panel polls db_state: it must answer (offline) in every state
        // instead of failing until the engine is ready.
        let status = call("db_state", json!(null)).unwrap();
        assert_eq!(status["state"], "stopped");
        assert_eq!(status["message"], "Engine is not running");
        assert!(status["rules_count"].is_null());
        assert!(status["rules_dir"].as_str().is_some_and(|d| !d.is_empty()));
        for key in ["version", "release_date", "error"] {
            assert!(status.get(key).is_some(), "missing {key}");
        }
    }

    #[test]
    fn update_result_messages() {
        use crate::scanner_updater::{RulesRelease, UpdateOutcome};
        let outcome = |updated| UpdateOutcome {
            updated,
            release: RulesRelease {
                version: "1.4.0".into(),
                release_date: "2026-11-01".into(),
            },
        };

        let r = UpdateResult::from_outcome(&outcome(true), true);
        assert_eq!(
            r.message,
            "Rules updated to version 1.4.0. The engine is reloading signatures."
        );
        assert!(r.updated);
        assert_eq!(r.release_date, "2026-11-01");

        let r = UpdateResult::from_outcome(&outcome(false), false);
        assert_eq!(r.message, "Rules are up to date (version 1.4.0)");
        assert!(!r.updated);
    }

    #[test]
    fn scan_rejects_missing_paths() {
        let (code, msg) = call("scan", json!({ "archive": true })).unwrap_err();
        assert_eq!(code, -32602);
        assert!(msg.contains("missing field `paths`"), "{msg}");
    }

    #[test]
    fn scan_rejects_wrong_types() {
        let (code, _) = call("scan", json!({ "paths": "not-a-list" })).unwrap_err();
        assert_eq!(code, -32602);
    }

    #[test]
    fn quarantine_methods_reject_bad_params_before_touching_disk() {
        // Deserialization fails before the handler (and Quarantine::new) runs.
        for (method, params) in [
            ("quarantine", json!({})),
            ("delete", json!({ "paths": 3 })),
            ("q_restore", json!({ "file_name": "single-string" })),
            ("q_delete", json!(null)),
        ] {
            let (code, _) = call(method, params).unwrap_err();
            assert_eq!(code, -32602, "{method}");
        }
    }

    #[test]
    fn unknown_method_is_reported() {
        let (code, msg) = call("format_disk", json!(null)).unwrap_err();
        assert_eq!(code, -32601);
        assert!(msg.contains("format_disk"), "{msg}");
    }

    #[test]
    fn malformed_payload_json_is_rejected() {
        let out: serde_json::Value =
            serde_json::from_str(build_router().handle_raw("fn:scan {oops").as_str()).unwrap();
        assert_eq!(out["ok"], false);
        assert_eq!(out["code"], -32602);
    }

    #[test]
    fn scan_options_defaults() {
        let opts: ScanOptions = serde_json::from_value(json!({ "paths": ["a"] })).unwrap();
        assert_eq!(opts.paths, ["a"]);
        assert!(!opts.archive && !opts.folder);
        assert!(opts.threading.is_empty() && opts.threads.is_empty() && opts.threats.is_empty());
    }

    #[test]
    fn gui_thread_setting_maps_select_and_input() {
        assert_eq!(gui_thread_setting("", "1").unwrap(), "auto");
        assert_eq!(gui_thread_setting("auto", "8").unwrap(), "auto");
        assert_eq!(gui_thread_setting("max", "1").unwrap(), "max");
        assert_eq!(gui_thread_setting("off", "1").unwrap(), "off");
        assert_eq!(gui_thread_setting("custom", " 4 ").unwrap(), "4");
    }

    #[test]
    fn gui_thread_setting_rejects_invalid_custom_values() {
        for bad in ["", "0", "abc", "257"] {
            let err = gui_thread_setting("custom", bad).unwrap_err();
            assert!(err.contains("Invalid thread number"), "{bad:?}: {err}");
        }
        assert!(
            gui_thread_setting("turbo", "1")
                .unwrap_err()
                .contains("Unknown thread mode")
        );
    }

    /// Fresh directory under the system temp dir, removed on drop.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            use std::sync::atomic::AtomicUsize;
            static COUNTER: AtomicUsize = AtomicUsize::new(0);
            let n = COUNTER.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!(
                "griffon_scanner_router_{tag}_{}_{n}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn file(&self, name: &str, content: &[u8]) -> String {
            let path = self.0.join(name);
            std::fs::write(&path, content).unwrap();
            path.to_string_lossy().into_owned()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn delete_removes_file_permanently_without_quarantining() {
        // Regression: `delete` used to route to quarantine.
        let ws = TempDir::new("delete");
        let target = ws.file("eicar.txt", b"threat");
        let keep = ws.file("keep.txt", b"unrelated");

        let out = call("delete", json!({ "paths": [target] })).unwrap();

        assert_eq!(out["message"], "Deleted 1 file(s)");
        assert_eq!(out["error"], "");
        assert_eq!(out["processed"], json!([target]));
        assert!(!Path::new(&target).exists());
        assert_eq!(std::fs::read(&keep).unwrap(), b"unrelated");
        // Nothing else (no quarantined copy or manifest) is left in the dir.
        assert_eq!(std::fs::read_dir(&ws.0).unwrap().count(), 1);
    }

    #[test]
    fn delete_deduplicates_repeated_paths() {
        let ws = TempDir::new("dedupe");
        let target = ws.file("eicar.txt", b"threat");

        let out = delete_selection(&[target.clone(), target.clone(), target.clone()]).unwrap();

        assert_eq!(out.processed, [target]);
        assert_eq!(out.error, "");
    }

    #[test]
    fn delete_reports_partial_failure() {
        let ws = TempDir::new("partial");
        let target = ws.file("eicar.txt", b"threat");
        let missing = ws.0.join("missing.txt").to_string_lossy().into_owned();

        let out = delete_selection(&[target.clone(), missing.clone()]).unwrap();

        assert_eq!(out.message, "Deleted 1 of 2 file(s)");
        assert_eq!(out.processed, [target]);
        assert!(out.error.contains(&missing), "{}", out.error);
    }

    #[test]
    fn delete_fails_when_nothing_was_deleted() {
        let ws = TempDir::new("allfail");
        let missing = ws.0.join("missing.txt").to_string_lossy().into_owned();

        let (code, msg) = call("delete", json!({ "paths": [missing] })).unwrap_err();
        assert_eq!(code, 1);
        assert!(msg.starts_with("Failed to delete 1 file(s)"), "{msg}");

        let (_, msg) = call("delete", json!({ "paths": [] })).unwrap_err();
        assert_eq!(msg, "No paths provided for delete");
    }

    #[test]
    fn delete_resolves_archive_members_once() {
        let ws = TempDir::new("archive");
        let archive = ws.file("bundle.zip", b"zip");
        let a = format!("{archive}/!/a.txt");
        let b = format!("{archive}/!/nested.zip/!/b.txt");

        let out = delete_selection(&[a.clone(), b.clone()]).unwrap();

        assert_eq!(out.processed, [a, b]);
        assert_eq!(out.error, "");
        assert!(!Path::new(&archive).exists());
    }

    #[test]
    fn delete_does_not_truncate_names_containing_bang() {
        let ws = TempDir::new("bang");
        let decoy = ws.file("hello", b"must survive");
        let target = ws.file("hello!.txt", b"threat");
        let missing = format!("{decoy}!missing");

        delete_selection(std::slice::from_ref(&target)).unwrap();
        assert!(!Path::new(&target).exists());

        // A bare `!` is not an archive separator: never fall back to `hello`.
        assert!(delete_selection(&[missing]).is_err());
        assert_eq!(std::fs::read(&decoy).unwrap(), b"must survive");
    }

    #[test]
    fn delete_refuses_symlinks_and_directories() {
        let ws = TempDir::new("links");
        let real = ws.file("real.txt", b"keep");
        let link = ws.0.join("link.txt");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let dir = ws.0.join("subdir");
        std::fs::create_dir(&dir).unwrap();

        let link = link.to_string_lossy().into_owned();
        let dir_s = dir.to_string_lossy().into_owned();
        assert!(delete_selection(std::slice::from_ref(&link)).is_err());
        assert!(delete_selection(&[dir_s]).is_err());

        assert!(Path::new(&link).exists());
        assert!(dir.is_dir());
        assert_eq!(std::fs::read(&real).unwrap(), b"keep");
    }

    #[test]
    fn quarantine_selection_reports_processed_paths() {
        let ws = TempDir::new("quarantine");
        let q = Quarantine::new(&ws.0.join("q")).unwrap();
        let target = ws.file("eicar.txt", b"threat");
        let missing = ws.0.join("missing.txt").to_string_lossy().into_owned();

        let out = quarantine_selection(&q, &[target.clone(), target.clone(), missing]).unwrap();

        assert_eq!(out.message, "Quarantined 1 of 2 file(s)");
        assert_eq!(out.processed, std::slice::from_ref(&target));
        assert!(!out.error.is_empty());
        assert!(!Path::new(&target).exists());
        assert_eq!(q.list_sorted().len(), 1);
    }

    #[test]
    fn threats_are_sorted_deterministically() {
        let t = |path: &str, name: &str| GuiThreat {
            path: path.into(),
            name: name.into(),
            severity: "high".into(),
        };
        let mut threats = vec![
            t("/b/eicar.zip/!/eicar.txt", "EICAR"),
            t("/a/eicar.txt", "Zed"),
            t("/b/eicar.txt", "EICAR"),
            t("/a/eicar.txt", "Alpha"),
        ];
        sort_threats(&mut threats);
        assert_eq!(
            threats,
            vec![
                t("/a/eicar.txt", "Alpha"),
                t("/a/eicar.txt", "Zed"),
                t("/b/eicar.txt", "EICAR"),
                t("/b/eicar.zip/!/eicar.txt", "EICAR"),
            ]
        );
    }

    #[test]
    fn engine_state_labels() {
        assert_eq!(engine_state_label(STATE_STOPPED), "stopped");
        assert_eq!(engine_state_label(STATE_LOADING), "loading");
        assert_eq!(engine_state_label(STATE_READY), "ready");
        assert_eq!(engine_state_label(STATE_ERROR), "error");
        assert_eq!(engine_state_label(42), "unknown");
    }
}
