use crate::error::{InvalidationReason, KernelError, KernelResult};
use std::fs::OpenOptions;
use std::io::Read;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

/// Read a controlled regular file without following a final symlink. Parent
/// namespace validation remains the caller's responsibility; this primitive is
/// necessary but not sufficient against a privileged host race.
pub fn read_file_no_follow(
    path: &Path,
    reason: InvalidationReason,
    detail_class: &'static str,
) -> KernelResult<Vec<u8>> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(0o400000); // Linux O_NOFOLLOW.
    let mut file = options.open(path).map_err(|error| {
        KernelError::new(
            reason,
            detail_class,
            format!("controlled file open failed: {error}"),
        )
    })?;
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
