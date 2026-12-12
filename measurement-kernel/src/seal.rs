use crate::custody::{
    artifact_map, artifacts_json, collect_output_artifacts, verify_transcript_chain,
    verify_transcript_chain_detailed, OutputCustody,
};
use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{
    arr, b, canonical_json, i, is_sha256_hex, obj, parse_strict_json, parse_strict_jsonl, s, Json,
};
use crate::sha256::sha256_hex;
use std::fs;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

pub const EPOCH_SEAL_KIND: &str = "perfectman-epoch-seal-v1";
pub const SEAL_PATH: &str = "seal/epoch-seal.json";

#[allow(clippy::too_many_arguments)] // the seal context is explicit versioned custody state
pub fn build_epoch_seal(
    epoch_id: &str,
    seal_type: &str,
    root: &Path,
    transcript_tip: &str,
    transcript_genesis: &str,
    transcript_records: u64,
    capability_report_digest: &str,
    input_inventory_digest: &str,
    invalidation: Option<&Json>,
    fixture_backend: bool,
) -> KernelResult<Json> {
    let artifacts = collect_output_artifacts(root, false)?;
    let root_meta = fs::symlink_metadata(root).map_err(|error| {
        KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "output-root-metadata-unavailable",
            format!("could not inspect output root anchor: {error}"),
        )
    })?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "output-root-not-real-directory",
            "output root anchor is a symlink or non-directory",
        ));
    }
    #[cfg(unix)]
    let root_mode = u64::from(root_meta.mode() & 0o7777);
    #[cfg(not(unix))]
    let root_mode = 0;
    let transcript_path = root.join("transcript/host-witness.jsonl");
    let transcript_bytes_vec = crate::custody::read_controlled_output_bytes(&transcript_path)?;
    let transcript_sha256 = sha256_hex(&transcript_bytes_vec);
    let transcript_bytes = transcript_bytes_vec.len() as u64;
    let mut limitations = vec![
        s("self-asserted-time-not-external-timestamping"),
        s("host-transcription-order-not-external-causal-truth"),
        s("no-host-honesty-proof"),
        s("no-hypervisor-honesty-proof"),
        s("no-physical-tenancy-proof"),
        s("no-owner-authorization-proof"),
        s("no-external-freeze-proof"),
        s("seal-does-not-authenticate-itself"),
        s("privileged-host-rewrite-before-external-custody-residual-risk"),
    ];
    if fixture_backend {
        limitations.push(s("fixture-backend-no-isolation-machinery-only"));
    }
    Ok(obj([
        ("schemaVersion", i(1)),
        ("kind", s(EPOCH_SEAL_KIND)),
        ("epochId", s(epoch_id)),
        ("sealType", s(seal_type)),
        ("artifacts", artifacts_json(&artifacts)),
        (
            "outputRoot",
            obj([("entryType", s("directory")), ("mode", i(root_mode as i64))]),
        ),
        (
            "transcript",
            obj([
                ("path", s("transcript/host-witness.jsonl")),
                ("bytes", i(transcript_bytes as i64)),
                ("sha256", s(transcript_sha256)),
                ("recordCount", i(transcript_records as i64)),
                ("tipSha256", s(transcript_tip)),
                ("genesisSha256", s(transcript_genesis)),
            ]),
        ),
        ("capabilityReportDigest", s(capability_report_digest)),
        ("inputInventoryDigest", s(input_inventory_digest)),
        ("invalidation", invalidation.cloned().unwrap_or(Json::Null)),
        ("limitations", arr(limitations)),
        ("final", b(true)),
        ("hardwareIsolation", b(false)),
        ("isolationClass", s("none-synthetic-fixture")),
        (
            "scientificAdmissibility",
            if fixture_backend {
                s("machinery-only-never-measurement")
            } else {
                s("not-established")
            },
        ),
    ]))
}

#[allow(clippy::too_many_arguments)] // the seal context is explicit versioned custody state
pub fn seal_epoch(
    custody: &mut OutputCustody,
    epoch_id: &str,
    seal_type: &str,
    transcript_tip: &str,
    transcript_genesis: &str,
    transcript_records: u64,
    capability_report_digest: &str,
    input_inventory_digest: &str,
    invalidation: Option<&Json>,
    fixture_backend: bool,
) -> KernelResult<Json> {
    verify_transcript_chain(&custody.root)?;
    let seal = build_epoch_seal(
        epoch_id,
        seal_type,
        &custody.root,
        transcript_tip,
        transcript_genesis,
        transcript_records,
        capability_report_digest,
        input_inventory_digest,
        invalidation,
        fixture_backend,
    )?;
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/epoch-seal.schema.json"),
        &seal,
    )?;
    validate_fixture_seal_markers(&seal)?;
    custody.write_exclusive_json(SEAL_PATH, &seal)?;
    custody.mark_sealed();
    Ok(seal)
}

fn validate_fixture_seal_markers(seal: &Json) -> KernelResult<()> {
    // Generation in this lane is fixture-only. Verification uses the broader
    // backend-context cross-check below; this generation-time invariant is the
    // corresponding fixture specialization and is intentionally identical in
    // substance, not a stringly isolated special case.
    validate_seal_against_backend_context(
        seal,
        false,
        "none-synthetic-fixture",
        "machinery-only-never-measurement",
    )
}

fn validate_seal_against_backend_context(
    seal: &Json,
    hardware_isolation: bool,
    isolation_class: &str,
    scientific_admissibility: &str,
) -> KernelResult<()> {
    // The closed v1 ontology has exactly one usable backend: the synthetic
    // fixture. These are exact conjunctions, not an `or` classification. A
    // future real backend must version the contract rather than reuse v1.
    let closed_v1_fixture_context = !hardware_isolation
        && isolation_class == "none-synthetic-fixture"
        && scientific_admissibility == "machinery-only-never-measurement";
    if !closed_v1_fixture_context {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "capability-backend-state-not-closed-v1-fixture",
            "backend capability state is outside the closed non-isolating v1 fixture ontology",
        ));
    }

    // This function is deliberately tolerant of missing or wrongly typed seal
    // fields: the exact schema validator owns those classifications. When a
    // recognized coherent-looking value is present, however, check it here
    // before schema validation so semantic overclaims keep their typed backend
    // mismatch rather than collapsing into a generic enum error.
    if let Some(seal_isolation) = seal.get("hardwareIsolation").and_then(Json::as_bool) {
        if seal_isolation != hardware_isolation {
            return Err(KernelError::new(
                InvalidationReason::FixtureMisrepresentedAsIsolation,
                "seal-backend-context-mismatch",
                "seal isolation bit contradicts the sealed backend capability context",
            ));
        }
    }
    if let Some(seal_admissibility) = seal.get("scientificAdmissibility").and_then(Json::as_str) {
        if matches!(
            seal_admissibility,
            "machinery-only-never-measurement" | "not-established"
        ) && seal_admissibility != scientific_admissibility
        {
            return Err(KernelError::new(
                InvalidationReason::FixtureMisrepresentedAsIsolation,
                "seal-backend-context-mismatch",
                "seal admissibility contradicts the sealed backend capability context",
            ));
        }
    }
    let Some(seal_type) = seal.get("sealType").and_then(Json::as_str) else {
        return Ok(());
    };
    if !matches!(
        seal_type,
        "valid-complete"
            | "invalid-terminal"
            | "incomplete-no-analysis"
            | "fixture-pass"
            | "fixture-attack-rejected"
    ) {
        // Unknown strings are schemaenum errors, not backend-context values.
        return Ok(());
    }
    if !matches!(seal_type, "fixture-pass" | "fixture-attack-rejected") {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-type-backend-class-mismatch",
            "v1 admits only fixture seal types because the sole usable backend is the non-isolating synthetic fixture",
        ));
    }
    let invalidation_is_object = seal
        .get("invalidation")
        .is_some_and(|value| matches!(value, Json::Object(_)));
    match seal_type {
        "fixture-pass" if invalidation_is_object => {
            return Err(KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-pass-carries-invalidation",
                "complete pass seal cannot carry a terminal invalidation object",
            ));
        }
        "fixture-attack-rejected" if !invalidation_is_object => {
            return Err(KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-terminal-invalidation-missing",
                "terminal/rejected seal must carry its typed invalidation object",
            ));
        }
        _ => {}
    }
    Ok(())
}

fn backend_state_error(detail_class: &'static str, message: &'static str) -> KernelError {
    KernelError::new(InvalidationReason::SealMismatch, detail_class, message)
}

fn backend_bool(backend: &Json, key: &str) -> KernelResult<bool> {
    backend.get(key).and_then(Json::as_bool).ok_or_else(|| {
        backend_state_error(
            "capability-backend-field-missing",
            "backend entry lacks a required boolean machine-readable state field",
        )
    })
}

fn backend_string<'a>(backend: &'a Json, key: &str) -> KernelResult<&'a str> {
    backend.get(key).and_then(Json::as_str).ok_or_else(|| {
        backend_state_error(
            "capability-backend-field-missing",
            "backend entry lacks a required string machine-readable state field",
        )
    })
}

fn backend_blockers(backend: &Json) -> KernelResult<Vec<&str>> {
    backend
        .get("blockers")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            backend_state_error(
                "capability-backend-blockers-missing",
                "backend entry lacks its machine-readable blocker list",
            )
        })?
        .iter()
        .map(|blocker| {
            blocker.as_str().ok_or_else(|| {
                backend_state_error(
                    "capability-backend-blocker-type-mismatch",
                    "backend blocker is not a string",
                )
            })
        })
        .collect()
}

fn require_backend_state(
    backend: &Json,
    name: &str,
    available: Option<bool>,
    usable: bool,
    hardware_isolation: bool,
    isolation_class: &str,
    scientific_admissibility: &str,
) -> KernelResult<()> {
    if backend_string(backend, "backend")? != name
        || backend_bool(backend, "usable")? != usable
        || backend_bool(backend, "hardwareIsolation")? != hardware_isolation
        || backend_string(backend, "isolationClass")? != isolation_class
        || backend_string(backend, "scientificAdmissibility")? != scientific_admissibility
        || available.is_some_and(|expected| {
            backend_bool(backend, "available").unwrap_or(!expected) != expected
        })
    {
        return Err(backend_state_error(
            "capability-backend-state-not-closed-v1",
            "backend state is not the exact closed v1 state",
        ));
    }
    Ok(())
}

fn validate_fixture_backend_v1(backend: &Json) -> KernelResult<()> {
    require_backend_state(
        backend,
        "fixture",
        Some(true),
        true,
        false,
        "none-synthetic-fixture",
        "machinery-only-never-measurement",
    )?;
    if !backend_blockers(backend)?.is_empty() {
        return Err(backend_state_error(
            "capability-fixture-blockers-not-empty",
            "the usable v1 fixture backend must have an exactly empty blocker list",
        ));
    }
    Ok(())
}

fn validate_firecracker_backend_v1(backend: &Json) -> KernelResult<()> {
    require_backend_state(
        backend,
        "firecracker",
        None,
        false,
        false,
        "hardware-assisted-guest-boundary-unproven-host",
        "unavailable-not-scientifically-admissible",
    )?;
    let blockers = backend_blockers(backend)?;
    for required in [
        "backend-not-implemented-fail-closed-stub",
        "dedicated-host-and-governance-authorization-absent",
    ] {
        if !blockers.contains(&required) {
            return Err(backend_state_error(
                "capability-firecracker-fail-closed-blocker-missing",
                "firecracker v1 state must retain its fail-closed-stub and authorization blockers",
            ));
        }
    }
    let mut sorted_blockers = blockers.clone();
    sorted_blockers.sort_unstable();
    let before_dedup = sorted_blockers.len();
    sorted_blockers.dedup();
    if sorted_blockers.len() != before_dedup {
        return Err(backend_state_error(
            "capability-firecracker-blockers-duplicate",
            "firecracker blocker list is a set and must not contain duplicates",
        ));
    }
    for blocker in &blockers {
        if !matches!(
            *blocker,
            "backend-not-implemented-fail-closed-stub"
                | "dedicated-host-and-governance-authorization-absent"
                | "firecracker-binary-absent"
                | "dev-kvm-unusable"
        ) {
            return Err(backend_state_error(
                "capability-firecracker-blocker-unknown",
                "firecracker blocker is outside the closed v1 blocker enum",
            ));
        }
    }
    let binary = backend
        .get("binary")
        .and_then(Json::as_object)
        .ok_or_else(|| {
            backend_state_error(
                "capability-firecracker-binary-observation-missing",
                "firecracker binary observation object is missing",
            )
        })?;
    let binary_present = binary
        .get("present")
        .and_then(Json::as_bool)
        .ok_or_else(|| {
            backend_state_error(
                "capability-firecracker-binary-observation-missing",
                "firecracker binary observation is missing or not boolean",
            )
        })?;
    let binary_evidence_coherent = if binary_present {
        binary
            .get("path")
            .and_then(Json::as_str)
            .is_some_and(|path| !path.is_empty())
            && binary
                .get("sha256")
                .and_then(Json::as_str)
                .is_some_and(is_sha256_hex)
    } else {
        matches!(binary.get("path"), Some(Json::Null))
            && matches!(binary.get("sha256"), Some(Json::Null))
    };
    if !binary_evidence_coherent {
        return Err(backend_state_error(
            "capability-firecracker-binary-evidence-incoherent",
            "firecracker binary presence must exactly agree with path and digest evidence",
        ));
    }
    let kvm = backend
        .get("kvm")
        .and_then(Json::as_object)
        .ok_or_else(|| {
            backend_state_error(
                "capability-firecracker-kvm-observation-missing",
                "firecracker KVM observation object is missing",
            )
        })?;
    let kvm_exists = kvm.get("exists").and_then(Json::as_bool).ok_or_else(|| {
        backend_state_error(
            "capability-firecracker-kvm-observation-missing",
            "firecracker KVM existence observation is missing or not boolean",
        )
    })?;
    let kvm_usable = kvm
        .get("readWriteAccessObserved")
        .and_then(Json::as_bool)
        .ok_or_else(|| {
            backend_state_error(
                "capability-firecracker-kvm-observation-missing",
                "firecracker KVM observation is missing or not boolean",
            )
        })?;
    let kvm_evidence_coherent = kvm.get("path").and_then(Json::as_str) == Some("/dev/kvm")
        && if kvm_exists {
            matches!(kvm.get("mode"), Some(Json::Int(mode)) if *mode >= 0)
        } else {
            matches!(kvm.get("mode"), Some(Json::Null)) && !kvm_usable
        };
    if !kvm_evidence_coherent {
        return Err(backend_state_error(
            "capability-firecracker-kvm-evidence-incoherent",
            "firecracker KVM existence must exactly agree with mode and read/write evidence",
        ));
    }
    let available = backend_bool(backend, "available")?;
    if available != (binary_present && kvm_usable) {
        return Err(backend_state_error(
            "capability-firecracker-availability-incoherent",
            "firecracker availability must exactly conjoin binary presence and KVM read/write observation",
        ));
    }
    if blockers.contains(&"firecracker-binary-absent") == binary_present
        || blockers.contains(&"dev-kvm-unusable") == kvm_usable
    {
        return Err(backend_state_error(
            "capability-firecracker-blockers-incoherent",
            "firecracker binary/KVM blockers contradict their machine-readable observations",
        ));
    }
    Ok(())
}

fn precheck_closed_backend_ontology(capability_report: &Json) -> KernelResult<()> {
    // Apply the semantic ontology before schema validation for instances that
    // are structurally readable. This keeps coherent-looking backend rewrites
    // typed as backend-state contradictions; malformed/missing structure still
    // falls through to the exact schema validator.
    let Some(backends) = capability_report.get("backends").and_then(Json::as_array) else {
        return Ok(());
    };
    let fixture = backends
        .iter()
        .filter(|backend| backend.get("backend").and_then(Json::as_str) == Some("fixture"))
        .collect::<Vec<_>>();
    let firecracker = backends
        .iter()
        .filter(|backend| backend.get("backend").and_then(Json::as_str) == Some("firecracker"))
        .collect::<Vec<_>>();
    if fixture.len() == 1 {
        validate_fixture_backend_v1(fixture[0])?;
    }
    if firecracker.len() == 1 {
        validate_firecracker_backend_v1(firecracker[0])?;
    }
    Ok(())
}

fn sealed_backend_context(capability_report: &Json) -> KernelResult<(bool, String, String)> {
    precheck_closed_backend_ontology(capability_report)?;
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/capability-report.schema.json"),
        capability_report,
    )
    .map_err(|error| {
        KernelError::new(
            InvalidationReason::SealMismatch,
            format!("capability-report-schema-{}", error.detail_class),
            "sealed capability report failed its closed schema contract",
        )
    })?;
    let backends = capability_report
        .get("backends")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            backend_state_error(
                "capability-backends-missing",
                "capability report has no backend list",
            )
        })?;
    if backends.len() != 2 {
        return Err(backend_state_error(
            "capability-backend-ontology-not-v1-closed-pair",
            "v1 capability state must contain exactly the fixture and firecracker backend entries",
        ));
    }
    let mut fixture_entries = Vec::new();
    let mut firecracker_entries = Vec::new();
    for backend in backends {
        match backend.get("backend").and_then(Json::as_str) {
            Some("fixture") => fixture_entries.push(backend),
            Some("firecracker") => firecracker_entries.push(backend),
            _ => {
                return Err(backend_state_error(
                    "capability-backend-unknown-in-v1",
                    "unknown backend names are outside the closed v1 ontology",
                ))
            }
        }
    }
    if fixture_entries.len() != 1 || firecracker_entries.len() != 1 {
        return Err(backend_state_error(
            "capability-backend-ontology-not-v1-closed-pair",
            "v1 capability state must contain exactly one fixture and one firecracker entry",
        ));
    }
    validate_fixture_backend_v1(fixture_entries[0])?;
    validate_firecracker_backend_v1(firecracker_entries[0])?;
    Ok((
        false,
        "none-synthetic-fixture".to_owned(),
        "machinery-only-never-measurement".to_owned(),
    ))
}

fn verify_output_root_anchor(
    root: &Path,
    seal_object: &std::collections::BTreeMap<String, Json>,
) -> KernelResult<()> {
    let sealed_root = seal_object
        .get("outputRoot")
        .and_then(Json::as_object)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-output-root-anchor-missing",
                "seal lacks its schema-visible output root anchor",
            )
        })?;
    let expected_type = sealed_root
        .get("entryType")
        .and_then(Json::as_str)
        .unwrap_or("");
    let expected_mode = sealed_root.get("mode").and_then(Json::as_i64).unwrap_or(-1);
    let meta = fs::symlink_metadata(root).map_err(|error| {
        KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "sealed-output-root-unavailable",
            format!("sealed output root cannot be inspected without following symlinks: {error}"),
        )
    })?;
    if expected_type != "directory" || meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "sealed-output-root-type-mismatch",
            "output root anchor type does not match the sealed real directory",
        ));
    }
    #[cfg(unix)]
    let actual_mode = u64::from(meta.mode() & 0o7777);
    #[cfg(not(unix))]
    let actual_mode = 0;
    if expected_mode < 0 || actual_mode != expected_mode as u64 {
        return Err(KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "sealed-output-root-mode-mismatch",
            "output root mode does not match the sealed root anchor",
        ));
    }
    Ok(())
}

/// The exact fixed v1 output artifact namespace in byte-sorted order for a
/// `fixture-pass` terminal state. The v1 output custody contract creates every
/// controlled file at epoch start, so this set is exact rather than a minimum:
/// nothing may be missing and nothing may be added. `fixture-attack-rejected`
/// adds exactly `invalidation/invalidation.json` (sorted after the
/// `invalidation` directory entry).
pub const REQUIRED_OUTPUT_ARTIFACTS_PASS: &[&str] = &[
    "control",
    "control/artifact-inventory.json",
    "control/capability-report.json",
    "control/fixture-epoch-report.json",
    "control/schema-bundle.json",
    "control/world-specs.jsonl",
    "invalidation",
    "lifecycle",
    "lifecycle/world-events.jsonl",
    "mediation",
    "mediation/model-calls.jsonl",
    "rows",
    "rows/capabilities.jsonl",
    "rows/row-operational.jsonl",
    "seal",
    "transcript",
    "transcript/frames.rawlen",
    "transcript/host-witness.jsonl",
];

pub const ATTACK_INVALIDATION_ARTIFACT: &str = "invalidation/invalidation.json";

pub fn required_output_artifacts(seal_type: &str) -> Vec<&'static str> {
    let mut paths: Vec<&'static str> = REQUIRED_OUTPUT_ARTIFACTS_PASS.to_vec();
    if seal_type == "fixture-attack-rejected" {
        paths.push(ATTACK_INVALIDATION_ARTIFACT);
        paths.sort_by(|left, right| left.as_bytes().cmp(right.as_bytes()));
    }
    paths
}

fn contract_error(detail_class: impl Into<String>, message: impl Into<String>) -> KernelError {
    KernelError::new(InvalidationReason::SealMismatch, detail_class, message)
}

/// Validate the sealed schema bundle against the authoritative embedded v1
/// schema bytes compiled into the verifier. The bundle is never trusted as an
/// opaque self-assertion: shape, exact fixed 16-entry namespace, byte-sorted
/// ordering, per-entry byte counts and hashes, entry bytes, and the recomputed
/// bundle digest must all match the authoritative contract exactly. Returns
/// the recomputed authoritative digest, which is the only value genesis
/// anchoring may use.
pub fn verify_schema_bundle_authoritative(schema_bundle: &Json) -> KernelResult<String> {
    let object = crate::json::require_object(schema_bundle, "schema-bundle")?;
    if object.get("schemaVersion").and_then(Json::as_i64) != Some(1)
        || object.get("kind").and_then(Json::as_str) != Some("perfectman-schema-bundle-v1")
    {
        return Err(contract_error(
            "schema-bundle-header-mismatch",
            "schema bundle schemaVersion/kind is outside the closed v1 contract",
        ));
    }
    let mut sorted_keys: Vec<&String> = object.keys().collect();
    sorted_keys.sort();
    if sorted_keys != ["entries", "kind", "schemaBundleDigest", "schemaVersion"] {
        return Err(contract_error(
            "schema-bundle-shape-mismatch",
            "schema bundle must contain exactly entries/kind/schemaBundleDigest/schemaVersion",
        ));
    }
    let entries = object
        .get("entries")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            contract_error(
                "schema-bundle-entries-missing",
                "schema bundle has no entry list",
            )
        })?;
    if entries.len() != crate::schema::REQUIRED_SCHEMA_FILES.len() {
        return Err(contract_error(
            "schema-bundle-entry-count-mismatch",
            "schema bundle does not contain exactly the fixed 16-entry v1 namespace",
        ));
    }
    for (index, expected_name) in crate::schema::REQUIRED_SCHEMA_FILES.iter().enumerate() {
        let entry = crate::json::require_object(&entries[index], "schema-bundle-entry")?;
        let path = entry.get("path").and_then(Json::as_str).unwrap_or("");
        if path != *expected_name {
            return Err(contract_error(
                "schema-bundle-entry-order-or-name-mismatch",
                format!(
                    "schema bundle entry {index} is not {expected_name} in exact byte-sorted order"
                ),
            ));
        }
        let authoritative = crate::schema::embedded_schema_bytes(expected_name)
            .expect("fixed namespace entry")
            .as_bytes();
        let entry_bytes = entry.get("bytes").and_then(Json::as_i64).unwrap_or(-1);
        let entry_sha = entry.get("sha256").and_then(Json::as_str).unwrap_or("");
        if entry_bytes != authoritative.len() as i64
            || entry_sha != sha256_hex(authoritative)
            || !is_sha256_hex(entry_sha)
        {
            return Err(contract_error(
                "schema-bundle-entry-not-authoritative",
                format!("schema bundle entry {expected_name} byte count or hash does not match the authoritative embedded schema"),
            ));
        }
        let mut sorted_entry_keys: Vec<&String> = entry.keys().collect();
        sorted_entry_keys.sort();
        if sorted_entry_keys != ["bytes", "path", "sha256"] {
            return Err(contract_error(
                "schema-bundle-entry-shape-mismatch",
                "schema bundle entries must contain exactly bytes/path/sha256",
            ));
        }
    }
    let recomputed = sha256_hex(canonical_json(&Json::Array(entries.to_vec())).as_bytes());
    let advertised = object
        .get("schemaBundleDigest")
        .and_then(Json::as_str)
        .unwrap_or("");
    if advertised != recomputed || !is_sha256_hex(advertised) {
        return Err(contract_error(
            "schema-bundle-digest-mismatch",
            "schemaBundleDigest does not recompute from the authoritative entry list",
        ));
    }
    Ok(recomputed)
}

fn enforce_required_namespace(
    seal_type: &str,
    actual_artifacts: &[crate::custody::OutputArtifact],
) -> KernelResult<()> {
    let required = required_output_artifacts(seal_type);
    let actual: Vec<&str> = actual_artifacts
        .iter()
        .map(|artifact| artifact.path.as_str())
        .collect();
    if actual != required {
        return Err(KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "output-artifact-namespace-mismatch",
            "output artifacts do not exactly equal the fixed required v1 namespace for the seal type",
        ));
    }
    Ok(())
}

fn read_artifact_json(root: &Path, relative: &str) -> KernelResult<Json> {
    let bytes = crate::custody::read_controlled_output_bytes(&root.join(relative))?;
    parse_strict_json(&bytes).map_err(|mut error| {
        error.detail_class = format!("artifact-not-json:{relative}");
        error
    })
}

fn read_artifact_jsonl(root: &Path, relative: &str) -> KernelResult<Vec<Json>> {
    let bytes = crate::custody::read_controlled_output_bytes(&root.join(relative))?;
    parse_strict_jsonl(&bytes).map_err(|mut error| {
        error.detail_class = format!("artifact-not-jsonl:{relative}");
        error
    })
}

fn validate_artifact_schema(
    schema_name: &str,
    instance: &Json,
    artifact: &str,
) -> KernelResult<()> {
    crate::schema::validate_embedded_schema(
        crate::schema::embedded_schema_bytes(schema_name).expect("fixed schema namespace"),
        instance,
    )
    .map_err(|error| {
        KernelError::new(
            InvalidationReason::SchemaViolation,
            format!("artifact-schema-{}:{artifact}", error.detail_class),
            format!("sealed artifact {artifact} failed its authoritative embedded schema"),
        )
    })
}

fn json_string_field<'a>(value: &'a Json, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Json::as_str)
}

fn capability_bool_at(report: &Json, path: &[&str]) -> KernelResult<bool> {
    let mut current = report;
    for key in path {
        current = current.get(key).ok_or_else(|| {
            contract_error(
                "cross-file-capability-report-incoherent",
                "capability report lacks a field required by the closed v1 fixture artifact semantics",
            )
        })?;
    }
    current.as_bool().ok_or_else(|| {
        contract_error(
            "cross-file-capability-report-incoherent",
            "capability report dependency field is not boolean",
        )
    })
}

/// Enforce only objective internal compatibility in the closed v1 fixture
/// artifact set. This is not a verification-time reprobe and not physical host
/// truth: the artifact set itself says that fixture-synthetic CPU accounting,
/// diagnostic-only guest self reports, and the named filesystem custody
/// primitives are the mechanisms on which this v1 output relies. A final
/// artifact set may not simultaneously rely on those mechanisms and deny them.
fn validate_v1_fixture_capability_dependencies(report: &Json) -> KernelResult<()> {
    for (path, expected) in [
        (&["cpuMeters", "fixtureSynthetic", "available"][..], true),
        (&["cpuMeters", "fixtureSynthetic", "usable"][..], true),
        (&["cpuMeters", "guestSelfReport", "available"][..], false),
        (&["cpuMeters", "guestSelfReport", "usable"][..], false),
        (
            &["cpuMeters", "guestSelfReport", "diagnosticOnly"][..],
            true,
        ),
        (&["filesystem", "exclusiveCreate"][..], true),
        (&["filesystem", "noFollowOpen"][..], true),
        (&["filesystem", "appendMode"][..], true),
        (&["filesystem", "hardLinkCountObservation"][..], true),
        (&["filesystem", "fsync"][..], true),
        (&["filesystem", "controlledDirectoryValidation"][..], true),
    ] {
        if capability_bool_at(report, path)? != expected {
            return Err(contract_error(
                "cross-file-capability-report-incoherent",
                "capability report contradicts a CPU, diagnostic, or custody mechanism required by the closed v1 fixture artifact set",
            ));
        }
    }
    let guest_blockers = report
        .get("cpuMeters")
        .and_then(|meters| meters.get("guestSelfReport"))
        .and_then(|guest| guest.get("blockers"))
        .and_then(Json::as_array)
        .ok_or_else(|| {
            contract_error(
                "cross-file-capability-report-incoherent",
                "guest self-report blocker list is missing",
            )
        })?;
    if !guest_blockers
        .iter()
        .any(|blocker| blocker.as_str() == Some("no-guest-backend"))
    {
        return Err(contract_error(
            "cross-file-capability-report-incoherent",
            "v1 fixture artifacts cannot present guest self-reporting as available without the no-guest-backend blocker",
        ));
    }
    Ok(())
}

/// Parse and schema-validate every sealed contract artifact and enforce the
/// objective local cross-file coherence rules of the v1 contract. This is
/// local contract coherence only: it proves nothing about physical host truth.
fn validate_contract_artifact_contents(
    root: &Path,
    seal_object: &std::collections::BTreeMap<String, Json>,
    seal_type: &str,
    inventory: &crate::inventory::ArtifactInventory,
    capability_report: &Json,
) -> KernelResult<()> {
    let seal_epoch = json_string_field(&Json::Object(seal_object.clone()), "epochId")
        .unwrap_or("")
        .to_owned();

    fn required_inventory_role<'a>(
        inventory: &'a crate::inventory::ArtifactInventory,
        role: &str,
    ) -> KernelResult<&'a crate::inventory::InventoryEntry> {
        let matches = inventory
            .entries
            .iter()
            .filter(|entry| entry.role == role)
            .collect::<Vec<_>>();
        if matches.len() != 1 || !matches[0].required {
            return Err(contract_error(
                "cross-file-inventory-role-mismatch",
                format!("sealed fixture inventory must contain exactly one required {role} entry"),
            ));
        }
        Ok(matches[0])
    }
    let workload_image = required_inventory_role(inventory, "workload-image")?;
    let inference_image = required_inventory_role(inventory, "inference-image")?;
    let fixture_input = required_inventory_role(inventory, "fixture-input")?;

    validate_v1_fixture_capability_dependencies(capability_report)?;
    // The final-output v1 fixture contract is deliberately narrower than the
    // generic inventory vocabulary: with `externalPinAuthority:absent` and the
    // synthetic fixture state, entries may not self-strengthen into immutable
    // git objects, pinned downloads, build outputs, or other external-looking
    // custody/provenance classes. Future nonsynthetic artifact sets need a
    // versioned contract rather than weakening this v1 fixture rule.
    let inventory_entry_documents = inventory
        .document
        .get("entries")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            contract_error(
                "cross-file-inventory-class-incoherent",
                "inventory entry documents are unavailable for v1 fixture semantic validation",
            )
        })?;
    for (entry, entry_document) in inventory.entries.iter().zip(inventory_entry_documents) {
        if entry.custody_class != "fixture-generated"
            || entry.provenance_class != "synthetic-fixture"
            || entry_document.get("build") != Some(&Json::Null)
        {
            return Err(contract_error(
                "cross-file-inventory-class-incoherent",
                "v1 fixture inventory entries must remain fixture-generated/synthetic-fixture with null build evidence while external pin authority is absent",
            ));
        }
    }

    // control/fixture-epoch-report.json
    let report = read_artifact_json(root, "control/fixture-epoch-report.json")?;
    validate_artifact_schema(
        "fixture-epoch-report.schema.json",
        &report,
        "control/fixture-epoch-report.json",
    )?;
    if json_string_field(&report, "epochId") != Some(&seal_epoch) {
        return Err(contract_error(
            "cross-file-epoch-identity-mismatch",
            "fixture epoch report epochId does not match the seal epoch",
        ));
    }
    let outcome = json_string_field(&report, "outcome").unwrap_or("");
    let observed_invalidation = report.get("observedInvalidation");
    let expected = json_string_field(&report, "expected").unwrap_or("");
    let recomputed_expectation_met = match (expected, observed_invalidation) {
        ("pass", Some(Json::Null)) => outcome == "valid-complete-fixture-only",
        (_, Some(Json::String(observed))) if expected == format!("attack:{observed}") => {
            outcome == "invalid-terminal"
        }
        _ => false,
    };
    if report.get("expectationMet").and_then(Json::as_bool) != Some(recomputed_expectation_met) {
        return Err(contract_error(
            "cross-file-expectation-incoherent",
            "fixture epoch report expectationMet does not recompute from expected/outcome/observedInvalidation",
        ));
    }
    let terminal_state_coherent = match seal_type {
        "fixture-pass" => {
            outcome == "valid-complete-fixture-only"
                && matches!(observed_invalidation, Some(Json::Null))
        }
        "fixture-attack-rejected" => {
            outcome == "invalid-terminal" && matches!(observed_invalidation, Some(Json::String(_)))
        }
        _ => true,
    };
    if !terminal_state_coherent {
        return Err(contract_error(
            "cross-file-terminal-state-incoherent",
            "seal type contradicts the fixture epoch report outcome state",
        ));
    }

    // invalidation/invalidation.json conditional coherence
    let seal_invalidation = seal_object
        .get("invalidation")
        .cloned()
        .unwrap_or(Json::Null);
    let invalidation_path = root.join(ATTACK_INVALIDATION_ARTIFACT);
    let mut invalidation_document: Option<Json> = None;
    if seal_type == "fixture-attack-rejected" {
        let invalidation = read_artifact_json(root, ATTACK_INVALIDATION_ARTIFACT)?;
        validate_artifact_schema(
            "invalidation.schema.json",
            &invalidation,
            ATTACK_INVALIDATION_ARTIFACT,
        )?;
        if canonical_json(&invalidation) != canonical_json(&seal_invalidation) {
            return Err(contract_error(
                "cross-file-invalidation-mismatch",
                "sealed invalidation object does not equal the invalidation artifact content",
            ));
        }
        if let Some(Json::String(reason)) = observed_invalidation {
            if json_string_field(&invalidation, "reason") != Some(reason.as_str()) {
                return Err(contract_error(
                    "cross-file-invalidation-reason-mismatch",
                    "invalidation reason does not match the epoch report observed invalidation",
                ));
            }
        }
        invalidation_document = Some(invalidation);
    } else if invalidation_path.exists() {
        return Err(contract_error(
            "cross-file-invalidation-unexpected",
            "fixture-pass output must not contain a terminal invalidation artifact",
        ));
    }

    // control/world-specs.jsonl. The closed v1 fixture architecture has one
    // workload world and one inference world per opened row. Their image and
    // input digest facts must match the sealed controlled input inventory.
    let world_specs = read_artifact_jsonl(root, "control/world-specs.jsonl")?;
    let mut world_roles: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let mut workload_spec_count = 0usize;
    let mut inference_spec_count = 0usize;
    for spec in &world_specs {
        validate_artifact_schema("world-spec.schema.json", spec, "control/world-specs.jsonl")?;
        if json_string_field(spec, "epochId") != Some(&seal_epoch) {
            return Err(contract_error(
                "cross-file-epoch-identity-mismatch",
                "world spec epochId does not match the seal epoch",
            ));
        }
        let world_id = json_string_field(spec, "worldId").unwrap_or("").to_owned();
        let role = json_string_field(spec, "role").unwrap_or("").to_owned();
        if world_roles.insert(world_id.clone(), role.clone()).is_some() {
            return Err(contract_error(
                "cross-file-world-identity-duplicate",
                "duplicate world identity across world specs",
            ));
        }
        let image = spec.get("image").and_then(Json::as_object);
        let image_path = image
            .and_then(|image| image.get("path"))
            .and_then(Json::as_str)
            .unwrap_or("");
        let image_sha = image
            .and_then(|image| image.get("sha256"))
            .and_then(Json::as_str)
            .unwrap_or("");
        let bundle_digests = spec
            .get("inputBundleDigests")
            .and_then(Json::as_array)
            .unwrap_or(&[]);
        match role.as_str() {
            "workload" => {
                workload_spec_count += 1;
                if image_path != workload_image.path
                    || image_sha != workload_image.sha256
                    || bundle_digests.len() != 1
                    || bundle_digests[0].as_str() != Some(fixture_input.sha256.as_str())
                {
                    return Err(contract_error(
                        "cross-file-world-inventory-mismatch",
                        "workload world spec does not match the sealed workload image and fixture input inventory",
                    ));
                }
            }
            "inference" => {
                inference_spec_count += 1;
                if image_path != inference_image.path
                    || image_sha != inference_image.sha256
                    || !bundle_digests.is_empty()
                {
                    return Err(contract_error(
                        "cross-file-world-inventory-mismatch",
                        "inference world spec does not match the sealed inference image inventory",
                    ));
                }
            }
            _ => {
                return Err(contract_error(
                    "cross-file-world-role-outside-v1-fixture",
                    "v1 fixture output admits only workload and inference world specifications",
                ))
            }
        }
    }

    // rows/capabilities.jsonl
    let capabilities = read_artifact_jsonl(root, "rows/capabilities.jsonl")?;
    if workload_spec_count != capabilities.len()
        || inference_spec_count != capabilities.len()
        || world_specs.len() != capabilities.len() * 2
    {
        return Err(contract_error(
            "cross-file-world-capability-count-mismatch",
            "world specifications do not form exactly one workload/inference pair per row capability",
        ));
    }
    let mut capability_rows: std::collections::HashMap<String, RowArtifactContext> =
        std::collections::HashMap::new();
    let mut capability_ids = std::collections::HashSet::new();
    let mut used_world_ids = std::collections::HashSet::new();
    let mut world_row_owners: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    for capability in &capabilities {
        validate_artifact_schema(
            "row-capability.schema.json",
            capability,
            "rows/capabilities.jsonl",
        )?;
        if json_string_field(capability, "epochId") != Some(&seal_epoch) {
            return Err(contract_error(
                "cross-file-epoch-identity-mismatch",
                "row capability epochId does not match the seal epoch",
            ));
        }
        let row_id = json_string_field(capability, "rowId")
            .unwrap_or("")
            .to_owned();
        let context = RowArtifactContext {
            capability_id: json_string_field(capability, "capabilityId")
                .unwrap_or("")
                .to_owned(),
            workload_world_id: json_string_field(capability, "workloadWorldId")
                .unwrap_or("")
                .to_owned(),
            inference_world_id: json_string_field(capability, "inferenceWorldId")
                .unwrap_or("")
                .to_owned(),
            max_model_calls: capability
                .get("maxModelCalls")
                .and_then(Json::as_i64)
                .unwrap_or(0),
            attempt_index: capability
                .get("attemptIndex")
                .and_then(Json::as_i64)
                .unwrap_or(-1),
        };
        if !capability_ids.insert(context.capability_id.clone()) {
            return Err(contract_error(
                "cross-file-row-capability-duplicate",
                "duplicate capability identity across row capabilities",
            ));
        }
        if world_roles
            .get(&context.workload_world_id)
            .map(String::as_str)
            != Some("workload")
            || world_roles
                .get(&context.inference_world_id)
                .map(String::as_str)
                != Some("inference")
            || context.workload_world_id == context.inference_world_id
        {
            return Err(contract_error(
                "cross-file-world-identity-unknown",
                "row capability does not reference its matching workload/inference world pair",
            ));
        }
        // Row/world custody in v1 is an exact bijection, not merely a count
        // invariant: each row owns one workload/inference pair and no other
        // row may reuse either half of that pair. Because the counts above
        // require two declared worlds per capability, pairwise disjoint
        // ownership also implies every declared world is referenced exactly
        // once; the explicit post-loop comparison below keeps that invariant
        // direct rather than implicit.
        if !used_world_ids.insert(context.workload_world_id.clone())
            || !used_world_ids.insert(context.inference_world_id.clone())
        {
            return Err(contract_error(
                "cross-file-world-custody-pair-reuse",
                "workload/inference world pairs must be pairwise disjoint across row capabilities",
            ));
        }
        world_row_owners.insert(context.workload_world_id.clone(), row_id.clone());
        world_row_owners.insert(context.inference_world_id.clone(), row_id.clone());
        if capability_rows.insert(row_id.clone(), context).is_some() {
            return Err(contract_error(
                "cross-file-row-identity-duplicate",
                "duplicate row identity across capabilities",
            ));
        }
    }
    if used_world_ids.len() != world_roles.len()
        || world_roles
            .keys()
            .any(|world_id| !used_world_ids.contains(world_id))
    {
        return Err(contract_error(
            "cross-file-world-custody-unreferenced",
            "every declared v1 world specification must be referenced by exactly one row capability pair",
        ));
    }

    // rows/row-operational.jsonl
    let operational = read_artifact_jsonl(root, "rows/row-operational.jsonl")?;
    if seal_type == "fixture-pass" && operational.len() != capabilities.len() {
        return Err(contract_error(
            "cross-file-row-count-mismatch",
            "fixture-pass must contain exactly one operational row result per row capability",
        ));
    }
    if capabilities.is_empty() && seal_type == "fixture-pass" {
        return Err(contract_error(
            "cross-file-row-count-mismatch",
            "fixture-pass cannot have an empty row namespace",
        ));
    }
    let mut operational_rows = std::collections::HashSet::new();
    let mut operational_accepted_calls: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    let mut operational_cpu_accounts: std::collections::HashMap<String, CpuAccountValues> =
        std::collections::HashMap::new();
    for row in &operational {
        validate_artifact_schema(
            "row-operational-result.schema.json",
            row,
            "rows/row-operational.jsonl",
        )?;
        let row_id = json_string_field(row, "rowId").unwrap_or("");
        let capability_id = json_string_field(row, "capabilityId").unwrap_or("");
        let expected_context = match capability_rows.get(row_id) {
            Some(expected) if expected.capability_id == capability_id => expected,
            _ => {
                return Err(contract_error(
                    "cross-file-row-capability-mismatch",
                    "operational row references an unknown or mismatched capability",
                ))
            }
        };
        let row_key_value = row.get("rowKey").ok_or_else(|| {
            contract_error(
                "cross-file-row-key-preimage-mismatch",
                "operational row lacks its embedded row-key preimage",
            )
        })?;
        let row_key = crate::row::RowKey::from_json(row_key_value).map_err(|_| {
            contract_error(
                "cross-file-row-key-preimage-mismatch",
                "operational row key is not the exact closed six-field v1 row-key preimage",
            )
        })?;
        if row_key.row_id() != row_id {
            return Err(contract_error(
                "cross-file-row-key-preimage-mismatch",
                "rowId does not recompute from the exact six-field row-key preimage",
            ));
        }
        if row.get("attemptIndex").and_then(Json::as_i64) != Some(expected_context.attempt_index) {
            return Err(contract_error(
                "cross-file-row-attempt-index-mismatch",
                "operational row attemptIndex does not equal the duplicated row capability attemptIndex",
            ));
        }
        // v1 journalStateDigest is deliberately exact and boring: SHA-256 over
        // the raw UTF-8/ASCII bytes of the row-id string itself, with no JSON
        // string quotes, canonical object wrapper, domain separator, or row-key
        // preimage. This zero-resistant rule is part of the versioned contract.
        if json_string_field(row, "journalStateDigest")
            != Some(sha256_hex(row_id.as_bytes()).as_str())
        {
            return Err(contract_error(
                "cross-file-journal-state-digest-mismatch",
                "journalStateDigest does not recompute as SHA-256 over the exact rowId string bytes",
            ));
        }
        let cpu_accounts = extract_operational_cpu_accounts(row)?;
        if !operational_rows.insert(row_id.to_owned()) {
            return Err(contract_error(
                "cross-file-row-identity-duplicate",
                "duplicate operational row identity",
            ));
        }
        operational_cpu_accounts.insert(row_id.to_owned(), cpu_accounts);
        operational_accepted_calls.insert(
            row_id.to_owned(),
            row.get("hostAcceptedModelCalls")
                .and_then(Json::as_i64)
                .unwrap_or(-1),
        );
    }

    // mediation/model-calls.jsonl: per-row ordinals are contiguous, bounded by
    // the capability, and reconcile exactly with every emitted operational row.
    let model_calls = read_artifact_jsonl(root, "mediation/model-calls.jsonl")?;
    let mut next_model_ordinal: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    let mut model_call_counts: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    for call in &model_calls {
        validate_artifact_schema(
            "model-call-response.schema.json",
            call,
            "mediation/model-calls.jsonl",
        )?;
        if json_string_field(call, "epochId") != Some(&seal_epoch) {
            return Err(contract_error(
                "cross-file-epoch-identity-mismatch",
                "model call epochId does not match the seal epoch",
            ));
        }
        let row_id = json_string_field(call, "rowId").unwrap_or("");
        let capability_id = json_string_field(call, "capabilityId").unwrap_or("");
        let Some(context) = capability_rows.get(row_id) else {
            return Err(contract_error(
                "cross-file-row-capability-mismatch",
                "model call references an unknown row capability",
            ));
        };
        if context.capability_id != capability_id {
            return Err(contract_error(
                "cross-file-row-capability-mismatch",
                "model call references a mismatched row capability",
            ));
        }
        let expected_ordinal = next_model_ordinal.get(row_id).copied().unwrap_or(1);
        let ordinal = call
            .get("modelCallOrdinal")
            .and_then(Json::as_i64)
            .unwrap_or(-1);
        if ordinal != expected_ordinal || ordinal > context.max_model_calls {
            return Err(contract_error(
                "cross-file-model-call-ordinal-mismatch",
                "model response ordinals are not contiguous from one within the capability bound",
            ));
        }
        next_model_ordinal.insert(row_id.to_owned(), ordinal + 1);
        *model_call_counts.entry(row_id.to_owned()).or_insert(0) += 1;
    }
    for (row_id, accepted) in &operational_accepted_calls {
        if model_call_counts.get(row_id).copied().unwrap_or(0) != *accepted {
            return Err(contract_error(
                "cross-file-model-call-count-mismatch",
                "operational hostAcceptedModelCalls does not equal the mediated response count",
            ));
        }
    }

    // lifecycle/world-events.jsonl: replay the closed lifecycle machine for
    // every declared world. This is local transcript coherence, not host truth.
    let events = read_artifact_jsonl(root, "lifecycle/world-events.jsonl")?;
    #[derive(Default)]
    struct LifecycleRowFacts {
        row_open: bool,
        row_closing: bool,
        row_closed: bool,
        failed_terminal: bool,
    }
    let mut lifecycle_states: std::collections::HashMap<String, String> = world_roles
        .keys()
        .map(|world_id| (world_id.clone(), "declared".to_owned()))
        .collect();
    let mut lifecycle_facts: std::collections::HashMap<String, LifecycleRowFacts> = world_roles
        .keys()
        .map(|world_id| (world_id.clone(), LifecycleRowFacts::default()))
        .collect();
    for (expected_seq, event) in (1i64..).zip(events.iter()) {
        validate_artifact_schema(
            "world-event.schema.json",
            event,
            "lifecycle/world-events.jsonl",
        )?;
        if json_string_field(event, "epochId") != Some(&seal_epoch) {
            return Err(contract_error(
                "cross-file-epoch-identity-mismatch",
                "world event epochId does not match the seal epoch",
            ));
        }
        if event.get("eventSeq").and_then(Json::as_i64) != Some(expected_seq) {
            return Err(contract_error(
                "cross-file-event-sequence-gap",
                "world event sequence is not contiguous from 1",
            ));
        }
        let world_id = json_string_field(event, "worldId").unwrap_or("");
        let Some(expected_role) = world_roles.get(world_id) else {
            return Err(contract_error(
                "cross-file-world-identity-unknown",
                "world event references a world identity absent from world specs",
            ));
        };
        if json_string_field(event, "role") != Some(expected_role.as_str())
            || json_string_field(event, "backend") != Some("fixture")
        {
            return Err(contract_error(
                "cross-file-world-context-mismatch",
                "world event role/backend contradicts the world specification",
            ));
        }
        let from_state = json_string_field(event, "fromState").unwrap_or("");
        let to_state = json_string_field(event, "toState").unwrap_or("");
        let current = lifecycle_states
            .get(world_id)
            .map(String::as_str)
            .unwrap_or("missing");
        if current != from_state || !lifecycle_transition_legal(from_state, to_state) {
            return Err(contract_error(
                "cross-file-lifecycle-transition-illegal",
                "world event contradicts the closed lifecycle transition machine",
            ));
        }
        lifecycle_states.insert(world_id.to_owned(), to_state.to_owned());
        let facts = lifecycle_facts
            .get_mut(world_id)
            .expect("declared world lifecycle facts");
        match to_state {
            "row-open" => facts.row_open = true,
            "row-closing" => facts.row_closing = true,
            "row-closed" => facts.row_closed = true,
            "failed-terminal" => facts.failed_terminal = true,
            _ => {}
        }
    }
    for (world_id, state) in &lifecycle_states {
        if state != "sealed" {
            return Err(contract_error(
                "cross-file-lifecycle-not-terminal-sealed",
                format!(
                    "world {world_id} does not reach the sealed custody state before final sealing"
                ),
            ));
        }
    }

    let witness_binding = verify_raw_witness_binding(
        root,
        &seal_epoch,
        &capability_rows,
        &model_calls,
        &operational_accepted_calls,
        seal_type,
        invalidation_document.as_ref(),
    )?;
    let row_witness_states = witness_binding.row_coherence;
    verify_operational_cpu_coherence(
        &operational,
        &operational_cpu_accounts,
        &witness_binding.row_close_cpu_order,
    )?;

    // Cross-file terminal ontology closure. The lifecycle machine remains
    // legal in isolation, including legitimate failed-terminal quarantine and
    // sealed attack branches. These additional checks only reject objective
    // contradictions among v1 artifacts: a pass cannot contain failed-terminal
    // lifecycle evidence, valid row phase evidence cannot exist without the
    // corresponding lifecycle branch, and lifecycle row-close evidence cannot
    // be invented without the valid witness close that causes it in v1.
    if seal_type == "fixture-pass" && lifecycle_facts.values().any(|facts| facts.failed_terminal) {
        return Err(contract_error(
            "cross-file-terminal-state-incoherent",
            "fixture-pass cannot coexist with failed-terminal lifecycle evidence",
        ));
    }
    // Lifecycle row branches are row-custody evidence, not merely legal world
    // state machine edges. A world carrying any row-open/closing/closed branch
    // must be exactly one half of a serialized row capability pair. The exact
    // bijection above normally makes the absent-owner branch unreachable, but
    // keeping this as a direct ontology check closes the coherence class
    // rather than relying on count algebra alone.
    for (world_id, facts) in &lifecycle_facts {
        if (facts.row_open || facts.row_closing || facts.row_closed)
            && !world_row_owners.contains_key(world_id)
        {
            return Err(contract_error(
                "cross-file-world-custody-lifecycle-orphan",
                "lifecycle row branch exists in a world not referenced by any row capability pair",
            ));
        }
    }
    for (row_id, context) in &capability_rows {
        let witness = row_witness_states.get(row_id).copied().unwrap_or_default();
        let workload_facts = lifecycle_facts
            .get(&context.workload_world_id)
            .expect("capability workload lifecycle facts");
        let inference_facts = lifecycle_facts
            .get(&context.inference_world_id)
            .expect("capability inference lifecycle facts");
        if !(workload_facts.row_open && inference_facts.row_open) {
            return Err(contract_error(
                "cross-file-lifecycle-row-witness-incoherent",
                "serialized row capability exists without the corresponding row-open lifecycle branch in both worlds",
            ));
        }
        if witness.closed && !(workload_facts.row_closing && inference_facts.row_closing) {
            return Err(contract_error(
                "cross-file-lifecycle-row-witness-incoherent",
                "valid row-close witness evidence exists without the corresponding row-closing lifecycle branch",
            ));
        }
        if (workload_facts.row_closing
            || workload_facts.row_closed
            || inference_facts.row_closing
            || inference_facts.row_closed)
            && !witness.closed
        {
            return Err(contract_error(
                "cross-file-lifecycle-row-witness-incoherent",
                "lifecycle row-close evidence exists without the valid witness close required by the v1 row ontology",
            ));
        }
        if seal_type == "fixture-pass"
            && !(witness.open_ack
                && witness.closed
                && workload_facts.row_open
                && inference_facts.row_open
                && workload_facts.row_closing
                && inference_facts.row_closing
                && workload_facts.row_closed
                && inference_facts.row_closed)
        {
            return Err(contract_error(
                "cross-file-lifecycle-row-witness-incoherent",
                "fixture-pass row witness closure does not exactly cohere with row-open/row-closing/row-closed lifecycle evidence",
            ));
        }
    }
    Ok(())
}

struct RowArtifactContext {
    capability_id: String,
    workload_world_id: String,
    inference_world_id: String,
    max_model_calls: i64,
    attempt_index: i64,
}

#[derive(Debug, Clone, Copy, Default)]
struct RowWitnessCoherence {
    open_ack: bool,
    closed: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct CpuAccountValues {
    scientific: u64,
    workload: u64,
    host_protection: u64,
}

struct WitnessBindingVerification {
    row_coherence: std::collections::HashMap<String, RowWitnessCoherence>,
    row_close_cpu_order: Vec<(String, CpuAccountValues)>,
}

impl CpuAccountValues {
    fn checked_add(total: &mut u64, delta: u64, account: &str) -> KernelResult<()> {
        *total = total.checked_add(delta).ok_or_else(|| {
            contract_error(
                "cross-file-cpu-account-overflow",
                format!(
                    "replayed v1 fixture {account} CPU account overflows exact integer arithmetic"
                ),
            )
        })?;
        Ok(())
    }

    fn charge_scenario_event(&mut self) -> KernelResult<()> {
        Self::checked_add(
            &mut self.workload,
            crate::cpu::FIXTURE_SCENARIO_EVENT_WORKLOAD_COST_MICROS,
            "workload",
        )?;
        Self::checked_add(
            &mut self.host_protection,
            crate::cpu::FIXTURE_SCENARIO_EVENT_WORKLOAD_COST_MICROS
                + crate::cpu::FIXTURE_HOST_MEDIATION_OVERHEAD_MICROS,
            "host-protection",
        )
    }

    fn charge_model_call(&mut self, accepted_call_ordinal: i64) -> KernelResult<()> {
        let ordinal = u64::try_from(accepted_call_ordinal).map_err(|_| {
            contract_error(
                "cross-file-cpu-account-overflow",
                "negative accepted model-call ordinal cannot be priced in the v1 fixture cost model",
            )
        })?;
        let cost = crate::cpu::FIXTURE_MODEL_CALL_BASE_COST_MICROS
            .checked_add(ordinal)
            .ok_or_else(|| {
                contract_error(
                    "cross-file-cpu-account-overflow",
                    "accepted model-call ordinal overflows the v1 fixture cost model",
                )
            })?;
        Self::checked_add(&mut self.scientific, cost, "scientific-inference")?;
        Self::checked_add(
            &mut self.host_protection,
            cost + crate::cpu::FIXTURE_HOST_MEDIATION_OVERHEAD_MICROS,
            "host-protection",
        )
    }
}

/// Extract the three semantic CPU accounts by class rather than array position.
/// The schema already constrains the closed shape; this verifier-level exact
/// extraction keeps final semantic comparison independent of display ordering
/// while still rejecting duplicate/missing accounts if a future schema bug
/// admitted them.
fn extract_operational_cpu_accounts(row: &Json) -> KernelResult<CpuAccountValues> {
    let entries = row.get("cpu").and_then(Json::as_array).ok_or_else(|| {
        contract_error(
            "cross-file-cpu-account-shape-mismatch",
            "operational row lacks its exact three-entry CPU account array",
        )
    })?;
    if entries.len() != 3 {
        return Err(contract_error(
            "cross-file-cpu-account-shape-mismatch",
            "operational row CPU account array does not contain exactly three entries",
        ));
    }
    let mut scientific = None;
    let mut workload = None;
    let mut host_protection = None;
    for entry in entries {
        let class = entry
            .get("semanticClass")
            .and_then(Json::as_str)
            .unwrap_or("");
        let value = entry
            .get("valueMicros")
            .and_then(Json::as_i64)
            .unwrap_or(-1);
        if value < 0 {
            return Err(contract_error(
                "cross-file-cpu-account-shape-mismatch",
                "operational CPU value is missing or negative",
            ));
        }
        let slot = match class {
            "scientific-row-start-inference-budget" => &mut scientific,
            "operational-workload-cost" => &mut workload,
            "host-protection-cap" => &mut host_protection,
            _ => {
                return Err(contract_error(
                    "cross-file-cpu-account-shape-mismatch",
                    "operational CPU semantic class is outside the closed v1 account ontology",
                ))
            }
        };
        if slot.replace(value as u64).is_some() {
            return Err(contract_error(
                "cross-file-cpu-account-shape-mismatch",
                "operational row duplicates a semantic CPU account",
            ));
        }
    }
    match (scientific, workload, host_protection) {
        (Some(scientific), Some(workload), Some(host_protection)) => Ok(CpuAccountValues {
            scientific,
            workload,
            host_protection,
        }),
        _ => Err(contract_error(
            "cross-file-cpu-account-shape-mismatch",
            "operational row does not carry exactly one of each v1 semantic CPU account",
        )),
    }
}

/// Final artifact CPU coherence is deliberately stronger than schema shape:
/// operational rows must appear in exact witness row-close order and each CPU
/// value must equal the deterministic cumulative v1 fixture ledger replayed
/// from valid cost-bearing witness evidence. Nonregression is checked as its
/// own cumulative invariant before exact equality so a regression cannot be
/// hidden inside a broader mismatch classification. This final-artifact check
/// does not reprobe or reenforce runtime caps; runtime row-start/cap behavior
/// remains a separate enforcement layer.
fn verify_operational_cpu_coherence(
    operational: &[Json],
    operational_cpu: &std::collections::HashMap<String, CpuAccountValues>,
    close_order_cpu: &[(String, CpuAccountValues)],
) -> KernelResult<()> {
    if operational.len() != close_order_cpu.len() {
        return Err(contract_error(
            "cross-file-row-close-order-mismatch",
            "operational row count does not equal the exact valid witness row-close count",
        ));
    }
    let mut previous: Option<CpuAccountValues> = None;
    for (row, (close_row_id, expected)) in operational.iter().zip(close_order_cpu.iter()) {
        let row_id = json_string_field(row, "rowId").unwrap_or("");
        if row_id != close_row_id {
            return Err(contract_error(
                "cross-file-row-close-order-mismatch",
                "operational row order is not the exact valid witness row-close order",
            ));
        }
        let actual = operational_cpu.get(row_id).copied().ok_or_else(|| {
            contract_error(
                "cross-file-cpu-account-missing",
                "operational row lacks extractable CPU accounts",
            )
        })?;
        if let Some(prior) = previous {
            if actual.scientific < prior.scientific
                || actual.workload < prior.workload
                || actual.host_protection < prior.host_protection
            {
                return Err(contract_error(
                    "cross-file-cpu-cumulative-regression",
                    "cumulative operational CPU accounts regress in valid witness row-close order",
                ));
            }
        }
        if actual != *expected {
            return Err(contract_error(
                "cross-file-cpu-account-mismatch",
                format!(
                    "operational CPU values do not equal the deterministic cumulative v1 fixture cost replay for row {row_id}: expected scientific={} workload={} host-protection={}, actual scientific={} workload={} host-protection={}",
                    expected.scientific,
                    expected.workload,
                    expected.host_protection,
                    actual.scientific,
                    actual.workload,
                    actual.host_protection
                ),
            ));
        }
        previous = Some(actual);
    }
    Ok(())
}

fn lifecycle_transition_legal(from: &str, to: &str) -> bool {
    matches!(
        (from, to),
        ("declared", "inventory-verified")
            | ("inventory-verified", "created")
            | ("created", "booted")
            | ("booted", "ready")
            | ("ready", "row-open")
            | ("row-open", "row-closing")
            | ("row-closing", "row-closed")
            | ("row-closed", "stopping")
            | ("ready", "stopping")
            | ("stopping", "destroyed")
            | ("destroyed", "quarantined-for-seal")
            | ("failed-terminal", "quarantined-for-seal")
            | ("quarantined-for-seal", "sealed")
    ) || (to == "failed-terminal"
        && matches!(
            from,
            "declared"
                | "inventory-verified"
                | "created"
                | "booted"
                | "ready"
                | "row-open"
                | "row-closing"
                | "row-closed"
                | "stopping"
                | "destroyed"
        ))
}

/// Decode `transcript/frames.rawlen` as the exact concatenated length-prefixed
/// wire sequence and bind it frame-for-frame, in exact count and order, to the
/// host witness transcript records.
fn verify_raw_witness_binding(
    root: &Path,
    seal_epoch: &str,
    capability_rows: &std::collections::HashMap<String, RowArtifactContext>,
    model_calls: &[Json],
    operational_accepted_calls: &std::collections::HashMap<String, i64>,
    seal_type: &str,
    invalidation_document: Option<&Json>,
) -> KernelResult<WitnessBindingVerification> {
    let raw = crate::custody::read_controlled_output_bytes(&root.join("transcript/frames.rawlen"))?;
    let mut frames: Vec<&[u8]> = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        if raw.len() - pos < 4 {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "witness-output-binding-dangling-bytes",
                "frames.rawlen ends with dangling bytes too short for a length prefix",
            ));
        }
        let len = u32::from_be_bytes([raw[pos], raw[pos + 1], raw[pos + 2], raw[pos + 3]]) as usize;
        if len > crate::fixture_epoch::MAX_FRAME_BYTES {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "witness-output-binding-oversized-frame",
                "frames.rawlen frame length exceeds the v1 maximum frame size",
            ));
        }
        if len == 0 {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "witness-output-binding-empty-frame",
                "frames.rawlen contains a zero-length frame",
            ));
        }
        if raw.len() - pos - 4 < len {
            return Err(KernelError::new(
                InvalidationReason::OutputTruncated,
                "witness-output-binding-truncated-frame",
                "frames.rawlen frame length overruns the sealed bytes",
            ));
        }
        frames.push(&raw[pos..pos + 4 + len]);
        pos += 4 + len;
    }
    let transcript_bytes =
        crate::custody::read_controlled_output_bytes(&root.join("transcript/host-witness.jsonl"))?;
    let records = parse_strict_jsonl(&transcript_bytes)?;
    if frames.len() != records.len() {
        return Err(KernelError::new(
            InvalidationReason::OutputReplaced,
            "witness-output-binding-count-mismatch",
            "raw frame count does not exactly equal the host witness record count",
        ));
    }

    #[derive(Default)]
    struct RowWitnessState {
        acked: bool,
        scenario_complete: bool,
        closed: bool,
        accepted_calls: i64,
        last_event_ordinal: Option<i64>,
        client_request_ids: std::collections::HashSet<String>,
    }

    fn payload_i64(frame: &Json, key: &str) -> i64 {
        frame
            .get("payload")
            .and_then(|payload| payload.get(key))
            .and_then(Json::as_i64)
            .unwrap_or(-1)
    }

    let mut row_states: std::collections::HashMap<String, RowWitnessState> =
        std::collections::HashMap::new();
    let mut witness_model_call_hostseqs: std::collections::HashMap<String, Vec<i64>> =
        std::collections::HashMap::new();
    let mut stream_last: std::collections::HashMap<(String, String), i64> =
        std::collections::HashMap::new();
    let mut terminal_record_index: Option<usize> = None;
    let mut active_row_id: Option<String> = None;
    let mut cumulative_cpu = CpuAccountValues::default();
    let mut row_close_cpu_order: Vec<(String, CpuAccountValues)> = Vec::new();

    for (index, (wire, record)) in frames.iter().zip(records.iter()).enumerate() {
        let object = crate::json::require_object(record, "host-witness-record")?;
        if terminal_record_index.is_some() {
            return Err(contract_error(
                "witness-output-binding-record-after-terminal",
                "host witness transcript contains a record after the typed terminal witness record",
            ));
        }
        let recorded_raw = object
            .get("rawFrameSha256")
            .and_then(Json::as_str)
            .unwrap_or("");
        if sha256_hex(wire) != recorded_raw {
            return Err(KernelError::new(
                InvalidationReason::OutputReplaced,
                "witness-output-binding-raw-hash-mismatch",
                format!("raw frame {index} bytes do not recompute to the recorded rawFrameSha256"),
            ));
        }

        let body = &wire[4..];
        let parsed_body = parse_strict_json(body).ok();
        let strict_canonical_wire = parsed_body
            .as_ref()
            .is_some_and(|parsed| canonical_json(parsed).as_bytes() == body);
        let parse_status = object
            .get("parseStatus")
            .and_then(Json::as_str)
            .unwrap_or("");
        let validation_status = object
            .get("validationStatus")
            .and_then(Json::as_str)
            .unwrap_or("");
        let frame = object.get("frame").cloned().unwrap_or(Json::Null);

        match (parse_status, &frame) {
            ("strict-json-parsed", Json::Object(_)) => {
                if !strict_canonical_wire {
                    return Err(contract_error(
                        "witness-output-binding-parse-status-lie",
                        "record claims strict parse but the exact wire body is not strict canonical JSON",
                    ));
                }
                let parsed = parsed_body.expect("strict canonical wire parsed");
                if canonical_json(&parsed) != canonical_json(&frame) {
                    return Err(contract_error(
                        "witness-output-binding-frame-mismatch",
                        "wire frame body does not equal the embedded host record frame",
                    ));
                }
                let canonical_hash = object
                    .get("canonicalFrameSha256")
                    .and_then(Json::as_str)
                    .unwrap_or("");
                if sha256_hex(body) != canonical_hash {
                    return Err(contract_error(
                        "witness-output-binding-canonical-hash-mismatch",
                        "canonicalFrameSha256 does not recompute from the exact wire body",
                    ));
                }
            }
            ("strict-parse-failed", Json::Null) => {
                if strict_canonical_wire {
                    return Err(contract_error(
                        "witness-output-binding-parse-status-lie",
                        "record claims parse failure although the exact wire body is strict canonical JSON",
                    ));
                }
                if !matches!(object.get("canonicalFrameSha256"), Some(Json::Null)) {
                    return Err(contract_error(
                        "witness-output-binding-frame-hash-incoherent",
                        "unparsed frame record carries a canonical frame hash",
                    ));
                }
            }
            _ => {
                return Err(contract_error(
                    "witness-output-binding-frame-parse-incoherent",
                    "frame null/object state does not cohere with parse status",
                ))
            }
        }

        if validation_status == "invalid-terminal" {
            terminal_record_index = Some(index);
        }

        if let Json::Object(_) = frame {
            let frame_schema_valid = crate::schema::validate_embedded_schema(
                crate::schema::embedded_schema_bytes("witness-frame.schema.json")
                    .expect("fixed schema namespace"),
                &frame,
            )
            .is_ok();
            let reason = object
                .get("invalidationReason")
                .and_then(Json::as_str)
                .unwrap_or("");
            let structural_invalidation = matches!(
                reason,
                "schema-violation"
                    | "duplicate-json-key"
                    | "version-mismatch"
                    | "foreign-field"
                    | "missing-field"
                    | "type-mismatch"
            );
            match validation_status {
                "valid" => {
                    if !frame_schema_valid {
                        return Err(contract_error(
                            "witness-output-binding-validation-status-lie",
                            "record marks a schema-invalid frame valid",
                        ));
                    }
                }
                "invalid-terminal" => {
                    if frame_schema_valid && structural_invalidation {
                        return Err(contract_error(
                            "witness-output-binding-invalidation-reason-lie",
                            "record blames structural schema failure for a schema-valid embedded frame",
                        ));
                    }
                    if !frame_schema_valid && !structural_invalidation {
                        return Err(contract_error(
                            "witness-output-binding-invalidation-reason-lie",
                            "record uses a semantic runtime invalidation for a frame that never passed schema validation",
                        ));
                    }
                }
                _ => {
                    return Err(contract_error(
                        "witness-output-binding-validation-status-unknown",
                        "validation status is outside the closed v1 enum",
                    ))
                }
            }
        }

        if validation_status == "valid" {
            let Json::Object(_) = frame else {
                return Err(contract_error(
                    "witness-output-binding-validation-status-lie",
                    "valid record lacks its embedded parsed frame",
                ));
            };
            if json_string_field(&frame, "epochId") != Some(seal_epoch) {
                return Err(contract_error(
                    "cross-file-epoch-identity-mismatch",
                    "valid witness frame epochId does not match the seal epoch",
                ));
            }
            let row_id = json_string_field(&frame, "rowId").unwrap_or("").to_owned();
            let capability_id = json_string_field(&frame, "capabilityId").unwrap_or("");
            let Some(context) = capability_rows.get(&row_id) else {
                return Err(contract_error(
                    "cross-file-row-capability-mismatch",
                    "valid witness frame references an unknown row capability",
                ));
            };
            if context.capability_id != capability_id {
                return Err(contract_error(
                    "cross-file-row-capability-mismatch",
                    "valid witness frame references a mismatched row capability",
                ));
            }
            let world_id = json_string_field(&frame, "worldId").unwrap_or("");
            let stream_kind = json_string_field(&frame, "streamKind").unwrap_or("");
            let stream_id = json_string_field(&frame, "streamId").unwrap_or("");
            let expected_stream_id = format!("{}:workload-events", context.workload_world_id);
            if world_id != context.workload_world_id
                || stream_kind != "workload-events"
                || stream_id != expected_stream_id
            {
                return Err(contract_error(
                    "cross-file-witness-stream-scope-mismatch",
                    "valid witness frame escapes the owning v1 workload-events stream scope",
                ));
            }
            let stream_key = (world_id.to_owned(), stream_id.to_owned());
            let expected_seq = stream_last.get(&stream_key).copied().unwrap_or(0) + 1;
            let stream_seq = frame.get("streamSeq").and_then(Json::as_i64).unwrap_or(-1);
            if stream_seq != expected_seq {
                return Err(contract_error(
                    "cross-file-witness-stream-order-mismatch",
                    "valid witness stream sequence is not contiguous in host transcription order",
                ));
            }
            stream_last.insert(stream_key, stream_seq);

            let state = row_states.entry(row_id.clone()).or_default();
            if state.closed {
                return Err(contract_error(
                    "cross-file-witness-after-row-close",
                    "valid witness frame appears after its row capability was closed",
                ));
            }
            let witness_kind = json_string_field(&frame, "witnessKind").unwrap_or("");
            // v1 opens at most one measurement row at a time. The first valid
            // frame for a row is therefore its open acknowledgement; every
            // subsequent valid frame must belong to that active row until its
            // close. This ordering follows from the runtime state machine and
            // is enforced on the final transcript because row-open/close
            // custody would otherwise be only schema-shaped in sealed output.
            if let Some(active) = &active_row_id {
                if active != &row_id {
                    return Err(contract_error(
                        "cross-file-witness-active-row-overlap",
                        "valid witness frame overlaps another active measurement row",
                    ));
                }
            } else if witness_kind == "fixture-note" {
                return Err(contract_error(
                    "cross-file-witness-row-activation-mismatch",
                    "fixture-note appears before its row open acknowledgement",
                ));
            }
            match witness_kind {
                "row-open-ack" => {
                    if state.acked {
                        return Err(contract_error(
                            "cross-file-witness-order-mismatch",
                            "duplicate valid row-open acknowledgement",
                        ));
                    }
                    state.acked = true;
                    active_row_id = Some(row_id.clone());
                }
                "scenario-event" => {
                    let ordinal = payload_i64(&frame, "eventOrdinal");
                    if !state.acked
                        || state.scenario_complete
                        || state
                            .last_event_ordinal
                            .is_some_and(|prior| ordinal <= prior)
                    {
                        return Err(contract_error(
                            "cross-file-witness-order-mismatch",
                            "valid scenario event violates row phase or ordinal ordering",
                        ));
                    }
                    state.last_event_ordinal = Some(ordinal);
                    cumulative_cpu.charge_scenario_event()?;
                }
                "model-call-request" => {
                    if !state.acked
                        || state.scenario_complete
                        || state.accepted_calls >= context.max_model_calls
                    {
                        return Err(contract_error(
                            "cross-file-witness-order-mismatch",
                            "valid model call violates row phase or capability maximum",
                        ));
                    }
                    state.accepted_calls += 1;
                    cumulative_cpu.charge_model_call(state.accepted_calls)?;
                    witness_model_call_hostseqs
                        .entry(row_id.clone())
                        .or_default()
                        .push(index as i64 + 1);
                }
                "scenario-complete" => {
                    if !state.acked
                        || state.scenario_complete
                        || payload_i64(&frame, "acceptedModelCalls") != state.accepted_calls
                    {
                        return Err(contract_error(
                            "cross-file-witness-count-mismatch",
                            "valid scenario completion duplicates or miscounts accepted model calls",
                        ));
                    }
                    state.scenario_complete = true;
                }
                "row-close-request" => {
                    if !state.acked
                        || !state.scenario_complete
                        || payload_i64(&frame, "acceptedModelCalls") != state.accepted_calls
                    {
                        return Err(contract_error(
                            "cross-file-witness-count-mismatch",
                            "valid row close is premature or miscounts accepted model calls",
                        ));
                    }
                    state.closed = true;
                    active_row_id = None;
                    row_close_cpu_order.push((row_id.clone(), cumulative_cpu));
                }
                "world-error" => {
                    return Err(contract_error(
                        "cross-file-witness-validation-status-lie",
                        "world-error is terminal in the v1 runtime and cannot be a valid record",
                    ))
                }
                "fixture-note" => {}
                _ => {
                    return Err(contract_error(
                        "cross-file-witness-kind-unknown",
                        "valid witness kind is outside the closed v1 enum",
                    ))
                }
            }
            if let Some(client_id) = frame.get("clientRequestId").and_then(Json::as_str) {
                if !state.client_request_ids.insert(client_id.to_owned()) {
                    return Err(contract_error(
                        "cross-file-client-request-replay",
                        "valid witness transcript replays a client request id within a row",
                    ));
                }
            }
        }
    }

    // Mediation rows must be host-response projections of actual valid
    // model-call witness records, not independent self-assertions. In v1 this
    // projection is exact in both directions: per row, the ordered host
    // sequence list carried by mediation must equal the ordered host sequence
    // list of valid model-call witness frames. Count equality alone is not
    // sufficient because it cannot detect omissions balanced by fabricated or
    // permuted rows.
    let mut mediated_model_call_hostseqs: std::collections::HashMap<String, Vec<i64>> =
        std::collections::HashMap::new();
    for call in model_calls {
        let host_seq = call
            .get("hostRequestSeq")
            .and_then(Json::as_i64)
            .unwrap_or(-1);
        if host_seq < 1 || host_seq as usize > records.len() {
            return Err(contract_error(
                "cross-file-model-call-hostseq-missing",
                "model response references a host witness sequence absent from the transcript",
            ));
        }
        let record =
            crate::json::require_object(&records[host_seq as usize - 1], "host-witness-record")?;
        if record.get("hostSeq").and_then(Json::as_i64) != Some(host_seq)
            || record.get("validationStatus").and_then(Json::as_str) != Some("valid")
        {
            return Err(contract_error(
                "cross-file-model-call-hostseq-mismatch",
                "model response does not reference the corresponding valid host witness record",
            ));
        }
        let ordinal = call
            .get("modelCallOrdinal")
            .and_then(Json::as_i64)
            .unwrap_or(-1);
        let expected_host_seq = witness_model_call_hostseqs
            .get(json_string_field(call, "rowId").unwrap_or(""))
            .and_then(|host_seqs| {
                usize::try_from(ordinal - 1)
                    .ok()
                    .and_then(|position| host_seqs.get(position))
            })
            .copied();
        if expected_host_seq != Some(host_seq) {
            return Err(contract_error(
                "cross-file-model-call-ordinal-order-mismatch",
                "modelCallOrdinal n does not bind to the nth accepted model-call witness in host transcription order",
            ));
        }
        let frame = record.get("frame").cloned().unwrap_or(Json::Null);
        if json_string_field(&frame, "witnessKind") != Some("model-call-request")
            || json_string_field(&frame, "rowId") != json_string_field(call, "rowId")
            || json_string_field(&frame, "capabilityId") != json_string_field(call, "capabilityId")
        {
            return Err(contract_error(
                "cross-file-model-call-frame-mismatch",
                "model response references the wrong witness frame or row capability",
            ));
        }
        if json_string_field(call, "completionDigest")
            != record.get("canonicalFrameSha256").and_then(Json::as_str)
        {
            return Err(contract_error(
                "cross-file-model-call-digest-mismatch",
                "model completionDigest does not equal the canonical witness frame digest",
            ));
        }
        mediated_model_call_hostseqs
            .entry(json_string_field(call, "rowId").unwrap_or("").to_owned())
            .or_default()
            .push(host_seq);
    }

    for row_id in capability_rows.keys() {
        let witness_hostseqs = witness_model_call_hostseqs
            .get(row_id)
            .cloned()
            .unwrap_or_default();
        let mediated_hostseqs = mediated_model_call_hostseqs
            .get(row_id)
            .cloned()
            .unwrap_or_default();
        if witness_hostseqs != mediated_hostseqs {
            return Err(contract_error(
                "cross-file-model-call-projection-mismatch",
                "mediation rows are not the exact ordered projection of valid model-call witness frames for a row",
            ));
        }
        if let Some(accepted) = operational_accepted_calls.get(row_id) {
            if *accepted != witness_hostseqs.len() as i64 {
                return Err(contract_error(
                    "cross-file-model-call-witness-count-mismatch",
                    "operational hostAcceptedModelCalls does not equal the exact valid witness model-call count",
                ));
            }
        }
    }

    // Terminal invalidation coherence. A pass transcript has no invalid
    // witness record. In a terminal output a witness-invalid record, when one
    // exists, must be final and must be the exact typed reason/host sequence
    // carried by the invalidation artifact. Errors first observed outside the
    // witness ingest path coherently use the current transcript length instead.
    let invalid_positions = records
        .iter()
        .enumerate()
        .filter_map(|(index, record)| {
            (record.get("validationStatus").and_then(Json::as_str) == Some("invalid-terminal"))
                .then_some(index)
        })
        .collect::<Vec<_>>();
    match seal_type {
        "fixture-pass" => {
            if !invalid_positions.is_empty() {
                return Err(contract_error(
                    "cross-file-terminal-state-incoherent",
                    "fixture-pass transcript contains a terminal invalid witness record",
                ));
            }
            for row_id in capability_rows.keys() {
                if !row_states.get(row_id).is_some_and(|state| state.closed) {
                    return Err(contract_error(
                        "cross-file-row-not-closed",
                        format!("fixture-pass row {row_id} lacks a valid close request in the witness transcript"),
                    ));
                }
            }
        }
        "fixture-attack-rejected" => {
            let invalidation = invalidation_document.ok_or_else(|| {
                contract_error(
                    "cross-file-terminal-invalidation-missing",
                    "attack-rejected output lacks its invalidation document",
                )
            })?;
            let reason = json_string_field(invalidation, "reason").unwrap_or("");
            let first_seq = invalidation
                .get("firstObservingHostSeq")
                .and_then(Json::as_i64)
                .unwrap_or(-1);
            if invalid_positions.len() > 1 {
                return Err(contract_error(
                    "cross-file-terminal-state-incoherent",
                    "attack transcript contains more than one terminal invalid witness record",
                ));
            }
            if let Some(position) = invalid_positions.first().copied() {
                if position + 1 != records.len() {
                    return Err(contract_error(
                        "cross-file-terminal-state-incoherent",
                        "terminal invalid witness record is not the final transcript record",
                    ));
                }
                let record =
                    crate::json::require_object(&records[position], "host-witness-record")?;
                if record.get("hostSeq").and_then(Json::as_i64) != Some(first_seq)
                    || record.get("invalidationReason").and_then(Json::as_str) != Some(reason)
                {
                    return Err(contract_error(
                        "cross-file-invalidation-hostseq-mismatch",
                        "typed invalidation does not match the terminal witness record reason and host sequence",
                    ));
                }
            } else if first_seq != records.len() as i64 {
                return Err(contract_error(
                    "cross-file-invalidation-hostseq-mismatch",
                    "non-witness terminal invalidation does not reference the exact current transcript length",
                ));
            }
        }
        _ => {}
    }
    let coherence = capability_rows
        .keys()
        .map(|row_id| {
            let state = row_states.get(row_id);
            (
                row_id.clone(),
                RowWitnessCoherence {
                    open_ack: state.is_some_and(|state| state.acked),
                    closed: state.is_some_and(|state| state.closed),
                },
            )
        })
        .collect();
    Ok(WitnessBindingVerification {
        row_coherence: coherence,
        row_close_cpu_order,
    })
}

pub fn verify_epoch_output(root: &Path) -> KernelResult<()> {
    let seal_path = root.join(SEAL_PATH);
    let seal_bytes = crate::controlled_fs::read_file_no_follow(
        &seal_path,
        InvalidationReason::SealMismatch,
        "seal-missing-or-unreadable",
    )?;
    if !seal_bytes.ends_with(b"\n") {
        return Err(KernelError::new(
            InvalidationReason::OutputTruncated,
            "seal-partial-final-line",
            "epoch seal lacks final newline",
        ));
    }
    let seal = parse_strict_json(&seal_bytes)?;
    let capability_bytes =
        crate::custody::read_controlled_output_bytes(&root.join("control/capability-report.json"))?;
    let capability_report = parse_strict_json(&capability_bytes)?;
    let (backend_isolation, backend_isolation_class, backend_admissibility) =
        sealed_backend_context(&capability_report)?;
    // Semantic backend/seal coherence is checked before the narrow v1 seal
    // schema so recognized overclaims keep typed backend-context errors rather
    // than being reduced to enum failures. Missing/malformed fields still fall
    // through to exact schema validation below.
    validate_seal_against_backend_context(
        &seal,
        backend_isolation,
        &backend_isolation_class,
        &backend_admissibility,
    )?;
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/epoch-seal.schema.json"),
        &seal,
    )
    .map_err(|error| {
        KernelError::new(
            InvalidationReason::SealMismatch,
            format!("seal-schema-{}", error.detail_class),
            "epoch seal failed its closed schema contract",
        )
    })?;
    let object = crate::json::require_object(&seal, "epoch-seal")?;
    if object.get("kind").and_then(Json::as_str) != Some(EPOCH_SEAL_KIND)
        || object.get("schemaVersion").and_then(Json::as_i64) != Some(1)
        || object.get("final").and_then(Json::as_bool) != Some(true)
    {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-header-mismatch",
            "epoch seal header/finality mismatch",
        ));
    }
    verify_output_root_anchor(root, object)?;
    let expected_records = object
        .get("transcript")
        .and_then(Json::as_object)
        .and_then(|transcript| transcript.get("recordCount"))
        .and_then(Json::as_i64)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-transcript",
                "bad transcript block",
            )
        })?;
    let transcript_object = object
        .get("transcript")
        .and_then(Json::as_object)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-transcript",
                "bad transcript block",
            )
        })?;
    let expected_path = transcript_object
        .get("path")
        .and_then(Json::as_str)
        .unwrap_or("");
    let expected_bytes = transcript_object
        .get("bytes")
        .and_then(Json::as_i64)
        .unwrap_or(-1);
    let expected_sha = transcript_object
        .get("sha256")
        .and_then(Json::as_str)
        .unwrap_or("");
    let expected_tip = transcript_object
        .get("tipSha256")
        .and_then(Json::as_str)
        .unwrap_or("");
    let expected_genesis = transcript_object
        .get("genesisSha256")
        .and_then(Json::as_str)
        .unwrap_or("");
    let transcript_path = root.join("transcript/host-witness.jsonl");
    let transcript_bytes = crate::custody::read_controlled_output_bytes(&transcript_path)?;
    if expected_path != "transcript/host-witness.jsonl"
        || expected_genesis.len() != 64
        || expected_tip.len() != 64
    {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-transcript-metadata-mismatch",
            "seal transcript path/genesis metadata mismatch",
        ));
    }
    if (transcript_bytes.len() as i64) < expected_bytes {
        return Err(KernelError::new(
            InvalidationReason::OutputTruncated,
            "sealed-transcript-truncated",
            "transcript is shorter than sealed bytes",
        ));
    }
    if expected_bytes != transcript_bytes.len() as i64
        || expected_sha != sha256_hex(&transcript_bytes)
    {
        return Err(KernelError::new(
            InvalidationReason::OutputReplaced,
            "sealed-transcript-replaced",
            "transcript bytes or digest do not match seal",
        ));
    }
    let inventory_bytes = crate::custody::read_controlled_output_bytes(
        &root.join("control/artifact-inventory.json"),
    )?;
    let inventory = crate::inventory::parse_inventory(parse_strict_json(&inventory_bytes)?)?;
    let capability_digest =
        crate::capability::capability_digest(&capability_report).ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-capability-digest-uncomputable",
                "capability report digest could not be recomputed",
            )
        })?;
    let embedded_capability_digest = capability_report
        .get("reportDigest")
        .and_then(Json::as_str)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "capability-report-digest-missing",
                "embedded capability reportDigest is missing or not a string",
            )
        })?;
    if embedded_capability_digest != capability_digest {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "capability-report-digest-mismatch",
            "embedded capability reportDigest does not equal the recomputed digest semantics",
        ));
    }
    if inventory.digest
        != object
            .get("inputInventoryDigest")
            .and_then(Json::as_str)
            .unwrap_or("")
        || capability_digest
            != object
                .get("capabilityReportDigest")
                .and_then(Json::as_str)
                .unwrap_or("")
    {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-input-digest-mismatch",
            "seal input inventory or capability digest does not recompute",
        ));
    }
    let schema_bundle_bytes =
        crate::custody::read_controlled_output_bytes(&root.join("control/schema-bundle.json"))?;
    let schema_bundle = parse_strict_json(&schema_bundle_bytes)?;
    // The schema bundle is authoritative verification input, not opaque
    // self-assertion: entries, ordering, byte counts, hashes, and the bundle
    // digest must recompute exactly against the embedded contract before the
    // digest is allowed anywhere near the genesis preimage.
    let authoritative_bundle_digest = verify_schema_bundle_authoritative(&schema_bundle)?;
    let genesis_document = obj([
        ("domain", s("perfectman-host-witness-genesis-v1")),
        (
            "epochId",
            s(object.get("epochId").and_then(Json::as_str).unwrap_or("")),
        ),
        ("inventoryDigest", s(&inventory.digest)),
        ("capabilityReportDigest", s(&capability_digest)),
        ("schemaBundleDigest", s(&authoritative_bundle_digest)),
    ]);
    if sha256_hex(canonical_json(&genesis_document).as_bytes()) != expected_genesis {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-genesis-does-not-recompute",
            "seal transcript genesis does not recompute from sealed epoch inputs",
        ));
    }
    let chain = verify_transcript_chain_detailed(root)?;
    let actual_records = chain.records as i64;
    if actual_records != expected_records {
        return Err(KernelError::new(
            InvalidationReason::OutputTruncated,
            "transcript-record-count-mismatch",
            "transcript count does not match seal",
        ));
    }
    let actual_tip = chain.tip_sha256.as_deref().unwrap_or(expected_genesis);
    if chain
        .first_prev_sha256
        .as_deref()
        .is_some_and(|first| first != expected_genesis)
        || actual_tip != expected_tip
    {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-transcript-chain-anchor-mismatch",
            "seal genesis/tip does not match the verified transcript chain",
        ));
    }

    let sealed_artifacts = object
        .get("artifacts")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-artifacts",
                "bad artifact list",
            )
        })?;
    let actual_artifacts = collect_output_artifacts(root, false)?;
    if sealed_artifacts.len() != actual_artifacts.len() {
        return Err(KernelError::new(
            InvalidationReason::OutputCustodyViolation,
            "output-artifact-count-mismatch",
            "output namespace has missing or extra artifacts",
        ));
    }
    let expected_json = artifacts_json(&actual_artifacts);
    if canonical_json(&Json::Array(sealed_artifacts.to_vec())) != canonical_json(&expected_json) {
        return classify_output_mismatch(root, sealed_artifacts, &actual_artifacts);
    }
    // The artifact list in the seal must cover exactly the bytes now present.
    // This is detection, not proof against privileged rewrite before external custody.
    // Beyond the self-asserted list, the fixed v1 contract requires an exact
    // artifact namespace per terminal seal type: deleting both an artifact and
    // its seal entry cannot launder a missing required artifact, and no
    // foreign artifact may join the namespace.
    let seal_type = object.get("sealType").and_then(Json::as_str).unwrap_or("");
    enforce_required_namespace(seal_type, &actual_artifacts)?;
    // Every JSON/JSONL contract artifact is parsed and revalidated against the
    // authoritative embedded schemas, raw witness bytes are decoded and bound
    // to the host transcript, and objective cross-file identity coherence is
    // enforced. This is local contract coherence, not physical host truth.
    validate_contract_artifact_contents(root, object, seal_type, &inventory, &capability_report)?;
    Ok(())
}

fn classify_output_mismatch(
    root: &Path,
    sealed_artifacts: &[Json],
    actual_artifacts: &[crate::custody::OutputArtifact],
) -> KernelResult<()> {
    let actual = artifact_map(actual_artifacts);
    for sealed in sealed_artifacts {
        let object = crate::json::require_object(sealed, "sealed-artifact")?;
        let path = object.get("path").and_then(Json::as_str).ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "sealed-artifact-path",
                "bad artifact path",
            )
        })?;
        let expected_bytes = object.get("bytes").and_then(Json::as_i64).unwrap_or(-1);
        let expected_sha = object.get("sha256").and_then(Json::as_str).unwrap_or("");
        let expected_mode = object.get("mode").and_then(Json::as_i64).unwrap_or(-1);
        let expected_type = object.get("entryType").and_then(Json::as_str).unwrap_or("");
        match actual.get(path) {
            None => {
                return Err(KernelError::new(
                    InvalidationReason::OutputCustodyViolation,
                    "sealed-artifact-missing",
                    "sealed artifact is missing",
                ))
            }
            Some(actual_artifact) => {
                if actual_artifact.entry_type != expected_type {
                    return Err(KernelError::new(
                        InvalidationReason::OutputCustodyViolation,
                        "sealed-artifact-entry-type-mismatch",
                        format!("{path} entry type does not match seal"),
                    ));
                }
                if expected_mode < 0 || actual_artifact.mode != expected_mode as u64 {
                    return Err(KernelError::new(
                        InvalidationReason::OutputCustodyViolation,
                        "sealed-artifact-mode-mismatch",
                        format!("{path} mode does not match seal"),
                    ));
                }
                if actual_artifact.bytes < expected_bytes as u64 {
                    return Err(KernelError::new(
                        InvalidationReason::OutputTruncated,
                        "sealed-artifact-truncated",
                        format!("{path} is shorter than sealed bytes"),
                    ));
                }
                if actual_artifact.sha256 != expected_sha {
                    return Err(KernelError::new(
                        InvalidationReason::OutputReplaced,
                        "sealed-artifact-replaced",
                        format!("{path} digest does not match seal"),
                    ));
                }
            }
        }
    }
    let _ = root;
    Err(KernelError::new(
        InvalidationReason::SealMismatch,
        "seal-artifact-list-mismatch",
        "seal artifact list ordering or shape mismatch",
    ))
}
