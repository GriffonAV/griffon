use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use toml::Value;

#[derive(Debug, Serialize, Deserialize)]
pub struct PluginManifest {
    pub plugin: Plugin,

    #[serde(default)]
    pub ui: UI,

    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tabs: Vec<Value>,

    #[serde(default)]
    pub store: HashMap<String, Value>,

    #[serde(default)]
    pub interactions: Vec<Interaction>,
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

#[derive(Debug, Default, Serialize, Deserialize)]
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
    use super::PluginManifest;

    const PLUGIN: &str = r#"
        [plugin]
        name = "Demo"
        id = "d0c90f71-b15c-4b7d-afb0-033316c871f9"
        uuid = "d0c90f71-b15c-4b7d-afb0-033316c871f9"
        version = "1.0.0"
        author = "Griffon"
        description = "Demo"
    "#;

    #[test]
    fn parses_tabs_manifest_without_ui() {
        let source = format!(
            "{PLUGIN}\n[[tabs]]\nname = \"Main\"\n\n[[tabs.elements]]\ntype = \"button\"\nname = \"Greet\"\ncall = \"greet\"\n"
        );
        let manifest: PluginManifest = toml::from_str(&source).expect("tabs manifest must parse");
        assert!(manifest.ui.sections.is_empty());
        assert_eq!(manifest.tabs.len(), 1);
        let json = serde_json::to_value(&manifest).unwrap();
        assert_eq!(json["tabs"][0]["elements"][0]["call"], "greet");
    }

    #[test]
    fn sections_manifest_serializes_without_tabs() {
        let source = format!(
            "{PLUGIN}\ntabs = [\"main\"]\n\n[[ui.sections]]\nid = \"s\"\ntab = \"main\"\n\n[[ui.sections.contents]]\ntype = \"text\"\nid = \"t\"\n"
        );
        let manifest: PluginManifest =
            toml::from_str(&source).expect("sections manifest must parse");
        let json = serde_json::to_value(&manifest).unwrap();
        assert!(json.get("tabs").is_none());
        assert_eq!(json["ui"]["sections"][0]["id"], "s");
    }
}
