use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use percent_encoding::percent_decode_str;
use rustix::fs::{openat, openat2, Mode, OFlags, ResolveFlags};
use tauri::http::{Method, Request, Response, StatusCode};
use tauri::utils::mime_type::MimeType;
use tauri::State;
use uuid::Uuid;

use crate::{load_plugin_manifest, sanitize_plugin_name, PLUGIN_MANIFEST_DIR};

const MAX_ASSET_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Default)]
pub struct PluginUiPreviews(Mutex<HashMap<String, Arc<File>>>);

#[tauri::command]
pub fn open_plugin_ui(
    name: String,
    previews: State<'_, PluginUiPreviews>,
) -> Result<String, String> {
    previews.open(Path::new(PLUGIN_MANIFEST_DIR), &name)
}

#[tauri::command]
pub fn close_plugin_ui(id: String, previews: State<'_, PluginUiPreviews>) -> Result<(), String> {
    previews.close(&id)
}

impl PluginUiPreviews {
    fn open(&self, plugin_dir: &Path, name: &str) -> Result<String, String> {
        if sanitize_plugin_name(name)? != name {
            return Err("Invalid plugin filename".to_string());
        }

        let manifest_path = plugin_dir.join(format!("{name}.toml"));
        let manifest = load_plugin_manifest(&manifest_path.to_string_lossy())
            .map_err(|error| format!("Could not load the manifest for {name}: {error}"))?;
        if !manifest.plugin.custom_ui {
            return Err(format!("Custom UI is disabled for {name}."));
        }

        let directory = File::open(plugin_dir).map_err(|error| error.to_string())?;
        let library = openat(
            &directory,
            format!("{name}.so"),
            OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map(File::from)
        .map_err(|error| format!("Could not find the plugin library for {name}: {error}"))?;
        if !library
            .metadata()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            return Err(format!(
                "The plugin library for {name} is not a regular file."
            ));
        }

        let folder = format!("{name}_custom_ui");
        let root = openat(
            &directory,
            folder.as_str(),
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map(File::from)
        .map_err(|error| format!("Could not open {folder}: {error}"))?;
        let index = open_asset(&root, Path::new("index.html"))
            .map_err(|error| format!("Could not open {folder}/index.html: {error}"))?;
        if index.metadata().map_err(|error| error.to_string())?.len() > MAX_ASSET_BYTES {
            return Err(format!(
                "{folder}/index.html exceeds the 16 MiB asset limit."
            ));
        }

        let id = Uuid::new_v4().simple().to_string();
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .insert(id.clone(), Arc::new(root));
        Ok(id)
    }

    fn close(&self, id: &str) -> Result<(), String> {
        self.0.lock().map_err(|error| error.to_string())?.remove(id);
        Ok(())
    }

    pub fn respond(&self, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        if request.method() != Method::GET {
            return empty_response(StatusCode::METHOD_NOT_ALLOWED);
        }

        self.read_asset(request.uri().path())
            .unwrap_or_else(|| empty_response(StatusCode::NOT_FOUND))
    }

    fn read_asset(&self, uri_path: &str) -> Option<Response<Vec<u8>>> {
        let (id, asset) = uri_path.strip_prefix('/')?.split_once('/')?;
        let path = asset_path(asset)?;
        let root = self.0.lock().ok()?.get(id)?.clone();
        let file = open_asset(&root, &path).ok()?;
        let mut bytes = Vec::new();
        file.take(MAX_ASSET_BYTES + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > MAX_ASSET_BYTES {
            return Some(empty_response(StatusCode::PAYLOAD_TOO_LARGE));
        }

        let mime =
            MimeType::parse_with_fallback(&bytes, &path.to_string_lossy(), MimeType::OctetStream);
        Response::builder()
            .header("Content-Type", mime)
            .header("Cache-Control", "no-store")
            .header("Referrer-Policy", "no-referrer")
            .header("Access-Control-Allow-Origin", "*")
            .header("X-Content-Type-Options", "nosniff")
            .body(bytes)
            .ok()
    }
}

fn asset_path(asset: &str) -> Option<PathBuf> {
    let mut path = PathBuf::new();
    for segment in asset.split('/') {
        let segment = percent_decode_str(segment).decode_utf8().ok()?;
        if segment.is_empty()
            || matches!(segment.as_ref(), "." | "..")
            || segment.contains(['/', '\\', '\0'])
        {
            return None;
        }
        path.push(segment.as_ref());
    }
    Some(path)
}

fn open_asset(root: &File, path: &Path) -> io::Result<File> {
    // Resolve the complete request relative to the open directory without following symlinks.
    let file = File::from(openat2(
        root,
        path,
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )?);
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a regular file",
        ));
    }
    Ok(file)
}

fn empty_response(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn write_plugin(directory: &Path, name: &str, custom_ui: &str) {
        fs::write(directory.join(format!("{name}.so")), []).unwrap();
        fs::write(
            directory.join(format!("{name}.toml")),
            format!(
                r#"
[plugin]
name = "Fixture"
id = "fixture"
version = "1.0.0"
author = "Test"
description = "Fixture plugin"
uuid = "00000000-0000-4000-8000-000000000001"
{custom_ui}
[ui]
sections = []
"#
            ),
        )
        .unwrap();
    }

    #[test]
    fn serves_the_selected_plugins_nested_assets() {
        let directory = tempfile::tempdir().unwrap();
        for (name, body) in [("libfirst", "first"), ("libsecond", "second")] {
            write_plugin(directory.path(), name, "custom_ui = true");
            let folder = directory.path().join(format!("{name}_custom_ui"));
            fs::create_dir_all(folder.join("nested assets")).unwrap();
            fs::write(folder.join("index.html"), body).unwrap();
            fs::write(folder.join("nested assets/module.js"), body).unwrap();
        }

        let previews = PluginUiPreviews::default();
        let first = previews.open(directory.path(), "libfirst").unwrap();
        let second = previews.open(directory.path(), "libsecond").unwrap();
        let first_asset = previews
            .read_asset(&format!("/{first}/nested%20assets/module.js"))
            .unwrap();
        assert_eq!(first_asset.headers()["Content-Type"], "text/javascript");
        assert_eq!(first_asset.body(), b"first");
        assert_eq!(
            previews
                .read_asset(&format!("/{second}/index.html"))
                .unwrap()
                .body(),
            b"second"
        );

        previews.close(&first).unwrap();
        assert!(previews
            .read_asset(&format!("/{first}/index.html"))
            .is_none());
        assert!(previews
            .read_asset(&format!("/{second}/index.html"))
            .is_some());
    }

    #[test]
    fn reports_disabled_ui_and_missing_entry() {
        let directory = tempfile::tempdir().unwrap();
        write_plugin(directory.path(), "liblegacy", "");
        write_plugin(directory.path(), "libmissing", "custom_ui = true");
        fs::create_dir(directory.path().join("libmissing_custom_ui")).unwrap();

        let previews = PluginUiPreviews::default();
        assert!(previews
            .open(directory.path(), "liblegacy")
            .unwrap_err()
            .contains("disabled"));
        assert!(previews
            .open(directory.path(), "libmissing")
            .unwrap_err()
            .contains("libmissing_custom_ui/index.html"));
    }

    #[test]
    fn serves_regular_files_without_following_symlinks() {
        let directory = tempfile::tempdir().unwrap();
        write_plugin(directory.path(), "libfixture", "custom_ui = true");
        let folder = directory.path().join("libfixture_custom_ui");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("index.html"), "preview").unwrap();
        let sibling = directory.path().join("sibling.txt");
        fs::write(&sibling, "a separate fixture file").unwrap();
        std::os::unix::fs::symlink(sibling, folder.join("shortcut.txt")).unwrap();

        let previews = PluginUiPreviews::default();
        let id = previews.open(directory.path(), "libfixture").unwrap();
        assert!(previews.read_asset(&format!("/{id}/index.html")).is_some());
        assert!(previews
            .read_asset(&format!("/{id}/shortcut.txt"))
            .is_none());
    }
}
