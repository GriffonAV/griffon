use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[allow(dead_code)]
#[derive(Deserialize)]
struct RuleEntry {
    filename: String,
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct Manifest {
    version: String,
    release_date: String,
    rules: Vec<RuleEntry>,
}

/// Identity of a rules release, as listed in its `manifest.toml`.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct RulesRelease {
    pub version: String,
    pub release_date: String,
}

/// Result of [`ScannerUpdater::update`].
#[derive(Debug, PartialEq)]
pub struct UpdateOutcome {
    /// `false` when the installed rules already matched the remote release.
    pub updated: bool,
    pub release: RulesRelease,
}

#[allow(dead_code)]
pub struct ScannerUpdater {
    pub rules_dir: PathBuf,
}

const RULES_MANIFEST_URL: &str =
    "https://raw.githubusercontent.com/GriffonAV/griffon-yara-rules/main";

impl ScannerUpdater {
    #[allow(dead_code)]
    pub fn new(dir: &PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        log::info!("Updater directory: {}", dir.display());
        Ok(Self {
            rules_dir: dir.to_path_buf(),
        })
    }

    /// Release of the locally installed rules, read without network access.
    /// `Ok(None)` when no rules manifest is installed.
    pub fn local_release(&self) -> Result<Option<RulesRelease>, String> {
        let path = self.rules_dir.join("manifest.toml");
        if !path.exists() {
            return Ok(None);
        }
        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read local manifest: {}", e))?;
        let manifest: Manifest = toml::from_str(&content)
            .map_err(|e| format!("Failed to parse local manifest: {}", e))?;
        Ok(Some(RulesRelease {
            version: manifest.version,
            release_date: manifest.release_date,
        }))
    }

    /// Downloads the remote release unless it is already installed.
    pub fn update(&self) -> Result<UpdateOutcome, String> {
        let base_url = RULES_MANIFEST_URL;
        #[cfg(feature = "e2e-fixtures")]
        let base_url = if std::env::var_os("GRIFFON_E2E_FIXTURES").is_some() {
            "http://127.0.0.1:18765"
        } else {
            base_url
        };

        let manifest_url = format!("{}/manifest.toml", base_url);
        let manifest_content = reqwest::blocking::get(manifest_url)
            .map_err(|e| format!("Failed to download manifest: {}", e))?
            .text()
            .map_err(|e| format!("Failed to read manifest content: {}", e))?;
        let manifest: Manifest = toml::from_str(&manifest_content)
            .map_err(|e| format!("Failed to parse manifest: {}", e))?;

        let local_manifest_path = self.rules_dir.join("manifest.toml");
        if local_manifest_path.exists() {
            let local_manifest_content = std::fs::read_to_string(&local_manifest_path)
                .map_err(|e| format!("Failed to read local manifest: {}", e))?;
            let local_manifest: Manifest = toml::from_str(&local_manifest_content)
                .map_err(|e| format!("Failed to parse local manifest: {}", e))?;
            if local_manifest.version == manifest.version {
                log::info!(
                    "Rules are up to date (version {} released on {})",
                    manifest.version,
                    manifest.release_date
                );
                return Ok(UpdateOutcome {
                    updated: false,
                    release: RulesRelease {
                        version: manifest.version,
                        release_date: manifest.release_date,
                    },
                });
            }
        }

        log::info!("Updating rules from {}", self.rules_dir.display());

        let release = RulesRelease {
            version: manifest.version.clone(),
            release_date: manifest.release_date.clone(),
        };

        for rule in manifest.rules {
            let rule_url = format!("{}/{}", base_url, rule.filename);
            let rule_path = self.rules_dir.join(&rule.filename);
            if let Some(parent) = rule_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    format!("Failed to create directory {}: {}", parent.display(), e)
                })?;
            }
            log::info!("Downloading {} to {}", rule_url, rule_path.display());
            let response = reqwest::blocking::get(rule_url)
                .map_err(|e| format!("Failed to download {}: {}", rule.filename, e))?;
            if !response.status().is_success() {
                return Err(format!(
                    "Failed to download {}: HTTP {}",
                    rule.filename,
                    response.status()
                ));
            }
            let content = response
                .bytes()
                .map_err(|e| format!("Failed to read content of {}: {}", rule.filename, e))?;
            std::fs::write(&rule_path, &content)
                .map_err(|e| format!("Failed to save {}: {}", rule.filename, e))?;
        }

        std::fs::write(&local_manifest_path, manifest_content.as_bytes())
            .map_err(|e| format!("Failed to save local manifest: {}", e))?;
        Ok(UpdateOutcome {
            updated: true,
            release,
        })
    }

    pub fn check_for_updates(&self) -> Result<String, String> {
        let base_url = RULES_MANIFEST_URL;
        let manifest_url = format!("{}/manifest.toml", base_url);

        let manifest_content = reqwest::blocking::get(manifest_url)
            .map_err(|e| format!("Failed to download manifest: {}", e))?
            .text()
            .map_err(|e| format!("Failed to read manifest content: {}", e))?;

        let manifest: Manifest = toml::from_str(&manifest_content)
            .map_err(|e| format!("Failed to parse manifest: {}", e))?;

        let local_manifest_path = self.rules_dir.join("manifest.toml");
        if local_manifest_path.exists() {
            let local_manifest_content = std::fs::read_to_string(&local_manifest_path)
                .map_err(|e| format!("Failed to read local manifest: {}", e))?;
            let local_manifest: Manifest = toml::from_str(&local_manifest_content)
                .map_err(|e| format!("Failed to parse local manifest: {}", e))?;

            if local_manifest.version == manifest.version {
                let msg = format!(
                    "Rules are up to date (version {} released on {})",
                    manifest.version, manifest.release_date
                );
                log::info!("{}", msg);
                return Ok(msg);
            }
        }

        let msg = format!(
            "New rules available (version {} released on {})",
            manifest.version, manifest.release_date
        );
        log::info!("{}", msg);
        Ok(msg)
    }
}

impl ScannerUpdater {
    /// Updater for the default rules directory. Fails (instead of panicking)
    /// when the directory cannot be created, e.g. missing permissions.
    pub fn with_default_dir() -> Result<Self, String> {
        let dir = crate::paths::default_rules_dir();
        Self::new(&dir)
            .map_err(|e| format!("Failed to create rules directory {}: {e}", dir.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("griffon_updater_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn local_release_reads_installed_manifest_offline() {
        let dir = temp_dir("release");
        let updater = ScannerUpdater::new(&dir).unwrap();
        assert_eq!(updater.local_release().unwrap(), None);

        std::fs::write(
            dir.join("manifest.toml"),
            "version = \"1.4.0\"\nrelease_date = \"2026-11-01\"\nrules = []\n",
        )
        .unwrap();
        assert_eq!(
            updater.local_release().unwrap(),
            Some(RulesRelease {
                version: "1.4.0".into(),
                release_date: "2026-11-01".into(),
            })
        );

        std::fs::write(dir.join("manifest.toml"), "not toml [").unwrap();
        assert!(updater.local_release().unwrap_err().contains("parse"));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn local_release_does_not_create_missing_directory() {
        let dir = temp_dir("missing");
        let updater = ScannerUpdater {
            rules_dir: dir.clone(),
        };
        assert_eq!(updater.local_release().unwrap(), None);
        assert!(!dir.exists());
    }
}
