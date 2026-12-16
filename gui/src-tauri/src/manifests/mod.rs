use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use toml::Value;

#[derive(Debug, Serialize, Deserialize)]
pub struct PluginManifest {
    pub plugin: Plugin,
    pub ui: UI,

    #[serde(default)]
    pub lifecycle: Option<Lifecycle>,

    #[serde(default)]
    pub store: HashMap<String, Value>,

    #[serde(default)]
    pub interactions: Vec<Interaction>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Lifecycle {
    pub mount_action: String,

    #[serde(default)]
    pub unmount_action: Option<String>,

    #[serde(default)]
    pub poll_action: Option<String>,

    #[serde(default)]
    pub poll_interval_ms: Option<u64>,

    #[serde(default)]
    pub pause_when_hidden: bool,

    #[serde(default)]
    pub status_path: Option<String>,

    #[serde(default)]
    pub stop_polling_when: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Plugin {
    pub name: String,
    pub id: String,
    pub version: String,
    pub author: String,
    pub description: String,
    pub uuid: String,

    #[serde(default)]
    pub tabs: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UI {
    pub sections: Vec<Section>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Section {
    pub id: String,
    pub tab: String,
    pub contents: Vec<Content>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Content {
    pub r#type: String,
    pub id: String,

    #[serde(flatten)]
    pub unknown: HashMap<String, Value>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Interaction {
    pub id: String,
    pub on: String,

    #[serde(default)]
    pub steps: Vec<InteractionStep>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct InteractionStep {
    pub r#type: String,

    #[serde(default)]
    pub key: Option<String>,

    #[serde(default)]
    pub value: Option<Value>,

    #[serde(default)]
    pub from: Option<String>,

    #[serde(default)]
    pub amount: Option<f64>,

    #[serde(flatten)]
    pub unknown: HashMap<String, Value>,
}

pub fn load_plugin_manifest(path: &str) -> Result<PluginManifest, Box<dyn std::error::Error>> {
    // println!("{}", path);
    let toml_content = fs::read_to_string(path)?;
    let manifest: PluginManifest = toml::from_str(&toml_content)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINIMAL_MANIFEST: &str = r#"
[plugin]
name = "Example"
id = "example"
version = "1.0.0"
author = "Griffon"
description = "Lifecycle parser fixture"
uuid = "00000000-0000-0000-0000-000000000000"
tabs = []

[ui]
sections = []
"#;

    #[test]
    fn parses_optional_lifecycle_metadata() {
        let manifest: PluginManifest = toml::from_str(&format!(
            r#"{MINIMAL_MANIFEST}

[lifecycle]
mount_action = "asus.bootstrap"
unmount_action = "asus.deactivate"
poll_action = "asus.poll"
poll_interval_ms = 2000
pause_when_hidden = true
status_path = "asus.availability"
stop_polling_when = [
    "missing_service",
    "incompatible_service",
    "unsupported_hardware",
]
"#
        ))
        .expect("manifest with lifecycle should parse");

        let lifecycle = manifest.lifecycle.expect("lifecycle should be present");
        assert_eq!(lifecycle.mount_action, "asus.bootstrap");
        assert_eq!(lifecycle.unmount_action.as_deref(), Some("asus.deactivate"));
        assert_eq!(lifecycle.poll_action.as_deref(), Some("asus.poll"));
        assert_eq!(lifecycle.poll_interval_ms, Some(2000));
        assert!(lifecycle.pause_when_hidden);
        assert_eq!(lifecycle.status_path.as_deref(), Some("asus.availability"));
        assert_eq!(
            lifecycle.stop_polling_when,
            vec![
                "missing_service",
                "incompatible_service",
                "unsupported_hardware",
            ]
        );
    }

    #[test]
    fn existing_manifest_without_lifecycle_still_parses() {
        let manifest: PluginManifest =
            toml::from_str(MINIMAL_MANIFEST).expect("legacy manifest should parse");

        assert!(manifest.lifecycle.is_none());
    }

    #[test]
    fn asus_control_manifest_parses_with_one_system_tab() {
        let manifest: PluginManifest = toml::from_str(include_str!(
            "../../../../plugins/griffon_asus_control/libgriffon_asus_control.toml"
        ))
        .expect("ASUS Control manifest should parse");

        assert_eq!(manifest.plugin.tabs, vec!["system"]);
        assert_eq!(
            manifest
                .lifecycle
                .as_ref()
                .map(|value| value.mount_action.as_str()),
            Some("asus.bootstrap")
        );
        assert_eq!(manifest.ui.sections.len(), 1);
    }
}
