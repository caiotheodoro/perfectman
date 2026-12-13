use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{
    canonical_json, exact_keys, is_sha256_hex, required_bool, required_i64, required_string, Json,
};
use crate::sha256::sha256_hex;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

pub const INVENTORY_KIND: &str = "perfectman-artifact-inventory-v1";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InventoryEntry {
    pub path: String,
    pub role: String,
    pub sha256: String,
    pub bytes: u64,
    pub mode: u64,
    pub entry_type: String,
    pub custody_class: String,
    pub provenance_class: String,
    pub required: bool,
}

#[derive(Debug, Clone)]
pub struct ArtifactInventory {
    pub document: Json,
    pub inventory_id: String,
    pub entries: Vec<InventoryEntry>,
    pub digest: String,
}

pub fn validate_controlled_relative_path(path: &str) -> KernelResult<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || !path.is_ascii()
        || path.chars().any(|ch| ch.is_control())
    {
        return Err(path_error("forbidden-path-character"));
    }
    // Reject lexical aliases before platform component normalization. Rust
    // `Path::components()` silently collapses repeated separators and interior
    // `.` components, so exact controlled-path identity must be established
    // from the original lexical string first.
    if path.starts_with("./")
        || path.ends_with('/')
        || path.contains("//")
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(path_error("lexical-normalization-alias"));
    }
    let mut first = true;
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => {
                let text = part
                    .to_str()
                    .ok_or_else(|| path_error("non-utf8-component"))?;
                if text.is_empty() {
                    return Err(path_error("empty-component"));
                }
                if first && text.len() >= 2 && text.as_bytes()[1] == b':' {
                    return Err(path_error("drive-prefix"));
                }
                first = false;
            }
            Component::CurDir
            | Component::ParentDir
            | Component::RootDir
            | Component::Prefix(_) => {
                return Err(path_error("unsafe-component"));
            }
        }
    }
    if first {
        return Err(path_error("empty-path"));
    }
    Ok(())
}

fn path_error(class: &'static str) -> KernelError {
    KernelError::new(
        InvalidationReason::InventoryPathAttack,
        class,
        "controlled relative artifact path rejected",
    )
}

pub fn parse_inventory(document: Json) -> KernelResult<ArtifactInventory> {
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/artifact-inventory.schema.json"),
        &document,
    )?;
    let object = crate::json::require_object(&document, "artifact-inventory")?;
    exact_keys(
        object,
        &[
            "schemaVersion",
            "kind",
            "inventoryId",
            "createdAt",
            "timestampAuthority",
            "externalPinAuthority",
            "entries",
            "limitations",
        ],
        "artifact-inventory",
    )?;
    if crate::json::required_i64(object, "schemaVersion", "artifact-inventory")? != 1 {
        return Err(KernelError::new(
            InvalidationReason::VersionMismatch,
            "artifact-inventory-version",
            "artifact inventory schemaVersion must be 1",
        ));
    }
    if required_string(object, "kind", "artifact-inventory")? != INVENTORY_KIND {
        return Err(schema_kind_error("artifact-inventory"));
    }
    if required_string(object, "timestampAuthority", "artifact-inventory")?
        != "self_asserted_not_external"
    {
        return Err(schema_kind_error("timestamp-authority"));
    }
    if required_string(object, "externalPinAuthority", "artifact-inventory")? != "absent" {
        return Err(schema_kind_error("external-pin-authority"));
    }
    if !crate::json::is_canonical_timestamp(required_string(
        object,
        "createdAt",
        "artifact-inventory",
    )?) {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "artifact-inventory-timestamp",
            "createdAt is not a canonical UTC millisecond timestamp",
        ));
    }
    let limitations = object
        .get("limitations")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::TypeMismatch,
                "limitations",
                "expected array",
            )
        })?;
    if !limitations
        .iter()
        .any(|value| value.as_str() == Some("local-inventory-not-external-proof"))
    {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "inventory-limitation-missing",
            "inventory must disclose local-inventory-not-external-proof",
        ));
    }
    let raw_entries = object
        .get("entries")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::TypeMismatch,
                "entries",
                "expected array",
            )
        })?;
    let mut entries = Vec::new();
    for raw in raw_entries {
        let entry_object = crate::json::require_object(raw, "inventory-entry")?;
        exact_keys(
            entry_object,
            &[
                "path",
                "role",
                "sha256",
                "bytes",
                "mode",
                "entryType",
                "custodyClass",
                "provenanceClass",
                "build",
                "required",
            ],
            "inventory-entry",
        )?;
        let path = required_string(entry_object, "path", "inventory-entry")?.to_owned();
        validate_controlled_relative_path(&path)?;
        let sha256 = required_string(entry_object, "sha256", "inventory-entry")?.to_owned();
        if !is_sha256_hex(&sha256) {
            return Err(inventory_error("bad-sha256"));
        }
        let bytes = required_i64(entry_object, "bytes", "inventory-entry")?;
        let mode = required_i64(entry_object, "mode", "inventory-entry")?;
        if bytes < 0 || !(0..=0o7777).contains(&mode) {
            return Err(inventory_error("bad-size-or-mode"));
        }
        let entry_type = required_string(entry_object, "entryType", "inventory-entry")?.to_owned();
        if entry_type != "regular-file" {
            return Err(KernelError::new(
                InvalidationReason::InventoryNonregularEntry,
                "inventory-entry-type",
                "only regular-file inventory entries are admitted",
            ));
        }
        let custody_class =
            required_string(entry_object, "custodyClass", "inventory-entry")?.to_owned();
        if !matches!(
            custody_class.as_str(),
            "immutable-git-object"
                | "controlled-local-file"
                | "cache-verified-file"
                | "fixture-generated"
                | "unverified-local-file"
        ) {
            return Err(inventory_error("bad-custody-class"));
        }
        let provenance_class =
            required_string(entry_object, "provenanceClass", "inventory-entry")?.to_owned();
        if !matches!(
            provenance_class.as_str(),
            "build-recipe-output"
                | "revision-pinned-download"
                | "self-declared-input"
                | "synthetic-fixture"
        ) {
            return Err(inventory_error("bad-provenance-class"));
        }
        let role = required_string(entry_object, "role", "inventory-entry")?.to_owned();
        if !matches!(
            role.as_str(),
            "kernel-binary"
                | "schema-bundle"
                | "firecracker-binary"
                | "guest-kernel"
                | "guest-initrd"
                | "workload-image"
                | "inference-image"
                | "workload-closure"
                | "model-gguf"
                | "persona-bundle"
                | "scenario-frame"
                | "row-manifest"
                | "runtime-lock"
                | "config"
                | "fixture-input"
        ) {
            return Err(inventory_error("bad-role"));
        }
        match entry_object.get("build") {
            Some(Json::Null) => {}
            Some(build) => {
                let build_object = crate::json::require_object(build, "inventory-entry-build")?;
                exact_keys(
                    build_object,
                    &["recipeSha256", "builderVersion", "doubleBuildEqual"],
                    "inventory-entry-build",
                )?;
                if !is_sha256_hex(required_string(
                    build_object,
                    "recipeSha256",
                    "inventory-entry-build",
                )?) {
                    return Err(inventory_error("bad-build-recipe-sha256"));
                }
                required_string(build_object, "builderVersion", "inventory-entry-build")?;
                required_bool(build_object, "doubleBuildEqual", "inventory-entry-build")?;
            }
            _ => return Err(inventory_error("bad-build-nullness")),
        }
        entries.push(InventoryEntry {
            path,
            role,
            sha256,
            bytes: bytes as u64,
            mode: mode as u64,
            entry_type,
            custody_class,
            provenance_class,
            required: required_bool(entry_object, "required", "inventory-entry")?,
        });
    }
    if entries.is_empty() {
        return Err(inventory_error("empty-inventory"));
    }
    for pair in entries.windows(2) {
        if pair[0].path == pair[1].path {
            return Err(inventory_error("duplicate-path"));
        }
        if pair[0].path.as_bytes() > pair[1].path.as_bytes() {
            return Err(inventory_error("entries-not-byte-sorted"));
        }
    }
    // Comparative inventory identity is stable across independently generated
    // copies: schema/kind/version plus exact entries only. Operational creation
    // time, minted inventory ids, limitations, and pin-authority disclosures
    // remain in the document but deliberately do not perturb the input digest.
    let stable_inventory_payload = crate::json::obj([
        ("schemaVersion", crate::json::i(1)),
        ("kind", crate::json::s(INVENTORY_KIND)),
        (
            "entries",
            object
                .get("entries")
                .cloned()
                .unwrap_or(Json::Array(Vec::new())),
        ),
    ]);
    let digest = sha256_hex(canonical_json(&stable_inventory_payload).as_bytes());
    Ok(ArtifactInventory {
        inventory_id: required_string(object, "inventoryId", "artifact-inventory")?.to_owned(),
        document,
        entries,
        digest,
    })
}

fn schema_kind_error(class: &'static str) -> KernelError {
    KernelError::new(
        InvalidationReason::SchemaViolation,
        class,
        "closed schema constant mismatch",
    )
}

fn inventory_error(class: &'static str) -> KernelError {
    KernelError::new(
        InvalidationReason::InventoryMismatch,
        class,
        "artifact inventory semantic validation failed",
    )
}

pub fn validate_inventory_input_root_anchor(input_root: &Path) -> KernelResult<()> {
    let meta = fs::symlink_metadata(input_root).map_err(|_| {
        KernelError::new(
            InvalidationReason::InventoryPathAttack,
            "input-root-not-directory",
            "inventory input root is missing or cannot be inspected without following symlinks",
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err(KernelError::new(
            InvalidationReason::InventoryPathAttack,
            "input-root-symlink-rejected",
            "inventory input root anchor is a symlink and is rejected fail-closed",
        ));
    }
    if !meta.is_dir() {
        return Err(KernelError::new(
            InvalidationReason::InventoryPathAttack,
            "input-root-not-directory",
            "inventory input root is not a real directory",
        ));
    }
    Ok(())
}

pub fn verify_inventory_files(
    inventory: &ArtifactInventory,
    input_root: &Path,
) -> KernelResult<()> {
    validate_inventory_input_root_anchor(input_root)?;
    for entry in &inventory.entries {
        verify_inventory_entry(entry, input_root)?;
    }
    Ok(())
}

fn verify_inventory_entry(entry: &InventoryEntry, input_root: &Path) -> KernelResult<()> {
    validate_controlled_relative_path(&entry.path)?;
    let path = input_root.join(&entry.path);
    validate_real_parents(input_root, &path)?;
    // Inspect type before opening. FIFOs and other nonregular controlled
    // inputs must fail promptly as typed custody errors rather than blocking
    // in a read-only open. The open below remains no-follow/nonblocking-safe
    // and the opened-file identity is compared with this pre-open metadata.
    let link_meta = fs::symlink_metadata(&path).map_err(|_| inventory_error("missing-entry"))?;
    if link_meta.file_type().is_symlink() {
        return Err(KernelError::new(
            InvalidationReason::InventoryNonregularEntry,
            "final-symlink-rejected",
            "final inventory path is a symlink",
        ));
    }
    if !link_meta.is_file() {
        return Err(KernelError::new(
            InvalidationReason::InventoryNonregularEntry,
            "inventory-entry-not-regular",
            format!("{} is not a regular file", entry.path),
        ));
    }
    let file = open_controlled_file(&path)?;
    let file_meta = file
        .metadata()
        .map_err(|_| inventory_error("metadata-failed"))?;
    if !file_meta.is_file() {
        return Err(KernelError::new(
            InvalidationReason::InventoryNonregularEntry,
            "inventory-entry-not-regular",
            format!("{} opened as a nonregular file", entry.path),
        ));
    }
    #[cfg(unix)]
    {
        if file_meta.dev() != link_meta.dev() || file_meta.ino() != link_meta.ino() {
            return Err(inventory_error("opened-file-identity-mismatch"));
        }
        if file_meta.nlink() != 1 {
            return Err(KernelError::new(
                InvalidationReason::InventoryHardlinkCustody,
                "inventory-entry-hardlink",
                format!("{} has ambiguous hard-link custody", entry.path),
            ));
        }
    }
    if file_meta.len() != entry.bytes {
        return Err(inventory_error("byte-count-mismatch"));
    }
    #[cfg(unix)]
    if u64::from(file_meta.mode() & 0o7777) != entry.mode {
        return Err(inventory_error("mode-mismatch"));
    }
    let mut bytes = Vec::new();
    let mut file = file;
    file.read_to_end(&mut bytes)
        .map_err(|_| inventory_error("read-failed"))?;
    if sha256_hex(&bytes) != entry.sha256 {
        return Err(KernelError::new(
            InvalidationReason::ImageMutation,
            "entry-sha256-mismatch",
            format!("{} digest does not match inventory", entry.path),
        ));
    }
    Ok(())
}

fn validate_real_parents(root: &Path, path: &Path) -> KernelResult<()> {
    // Every parent component beneath the caller-supplied real input root is
    // inspected with symlink_metadata. This closes nested parent symlinks in
    // the controlled tree. Ancestors above the operator-supplied root are not
    // claimed as controlled input namespace and are documented as out of scope.
    let relative = path
        .strip_prefix(root)
        .map_err(|_| path_error("outside-input-root"))?;
    let mut cursor = root.to_path_buf();
    let parent_count = relative.components().count().saturating_sub(1);
    for component in relative.components().take(parent_count) {
        cursor.push(component.as_os_str());
        let meta = fs::symlink_metadata(&cursor).map_err(|_| path_error("missing-parent"))?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(path_error("parent-not-real-directory"));
        }
    }
    Ok(())
}

fn open_controlled_file(path: &Path) -> KernelResult<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(0o404000); // Linux O_NOFOLLOW|O_NONBLOCK: reject final symlinks and never block on a substituted FIFO.
    options.open(path).map_err(|error| {
        if error.raw_os_error() == Some(40) {
            KernelError::new(
                InvalidationReason::InventoryNonregularEntry,
                "final-symlink-rejected",
                "final inventory path is a symlink",
            )
        } else {
            inventory_error("controlled-open-failed")
        }
    })
}

pub fn inventory_input_root(inventory_path: &Path) -> PathBuf {
    inventory_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}
