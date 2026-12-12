use crate::custody::{
    artifact_map, artifacts_json, collect_output_artifacts, verify_transcript_chain, OutputCustody,
};
use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{arr, b, canonical_json, i, obj, parse_strict_json, s, Json};
use crate::sha256::{sha256_file, sha256_hex};
use std::fs;
use std::io::Read;
use std::path::Path;

pub const EPOCH_SEAL_KIND: &str = "perfectman-epoch-seal-v1";
pub const SEAL_PATH: &str = "seal/epoch-seal.json";

#[allow(clippy::too_many_arguments)] // the seal context is explicit versioned custody state
pub fn build_epoch_seal(
    epoch_id: &str,
    seal_type: &str,
    root: &Path,
    transcript_tip: &str,
    transcript_records: u64,
    capability_report_digest: &str,
    input_inventory_digest: &str,
    invalidation: Option<&Json>,
    fixture_backend: bool,
) -> KernelResult<Json> {
    let artifacts = collect_output_artifacts(root, false)?;
    let transcript_path = root.join("transcript/host-witness.jsonl");
    let (transcript_sha256, transcript_bytes) = sha256_file(&transcript_path)?;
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
    if seal.get("hardwareIsolation").and_then(Json::as_bool) != Some(false)
        || seal.get("scientificAdmissibility").and_then(Json::as_str)
            != Some("machinery-only-never-measurement")
    {
        return Err(KernelError::new(
            InvalidationReason::FixtureMisrepresentedAsIsolation,
            "fixture-seal-marker-missing",
            "fixture seal omitted non-isolation or machinery-only markers",
        ));
    }
    Ok(())
}

pub fn verify_epoch_output(root: &Path) -> KernelResult<()> {
    let seal_path = root.join(SEAL_PATH);
    let mut seal_bytes = Vec::new();
    fs::File::open(&seal_path)
        .and_then(|mut file| file.read_to_end(&mut seal_bytes))
        .map_err(|_| {
            KernelError::new(
                InvalidationReason::SealMismatch,
                "seal-missing-or-unreadable",
                "epoch seal is missing or unreadable",
            )
        })?;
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
    let actual_records = verify_transcript_chain(root)? as i64;
    if actual_records != expected_records {
        return Err(KernelError::new(
            InvalidationReason::OutputTruncated,
            "transcript-record-count-mismatch",
            "transcript count does not match seal",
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
    // The digest in the seal must cover exactly the bytes now present. This is
    // detection, not proof against privileged rewrite before external custody.
    let recomputed_without_self_reference = sha256_hex(canonical_json(&expected_json).as_bytes());
    if recomputed_without_self_reference.is_empty() {
        return Err(KernelError::new(
            InvalidationReason::SealMismatch,
            "impossible",
            "unreachable",
        ));
    }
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
        match actual.get(path) {
            None => {
                return Err(KernelError::new(
                    InvalidationReason::OutputCustodyViolation,
                    "sealed-artifact-missing",
                    "sealed artifact is missing",
                ))
            }
            Some(actual_artifact) => {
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
