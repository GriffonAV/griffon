//! Permanent removal of detected threats (the scanner's `delete` method).
//!
//! Unlike quarantine, deletion is irreversible: the file is unlinked and no
//! copy or manifest is kept.

use std::path::{Path, PathBuf};

/// Separator inserted by the scan engine between an archive and its members
/// (`/srv/a.zip/!/member.txt`, nested: `/srv/a.zip/!/b.zip/!/member.txt`).
const ARCHIVE_MEMBER_SEPARATOR: &str = "/!/";

/// Resolves a threat path, as reported by `scan`, to the on-disk file that
/// would be removed.
///
/// An existing path is used as-is, so real file names containing `!` are never
/// truncated. Otherwise the path must be an archive member and resolves to the
/// outermost archive.
pub fn resolve_threat_target(path: &Path) -> Result<PathBuf, String> {
    if std::fs::symlink_metadata(path).is_ok() {
        return Ok(path.to_path_buf());
    }

    let s = path.to_string_lossy();
    match s.split_once(ARCHIVE_MEMBER_SEPARATOR) {
        Some((archive, _)) if !archive.is_empty() => {
            let archive = PathBuf::from(archive);
            if std::fs::symlink_metadata(&archive).is_ok() {
                Ok(archive)
            } else {
                Err(format!("{} does not exist", archive.display()))
            }
        }
        _ => Err(format!("{} does not exist", path.display())),
    }
}

/// Permanently deletes the file behind a threat path and returns the removed
/// on-disk path. Only regular files are removed: symbolic links and
/// directories are refused so that a selection can never unlink a link target
/// substitute or a whole tree.
pub fn delete_threat_file(path: &Path) -> Result<PathBuf, String> {
    let target = resolve_threat_target(path)?;

    let meta = std::fs::symlink_metadata(&target)
        .map_err(|e| format!("Failed to inspect {}: {e}", target.display()))?;
    let file_type = meta.file_type();
    if file_type.is_symlink() {
        return Err(format!(
            "Refusing to delete {}: it is a symbolic link",
            target.display()
        ));
    }
    if !file_type.is_file() {
        return Err(format!(
            "Refusing to delete {}: not a regular file",
            target.display()
        ));
    }

    std::fs::remove_file(&target)
        .map_err(|e| format!("Failed to delete {}: {e}", target.display()))?;
    log::info!("Deleted threat: {} ({})", path.display(), target.display());
    Ok(target)
}
