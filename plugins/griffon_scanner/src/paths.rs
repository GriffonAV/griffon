//! Default on-disk locations used by the scanner.
//!
//! Installed builds run inside the daemon's system service (as root), so
//! per-user XDG locations would resolve to root's home directory. Release
//! builds therefore use fixed system paths instead.

use std::path::PathBuf;

/// Root directory for scanner state in installed (release) builds.
pub const SYSTEM_DATA_DIR: &str = "/var/lib/griffon/scanner";

fn system_data_dir() -> PathBuf {
    #[cfg(feature = "e2e-fixtures")]
    if let Some(root) = std::env::var_os("GRIFFON_E2E_FIXTURES") {
        return PathBuf::from(root).join("scanner");
    }
    PathBuf::from(SYSTEM_DATA_DIR)
}

/// Directory the YARA rules are loaded from and downloaded to.
pub fn default_rules_dir() -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from("rules/")
    } else {
        system_data_dir().join("rules")
    }
}

/// Directory holding quarantined files and their manifests.
pub fn default_quarantine_dir() -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from("quarantine")
    } else {
        system_data_dir().join("quarantine")
    }
}
