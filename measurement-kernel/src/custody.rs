use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::inventory::validate_controlled_relative_path;
use crate::json::{canonical_json, parse_strict_jsonl, Json};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

#[derive(Debug)]
pub struct OutputCustody {
    pub root: PathBuf,
    sealed: bool,
}

impl OutputCustody {
    pub fn create_exclusive(root: impl AsRef<Path>) -> KernelResult<Self> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir(&root).map_err(|error| {
            KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "output-root-not-exclusive",
                format!("exclusive epoch output root creation failed: {error}"),
            )
        })?;
        #[cfg(unix)]
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).map_err(|error| {
            KernelError::new(
                InvalidationReason::OutputWriteError,
                "output-root-mode",
                format!("could not set output root mode: {error}"),
            )
        })?;
        for directory in [
            "control",
            "transcript",
            "mediation",
            "rows",
            "lifecycle",
            "invalidation",
            "seal",
        ] {
            fs::create_dir(root.join(directory)).map_err(|error| {
                KernelError::new(
                    InvalidationReason::OutputWriteError,
                    "output-directory-create",
                    format!("could not create controlled output directory: {error}"),
                )
            })?;
        }
        let custody = Self {
            root,
            sealed: false,
        };
        custody.create_empty_append_file("control/world-specs.jsonl")?;
        custody.create_empty_append_file("rows/capabilities.jsonl")?;
        custody.create_empty_append_file("transcript/host-witness.jsonl")?;
        custody.create_empty_append_file("transcript/frames.rawlen")?;
        custody.create_empty_append_file("mediation/model-calls.jsonl")?;
        custody.create_empty_append_file("rows/row-operational.jsonl")?;
        custody.create_empty_append_file("lifecycle/world-events.jsonl")?;
        Ok(custody)
    }

    pub fn path(&self, relative: &str) -> KernelResult<PathBuf> {
        validate_controlled_relative_path(relative).map_err(|_| {
            KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "output-path-attack",
                "output relative path rejected",
            )
        })?;
        Ok(self.root.join(relative))
    }

    fn create_empty_append_file(&self, relative: &str) -> KernelResult<()> {
        let path = self.path(relative)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let file = options.open(path).map_err(|error| {
            KernelError::new(
                InvalidationReason::OutputWriteError,
                "append-file-create",
                format!("exclusive append file creation failed: {error}"),
            )
        })?;
        file.sync_data().map_err(|error| {
            KernelError::new(
                InvalidationReason::OutputWriteError,
                "append-file-sync",
                format!("append file sync failed: {error}"),
            )
        })?;
        Ok(())
    }

    pub fn write_exclusive_json(&self, relative: &str, value: &Json) -> KernelResult<()> {
        if self.sealed {
            return Err(after_seal_error());
        }
        self.write_exclusive_bytes(relative, format!("{}\n", canonical_json(value)).as_bytes())
    }

    pub fn write_exclusive_bytes(&self, relative: &str, bytes: &[u8]) -> KernelResult<()> {
        if self.sealed {
            return Err(after_seal_error());
        }
        let path = self.path(relative)?;
        validate_real_output_parents(&self.root, &path)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = options.open(&path).map_err(|error| {
            KernelError::new(
                InvalidationReason::OutputWriteError,
                "exclusive-write",
                format!("exclusive output write failed: {error}"),
            )
        })?;
        file.write_all(bytes)
            .and_then(|()| file.sync_data())
            .map_err(|error| {
                KernelError::new(
                    InvalidationReason::OutputWriteError,
                    "exclusive-write-io",
                    format!("exclusive output write failed: {error}"),
                )
            })?;
        let reread = crate::controlled_fs::read_file_no_follow(
            &path,
            InvalidationReason::OutputWriteError,
            "reread",
        )?;
        if reread != bytes {
            return Err(KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "write-reread-mismatch",
                "write reread byte verification failed",
            ));
        }
        Ok(())
    }

    pub fn append_jsonl(&self, relative: &str, value: &Json) -> KernelResult<()> {
        self.append_bytes(relative, format!("{}\n", canonical_json(value)).as_bytes())
    }

    pub fn append_bytes(&self, relative: &str, bytes: &[u8]) -> KernelResult<()> {
        if self.sealed {
            return Err(after_seal_error());
        }
        let path = self.path(relative)?;
        validate_real_output_parents(&self.root, &path)?;
        let mut options = OpenOptions::new();
        options.append(true);
        #[cfg(unix)]
        options.custom_flags(0o400000); // O_NOFOLLOW on Linux.
        let mut file = options.open(path).map_err(|error| {
            KernelError::new(
                InvalidationReason::OutputWriteError,
                "append-open",
                format!("append-only output open failed: {error}"),
            )
        })?;
        file.write_all(bytes)
            .and_then(|()| file.sync_data())
            .map_err(|error| {
                KernelError::new(
                    InvalidationReason::OutputWriteError,
                    "append-io",
                    format!("append-only output write failed: {error}"),
                )
            })?;
        Ok(())
    }

    pub fn mark_sealed(&mut self) {
        self.sealed = true;
    }
}

fn after_seal_error() -> KernelError {
    KernelError::new(
        InvalidationReason::OutputAfterSeal,
        "kernel-append-after-seal",
        "kernel refused output mutation after final sealing",
    )
}

fn validate_real_output_parents(root: &Path, path: &Path) -> KernelResult<()> {
    let relative = path.strip_prefix(root).map_err(|_| {
        KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "outside-output-root",
            "output path escapes root",
        )
    })?;
    let mut cursor = root.to_path_buf();
    let parent_count = relative.components().count().saturating_sub(1);
    for component in relative.components().take(parent_count) {
        cursor.push(component.as_os_str());
        let meta = fs::symlink_metadata(&cursor).map_err(|_| {
            KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "missing-output-parent",
                "output parent missing",
            )
        })?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "output-parent-not-real-directory",
                "output parent is symlink or non-directory",
            ));
        }
    }
    Ok(())
}

pub(crate) fn read_controlled_output_bytes(path: &Path) -> KernelResult<Vec<u8>> {
    crate::controlled_fs::read_file_no_follow(
        path,
        InvalidationReason::OutputCustodyViolation,
        "controlled-read",
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputArtifact {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
    pub entry_type: String,
    pub mode: u64,
}

pub fn collect_output_artifacts(
    root: &Path,
    include_seal: bool,
) -> KernelResult<Vec<OutputArtifact>> {
    let mut artifacts = Vec::new();
    walk_output(root, root, include_seal, &mut artifacts)?;
    artifacts.sort_by(|left, right| left.path.as_bytes().cmp(right.path.as_bytes()));
    Ok(artifacts)
}

fn walk_output(
    root: &Path,
    directory: &Path,
    include_seal: bool,
    artifacts: &mut Vec<OutputArtifact>,
) -> KernelResult<()> {
    let mut entries = fs::read_dir(directory)
        .map_err(|_| custody_error("read-dir"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| custody_error("read-dir-entry"))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let relative = path
            .strip_prefix(root)
            .map_err(|_| custody_error("outside-root"))?
            .to_string_lossy()
            .replace('\\', "/");
        validate_controlled_relative_path(&relative)
            .map_err(|_| custody_error("unsafe-output-name"))?;
        let meta = fs::symlink_metadata(&path).map_err(|_| custody_error("lstat"))?;
        if meta.file_type().is_symlink() || !(meta.is_file() || meta.is_dir()) {
            return Err(KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "nonregular-output-entry",
                format!("{relative} is symlink, special file, or nonregular output"),
            ));
        }
        #[cfg(unix)]
        if meta.is_file() && meta.nlink() != 1 {
            return Err(KernelError::new(
                InvalidationReason::OutputCustodyViolation,
                "output-hardlink-custody",
                format!("{relative} has ambiguous hard-link custody"),
            ));
        }
        if meta.is_dir() {
            #[cfg(unix)]
            let mode = u64::from(meta.mode() & 0o7777);
            #[cfg(not(unix))]
            let mode = 0;
            artifacts.push(OutputArtifact {
                path: relative.clone(),
                bytes: 0,
                sha256: crate::sha256::sha256_hex(b""),
                entry_type: "directory".to_owned(),
                mode,
            });
            walk_output(root, &path, include_seal, artifacts)?;
        } else {
            if !include_seal && relative == "seal/epoch-seal.json" {
                continue;
            }
            let bytes = read_controlled_output_bytes(&path)?;
            #[cfg(unix)]
            let mode = u64::from(meta.mode() & 0o7777);
            #[cfg(not(unix))]
            let mode = 0;
            artifacts.push(OutputArtifact {
                path: relative,
                bytes: bytes.len() as u64,
                sha256: crate::sha256::sha256_hex(&bytes),
                entry_type: "regular-file".to_owned(),
                mode,
            });
        }
    }
    Ok(())
}

fn custody_error(class: &'static str) -> KernelError {
    KernelError::new(
        InvalidationReason::OutputCustodyViolation,
        class,
        "output custody validation failed",
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptChainVerification {
    pub records: u64,
    pub first_prev_sha256: Option<String>,
    pub tip_sha256: Option<String>,
}

pub fn verify_transcript_chain_detailed(root: &Path) -> KernelResult<TranscriptChainVerification> {
    let path = root.join("transcript/host-witness.jsonl");
    let bytes = read_controlled_output_bytes(&path)?;
    let records = parse_strict_jsonl(&bytes)?;
    let mut expected_seq = 1u64;
    let mut prior_hash: Option<String> = None;
    let mut first_prev_sha256: Option<String> = None;
    for record in records {
        crate::schema::validate_embedded_schema(
            include_str!("../schema/v1/host-witness-record.schema.json"),
            &record,
        )?;
        let object = crate::json::require_object(&record, "host-witness-record")?;
        let seq = object
            .get("hostSeq")
            .and_then(Json::as_i64)
            .ok_or_else(|| custody_error("host-seq-type"))?;
        if seq != expected_seq as i64 {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "host-sequence-gap",
                "host witness sequence is not contiguous",
            ));
        }
        let prev = object
            .get("prevRecordSha256")
            .and_then(Json::as_str)
            .ok_or_else(|| custody_error("prev-hash-type"))?;
        if first_prev_sha256.is_none() {
            first_prev_sha256 = Some(prev.to_owned());
        }
        if prior_hash
            .as_deref()
            .is_some_and(|expected| expected != prev)
        {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "hash-chain-break",
                "host witness hash chain is broken",
            ));
        }
        let mut without_tip = object.clone();
        let tip = without_tip
            .remove("recordSha256")
            .and_then(|value| value.as_str().map(str::to_owned))
            .ok_or_else(|| custody_error("tip-hash-type"))?;
        let recomputed =
            crate::sha256::sha256_hex(canonical_json(&Json::Object(without_tip)).as_bytes());
        if recomputed != tip {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "record-hash-mismatch",
                "host witness record hash does not recompute",
            ));
        }
        prior_hash = Some(tip);
        expected_seq += 1;
    }
    Ok(TranscriptChainVerification {
        records: expected_seq.saturating_sub(1),
        first_prev_sha256,
        tip_sha256: prior_hash,
    })
}

pub fn verify_transcript_chain(root: &Path) -> KernelResult<u64> {
    Ok(verify_transcript_chain_detailed(root)?.records)
}

pub fn artifacts_json(artifacts: &[OutputArtifact]) -> Json {
    crate::json::arr(artifacts.iter().map(|artifact| {
        crate::json::obj([
            ("path", crate::json::s(&artifact.path)),
            ("bytes", crate::json::i(artifact.bytes as i64)),
            ("sha256", crate::json::s(&artifact.sha256)),
            ("entryType", crate::json::s(&artifact.entry_type)),
            ("mode", crate::json::i(artifact.mode as i64)),
        ])
    }))
}

pub fn artifact_map(artifacts: &[OutputArtifact]) -> BTreeMap<String, OutputArtifact> {
    artifacts
        .iter()
        .map(|artifact| (artifact.path.clone(), artifact.clone()))
        .collect()
}
