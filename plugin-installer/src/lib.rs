//! Frontend files carried by a Griffon plugin ZIP.

use std::{
    ffi::OsString,
    fs,
    io::{self, Read},
    os::unix::fs::PermissionsExt,
    path::{Component, Path, PathBuf},
};

const MAX_FRONTEND_SIZE: u64 = 256 * 1024 * 1024;

/// Tracks the frontend files staged by either ZIP installer.
#[derive(Default)]
pub struct FrontendBundle {
    directory: Option<OsString>,
    size: u64,
}

impl FrontendBundle {
    /// Stage an entry in the frontend tree, returning false for other ZIP entries.
    pub fn extract(
        &mut self,
        staging: &Path,
        path: &Path,
        entry: &mut impl Read,
        directory_entry: bool,
        symlink: bool,
    ) -> Result<bool, String> {
        let Some(directory) = path.iter().next().filter(|name| {
            name.to_str()
                .is_some_and(|name| name.ends_with("_custom_ui"))
        }) else {
            return Ok(false);
        };

        if symlink || path.components().any(|component| {
            !matches!(component, Component::Normal(name) if name.to_str().is_some_and(|name| !name.starts_with('.') && !name.contains('\\')))
        }) {
            return Err("Invalid frontend asset path".into());
        }
        if self
            .directory
            .as_deref()
            .is_some_and(|existing| existing != directory)
        {
            return Err("Archive contains multiple frontend directories".into());
        }
        self.directory = Some(directory.to_owned());
        if directory_entry {
            return Ok(true);
        }
        if path == Path::new(directory) {
            return Err("Frontend bundle must be a directory".into());
        }
        let destination = staging.join(path);
        let parent = destination.parent().ok_or("Invalid frontend asset path")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        for directory in parent.ancestors().take_while(|dir| *dir != staging) {
            fs::set_permissions(directory, fs::Permissions::from_mode(0o755))
                .map_err(|error| error.to_string())?;
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .map_err(|error| error.to_string())?;
        let limit = MAX_FRONTEND_SIZE - self.size;
        let written =
            io::copy(&mut entry.take(limit + 1), &mut file).map_err(|error| error.to_string())?;
        if written > limit {
            return Err("Frontend is too large".into());
        }
        file.set_permissions(fs::Permissions::from_mode(0o644))
            .map_err(|error| error.to_string())?;
        self.size += written;
        Ok(true)
    }

    /// Check that the frontend belongs to this manifest and has an entry point.
    pub fn validate(self, staging: &Path, manifest: &Path) -> Result<Option<PathBuf>, String> {
        let Some(directory) = self.directory else {
            return Ok(None);
        };
        let stem = manifest
            .file_stem()
            .and_then(|stem| stem.to_str())
            .ok_or("Invalid manifest filename")?;
        let source = staging.join(&directory);
        let contents = fs::read_to_string(manifest).map_err(|error| error.to_string())?;
        let metadata: toml::Value = toml::from_str(&contents).map_err(|error| error.to_string())?;
        if directory != format!("{stem}_custom_ui").as_str()
            || !source.join("index.html").is_file()
            || metadata
                .get("plugin")
                .and_then(|table| table.get("custom_ui"))
                .and_then(toml::Value::as_bool)
                != Some(true)
        {
            return Err(
                "Frontend must match the plugin manifest, enable custom_ui, and contain index.html"
                    .into(),
            );
        }
        Ok(Some(source))
    }
}

/// Replace the installed UI once its assets have been validated.
pub fn install_frontend(
    source: Option<PathBuf>,
    plugin_directory: &Path,
    mut staging: tempfile::TempDir,
) -> Result<(), String> {
    let Some(source) = source else {
        return Ok(());
    };
    let destination =
        plugin_directory.join(source.file_name().ok_or("Invalid frontend directory")?);
    let previous = staging.path().join("previous-frontend");
    let had_previous = match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_dir() => {
            fs::rename(&destination, &previous).map_err(|error| error.to_string())?;
            true
        }
        Ok(_) => return Err("Frontend destination is not a directory".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.to_string()),
    };
    if let Err(error) = fs::rename(source, &destination) {
        if had_previous {
            if let Err(restore_error) = fs::rename(&previous, &destination) {
                staging.disable_cleanup(true);
                return Err(format!(
                    "Could not restore frontend at {}: {restore_error}",
                    previous.display()
                ));
            }
        }
        return Err(format!("Could not install frontend: {error}"));
    }
    Ok(())
}
