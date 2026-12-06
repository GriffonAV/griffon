use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use toml::Value;

#[derive(Debug, Serialize, Deserialize)]
pub struct PluginManifest {
    pub plugin: Plugin,

    #[serde(default)]
    pub ui: UI,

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

    #[serde(default)]
    // The default keeps older manifests on the built-in renderer.
    pub custom_ui: bool,

    #[serde(default)]
    // Only these methods are exposed over this plugin's iframe bridge.
    pub custom_ui_methods: Vec<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct UI {
    #[serde(default)]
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
