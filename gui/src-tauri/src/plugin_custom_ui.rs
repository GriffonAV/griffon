use crate::{manifests::load_plugin_manifest, PLUGIN_MANIFEST_DIR};
use percent_encoding::percent_decode_str;
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
};
use tauri::{
    http::{header, HeaderValue, Method, Request, Response, StatusCode},
    utils::mime_type::MimeType,
};

const PREFIX: &str = "/_griffon/plugin-ui/";

/**
 * @brief Validate the plugin stem before using it as a path component.
 * @param stem Manifest filename stem.
 * @return Whether the stem uses the expected prefix and characters.
 */
fn valid_plugin_stem(stem: &str) -> bool {
    stem.starts_with("libgriffon_")
        && stem.len() > "libgriffon_".len()
        && stem
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/**
 * @brief Resolve the build directory for an opted-in plugin.
 * @param plugin_directory Directory containing manifests and builds.
 * @param stem Manifest filename stem.
 * @return The canonical build directory, if eligible.
 */
fn bundle_root(plugin_directory: &Path, stem: &str) -> Option<PathBuf> {
    if !valid_plugin_stem(stem) {
        return None;
    }

    let plugin_dir = fs::canonicalize(plugin_directory).ok()?;
    let manifest = fs::canonicalize(plugin_dir.join(format!("{stem}.toml"))).ok()?;
    if !manifest.starts_with(&plugin_dir)
        || !load_plugin_manifest(manifest.to_str()?)
            .ok()?
            .plugin
            .custom_ui
    {
        return None;
    }

    let bundle = plugin_dir.join(format!("{stem}_custom_ui"));
    let resolved = fs::canonicalize(&bundle).ok()?;
    (resolved == bundle && resolved.is_dir()).then_some(resolved)
}

/**
 * @brief Resolve an asset and check that it stays inside the plugin build.
 * @param plugin_directory Directory containing plugin builds.
 * @param stem Manifest filename stem.
 * @param relative Asset path inside the build.
 * @return The canonical path of an existing asset.
 */
fn asset_path(plugin_directory: &Path, stem: &str, relative: &str) -> Option<PathBuf> {
    if relative
        .split('/')
        .any(|part| part.is_empty() || part.starts_with('.') || part.contains('\\'))
    {
        return None;
    }

    let bundle = bundle_root(plugin_directory, stem)?;
    let asset = fs::canonicalize(bundle.join(relative)).ok()?;
    (asset.starts_with(&bundle) && asset.is_file()).then_some(asset)
}

/**
 * @brief Resolve the same-origin entry URL for an opted-in plugin.
 * @param name Manifest filename stem.
 * @return The iframe entry URL, or an error if unavailable.
 */
#[tauri::command]
pub fn get_plugin_custom_ui(name: String) -> Result<String, String> {
    if asset_path(Path::new(PLUGIN_MANIFEST_DIR), &name, "index.html").is_none() {
        return Err(format!("Custom UI is unavailable for {name}."));
    }

    Ok(format!("{PREFIX}{name}/index.html"))
}

/**
 * @brief Serve a plugin asset through the desktop webview origin.
 * @param request Webview asset request.
 * @param response Response to replace when the URL belongs to a plugin build.
 */
pub fn serve_asset(request: Request<Vec<u8>>, response: &mut Response<Cow<'static, [u8]>>) {
    let Some(relative) = request.uri().path().strip_prefix(PREFIX) else {
        return;
    };

    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));

    if request.method() != Method::GET && request.method() != Method::HEAD {
        *response.status_mut() = StatusCode::METHOD_NOT_ALLOWED;
        *response.body_mut() = Cow::Borrowed(b"Method not allowed");
        return;
    }

    let asset = percent_decode_str(relative)
        .decode_utf8()
        .ok()
        .and_then(|path| {
            let (stem, relative) = path.split_once('/')?;
            let asset = asset_path(Path::new(PLUGIN_MANIFEST_DIR), stem, relative)?;
            let bytes = fs::read(asset).ok()?;
            let mime = MimeType::parse_with_fallback(&bytes, relative, MimeType::OctetStream);
            Some((bytes, mime))
        });

    match asset {
        Some((bytes, mime)) => {
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_str(&mime)
                    .unwrap_or(HeaderValue::from_static("application/octet-stream")),
            );
            *response.status_mut() = StatusCode::OK;
            *response.body_mut() = if request.method() == Method::HEAD {
                Cow::Borrowed(&[])
            } else {
                Cow::Owned(bytes)
            };
        }
        None => {
            *response.status_mut() = StatusCode::NOT_FOUND;
            *response.body_mut() = Cow::Borrowed(b"Custom UI asset not found");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    /**
     * @brief Verify opt-in and rejection of traversal and escaping symlinks.
     */
    #[test]
    fn resolves_only_assets_inside_an_opted_in_plugin_bundle() {
        let directory = std::env::temp_dir().join(format!("griffon-ui-{}", uuid::Uuid::new_v4()));
        let stem = "libgriffon_example";
        let manifest = directory.join(format!("{stem}.toml"));
        let bundle = directory.join(format!("{stem}_custom_ui"));
        fs::create_dir_all(bundle.join("assets")).unwrap();
        let metadata = "[plugin]\nname = 'Example'\nid = 'id'\nversion = '1'\nauthor = 'Griffon'\ndescription = 'Example'\nuuid = 'id'\n";
        fs::write(&manifest, metadata).unwrap();
        fs::write(bundle.join("index.html"), "<h1>Example</h1>").unwrap();
        fs::write(bundle.join("assets/main.js"), "").unwrap();
        symlink(&manifest, bundle.join("assets/outside")).unwrap();

        assert!(asset_path(&directory, stem, "index.html").is_none());
        fs::write(&manifest, format!("{metadata}custom_ui = true\n")).unwrap();
        let loaded = load_plugin_manifest(manifest.to_str().unwrap()).unwrap();
        assert!(loaded.ui.sections.is_empty());
        assert_eq!(
            asset_path(&directory, stem, "assets/main.js"),
            Some(bundle.join("assets/main.js"))
        );
        assert!(asset_path(&directory, stem, "../libgriffon_example.toml").is_none());
        assert!(asset_path(&directory, stem, "assets/outside").is_none());
        assert!(asset_path(&directory, "../libgriffon_example", "index.html").is_none());

        fs::remove_dir_all(directory).unwrap();
    }
}
