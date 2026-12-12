use crate::custody::{
    artifact_map, artifacts_json, collect_output_artifacts, verify_transcript_chain,
    verify_transcript_chain_detailed, OutputCustody,
};
use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{arr, b, canonical_json, i, is_sha256_hex, obj, parse_strict_json, s, Json};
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
    let genesis_document = obj([
        ("domain", s("perfectman-host-witness-genesis-v1")),
        (
            "epochId",
            s(object.get("epochId").and_then(Json::as_str).unwrap_or("")),
        ),
        ("inventoryDigest", s(&inventory.digest)),
        ("capabilityReportDigest", s(&capability_digest)),
        (
            "schemaBundleDigest",
            schema_bundle
                .get("schemaBundleDigest")
                .cloned()
                .unwrap_or(Json::Null),
        ),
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
