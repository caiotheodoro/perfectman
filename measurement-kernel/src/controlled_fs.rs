use crate::error::{InvalidationReason, KernelError, KernelResult};
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

/// Read a controlled regular file without following a final symlink. Parent
/// namespace validation remains the caller's responsibility; this primitive is
/// necessary but not sufficient against a privileged host race.
///
/// The path is first inspected with `symlink_metadata`, before any open. The
/// open also uses Linux `O_NOFOLLOW|O_NONBLOCK` and the opened file is then
/// revalidated as the same regular file. `O_NONBLOCK` has no effect on regular
/// files, but prevents a FIFO substituted after the first metadata check from
/// blocking verification indefinitely; the post-open type/identity check then
/// rejects it fail-closed.
pub fn read_file_no_follow(
    path: &Path,
    reason: InvalidationReason,
    detail_class: &'static str,
) -> KernelResult<Vec<u8>> {
    let link_meta = fs::symlink_metadata(path).map_err(|error| {
        KernelError::new(
            reason,
            detail_class,
            format!("controlled file metadata failed before open: {error}"),
        )
    })?;
    if link_meta.file_type().is_symlink() {
        return Err(KernelError::new(
            reason,
            format!("{detail_class}-symlink"),
            "controlled path final component is a symlink",
        ));
    }
    if !link_meta.is_file() {
        return Err(KernelError::new(
            reason,
            format!("{detail_class}-nonregular"),
            "controlled path is not a regular file",
        ));
    }

    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(0o404000); // Linux O_NOFOLLOW | O_NONBLOCK.
    let mut file = options.open(path).map_err(|error| {
        KernelError::new(
            reason,
            detail_class,
            format!("controlled file open failed: {error}"),
        )
    })?;
    let file_meta = file.metadata().map_err(|error| {
        KernelError::new(
            reason,
            detail_class,
            format!("controlled opened-file metadata failed: {error}"),
        )
    })?;
    if !file_meta.is_file() {
        return Err(KernelError::new(
            reason,
            format!("{detail_class}-nonregular"),
            "opened controlled path is not a regular file",
        ));
    }
    #[cfg(unix)]
    if file_meta.dev() != link_meta.dev() || file_meta.ino() != link_meta.ino() {
        return Err(KernelError::new(
            reason,
            format!("{detail_class}-identity-mismatch"),
            "opened controlled file identity differs from the pre-open metadata",
        ));
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|error| {
        KernelError::new(
            reason,
            detail_class,
            format!("controlled file read failed: {error}"),
        )
    })?;
    Ok(bytes)
}
