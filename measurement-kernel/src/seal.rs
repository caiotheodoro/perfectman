use crate::custody::{
    artifact_map, artifacts_json, collect_output_artifacts, verify_transcript_chain,
    verify_transcript_chain_detailed, OutputCustody,
};
use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{arr, b, canonical_json, i, obj, parse_strict_json, s, Json};
use crate::sha256::sha256_hex;
use std::path::Path;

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
    if seal.get("hardwareIsolation").and_then(Json::as_bool) != Some(hardware_isolation)
        || seal.get("scientificAdmissibility").and_then(Json::as_str)
            != Some(scientific_admissibility)
    {
        return Err(KernelError::new(
            InvalidationReason::FixtureMisrepresentedAsIsolation,
            "seal-backend-context-mismatch",
            "seal isolation/admissibility markers contradict the sealed backend capability context",
        ));
    }
    let seal_type = seal.get("sealType").and_then(Json::as_str).unwrap_or("");
    let fixture_backend = isolation_class == "none-synthetic-fixture"
        || scientific_admissibility == "machinery-only-never-measurement";
    let fixture_type = matches!(seal_type, "fixture-pass" | "fixture-attack-rejected");
    if fixture_backend != fixture_type {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "seal-type-backend-class-mismatch",
            "seal type is outside the machine-readable backend capability class",
        ));
    }
    let invalidation_is_object = seal
        .get("invalidation")
        .is_some_and(|value| matches!(value, Json::Object(_)));
    match seal_type {
        "fixture-pass" | "valid-complete" if invalidation_is_object => {
            return Err(KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-pass-carries-invalidation",
                "complete pass seal cannot carry a terminal invalidation object",
            ));
        }
        "fixture-attack-rejected" | "invalid-terminal" | "incomplete-no-analysis"
            if !invalidation_is_object =>
        {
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

fn sealed_backend_context(capability_report: &Json) -> KernelResult<(bool, String, String)> {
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
            KernelError::new(
                InvalidationReason::SealMismatch,
                "capability-backends-missing",
                "capability report has no backend list",
            )
        })?;
    let usable = backends
        .iter()
        .filter(|backend| backend.get("usable").and_then(Json::as_bool) == Some(true))
        .collect::<Vec<_>>();
    if usable.len() != 1 {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "capability-usable-backend-ambiguous",
            "sealed capability report must identify exactly one usable backend context",
        ));
    }
    let backend = usable[0];
    let isolation = backend
        .get("hardwareIsolation")
        .and_then(Json::as_bool)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "capability-isolation-missing",
                "usable backend lacks machine-readable isolation capability",
            )
        })?;
    let isolation_class = backend
        .get("isolationClass")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_owned();
    let admissibility = backend
        .get("scientificAdmissibility")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_owned();
    Ok((isolation, isolation_class, admissibility))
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
    let capability_bytes =
        crate::custody::read_controlled_output_bytes(&root.join("control/capability-report.json"))?;
    let capability_report = parse_strict_json(&capability_bytes)?;
    let capability_digest =
        crate::capability::capability_digest(&capability_report).ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-capability-digest-uncomputable",
                "capability report digest could not be recomputed",
            )
        })?;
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
    let (backend_isolation, backend_isolation_class, backend_admissibility) =
        sealed_backend_context(&capability_report)?;
    validate_seal_against_backend_context(
        &seal,
        backend_isolation,
        &backend_isolation_class,
        &backend_admissibility,
    )?;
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
