use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{
    canonical_json, exact_keys, is_row_id, is_sha256_hex, required_i64, required_string, Json,
};
use crate::sha256::hmac_sha256_hex;
use std::collections::BTreeMap;

pub const WITNESS_FRAME_KIND: &str = "perfectman-witness-frame-v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WitnessKind {
    RowOpenAck,
    ModelCallRequest,
    ScenarioEvent,
    ScenarioComplete,
    RowCloseRequest,
    WorldError,
    FixtureNote,
}

impl WitnessKind {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "row-open-ack" => Self::RowOpenAck,
            "model-call-request" => Self::ModelCallRequest,
            "scenario-event" => Self::ScenarioEvent,
            "scenario-complete" => Self::ScenarioComplete,
            "row-close-request" => Self::RowCloseRequest,
            "world-error" => Self::WorldError,
            "fixture-note" => Self::FixtureNote,
            _ => return None,
        })
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RowOpenAck => "row-open-ack",
            Self::ModelCallRequest => "model-call-request",
            Self::ScenarioEvent => "scenario-event",
            Self::ScenarioComplete => "scenario-complete",
            Self::RowCloseRequest => "row-close-request",
            Self::WorldError => "world-error",
            Self::FixtureNote => "fixture-note",
        }
    }
}

#[derive(Debug, Clone)]
pub struct WitnessFrame {
    pub document: Json,
    pub epoch_id: String,
    pub world_id: String,
    pub stream_id: String,
    pub stream_kind: String,
    pub row_id: Option<String>,
    pub capability_id: Option<String>,
    pub stream_seq: u64,
    pub witness_kind: WitnessKind,
    pub client_request_id: Option<String>,
    pub payload: Json,
    pub auth_tag: String,
}

pub fn validate_witness_frame(document: Json) -> KernelResult<WitnessFrame> {
    // Version/kind preflight is intentionally before full schema validation:
    // the version determines which schema is authoritative, so attackers must
    // not be able to launder a v2/mixed-version frame into generic v1 schema
    // noise by making other fields invalid as well.
    if let Some(object) = document.as_object() {
        if object
            .get("schemaVersion")
            .and_then(Json::as_i64)
            .is_some_and(|v| v != 1)
        {
            return Err(KernelError::new(
                InvalidationReason::VersionMismatch,
                "witness-frame-version-preflight",
                "witness frame schemaVersion must be 1 before v1 schema selection",
            ));
        }
        if object
            .get("kind")
            .and_then(Json::as_str)
            .is_some_and(|kind| kind != WITNESS_FRAME_KIND)
        {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "witness-frame-kind-preflight",
                "witness frame kind mismatch before v1 schema selection",
            ));
        }
    }
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/witness-frame.schema.json"),
        &document,
    )?;
    let object = crate::json::require_object(&document, "witness-frame")?;
    exact_keys(
        object,
        &[
            "schemaVersion",
            "kind",
            "epochId",
            "worldId",
            "streamId",
            "streamKind",
            "rowId",
            "capabilityId",
            "streamSeq",
            "witnessKind",
            "clientRequestId",
            "payload",
            "authTag",
        ],
        "witness-frame",
    )?;
    if required_i64(object, "schemaVersion", "witness-frame")? != 1 {
        return Err(KernelError::new(
            InvalidationReason::VersionMismatch,
            "witness-frame-version",
            "witness frame schemaVersion must be 1",
        ));
    }
    if required_string(object, "kind", "witness-frame")? != WITNESS_FRAME_KIND {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "witness-frame-kind",
            "witness frame kind mismatch",
        ));
    }
    let stream_kind = required_string(object, "streamKind", "witness-frame")?.to_owned();
    if !matches!(
        stream_kind.as_str(),
        "workload-control" | "workload-events" | "model-mediation" | "fixture-control"
    ) {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "witness-stream-kind",
            "streamKind is outside the closed enum",
        ));
    }
    let witness_kind = WitnessKind::parse(required_string(object, "witnessKind", "witness-frame")?)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SchemaViolation,
                "witness-kind",
                "witnessKind is outside the closed enum",
            )
        })?;
    let row_id = nullable_string(object, "rowId", "witness-frame")?;
    if let Some(value) = &row_id {
        if !is_row_id(value) {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "witness-row-id-shape",
                "rowId is not row-[32 lowercase hex]",
            ));
        }
    }
    let capability_id = nullable_string(object, "capabilityId", "witness-frame")?;
    if capability_id
        .as_deref()
        .is_some_and(|value| !is_sha256_hex(value))
    {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "witness-capability-id-shape",
            "capabilityId is not lowercase sha256 hex",
        ));
    }
    let stream_seq = required_i64(object, "streamSeq", "witness-frame")?;
    if stream_seq < 1 {
        return Err(KernelError::new(
            InvalidationReason::WitnessOutOfOrder,
            "stream-seq-nonpositive",
            "streamSeq must be positive",
        ));
    }
    let client_request_id = nullable_string(object, "clientRequestId", "witness-frame")?;
    let payload = object.get("payload").cloned().ok_or_else(|| {
        KernelError::new(
            InvalidationReason::MissingField,
            "payload",
            "missing payload",
        )
    })?;
    validate_payload(witness_kind, &payload)?;
    let auth_tag = required_string(object, "authTag", "witness-frame")?.to_owned();
    if !is_sha256_hex(&auth_tag) {
        return Err(KernelError::new(
            InvalidationReason::WitnessAuthFailure,
            "auth-tag-shape",
            "authTag is not lowercase sha256 hex",
        ));
    }
    Ok(WitnessFrame {
        epoch_id: required_string(object, "epochId", "witness-frame")?.to_owned(),
        world_id: required_string(object, "worldId", "witness-frame")?.to_owned(),
        stream_id: required_string(object, "streamId", "witness-frame")?.to_owned(),
        stream_kind,
        row_id,
        capability_id,
        stream_seq: stream_seq as u64,
        witness_kind,
        client_request_id,
        payload,
        auth_tag,
        document,
    })
}

fn nullable_string(
    object: &BTreeMap<String, Json>,
    key: &str,
    what: &str,
) -> KernelResult<Option<String>> {
    match object.get(key) {
        Some(Json::Null) => Ok(None),
        Some(Json::String(value)) => Ok(Some(value.clone())),
        _ => Err(KernelError::new(
            InvalidationReason::TypeMismatch,
            format!("{what}-{key}"),
            "field must be an explicit string or null",
        )),
    }
}

fn validate_payload(kind: WitnessKind, payload: &Json) -> KernelResult<()> {
    let object = crate::json::require_object(payload, "witness-payload")?;
    match kind {
        WitnessKind::RowOpenAck => exact_keys(object, &[], "row-open-ack-payload"),
        WitnessKind::ScenarioEvent => {
            exact_keys(object, &["eventOrdinal"], "scenario-event-payload")?;
            if required_i64(object, "eventOrdinal", "scenario-event-payload")? < 1 {
                return Err(payload_type_error("scenario-event-ordinal"));
            }
            Ok(())
        }
        WitnessKind::ModelCallRequest => {
            exact_keys(
                object,
                &[
                    "servedModelId",
                    "inputDigest",
                    "maxOutputTokens",
                    "sampling",
                ],
                "model-call-request-payload",
            )?;
            if !is_sha256_hex(required_string(
                object,
                "inputDigest",
                "model-call-request-payload",
            )?) {
                return Err(payload_type_error("model-call-input-digest"));
            }
            if required_i64(object, "maxOutputTokens", "model-call-request-payload")? < 1 {
                return Err(payload_type_error("model-call-max-output"));
            }
            required_string(object, "servedModelId", "model-call-request-payload")?;
            let sampling = crate::json::require_object(
                object.get("sampling").unwrap_or(&Json::Null),
                "model-call-sampling",
            )?;
            exact_keys(
                sampling,
                &["temperatureMilli", "topPMilli"],
                "model-call-sampling",
            )?;
            for key in ["temperatureMilli", "topPMilli"] {
                let value = required_i64(sampling, key, "model-call-sampling")?;
                if !(0..=1000).contains(&value) {
                    return Err(payload_type_error("model-call-sampling-range"));
                }
            }
            Ok(())
        }
        WitnessKind::ScenarioComplete => {
            exact_keys(object, &["acceptedModelCalls"], "scenario-complete-payload")?;
            if required_i64(object, "acceptedModelCalls", "scenario-complete-payload")? < 0 {
                return Err(payload_type_error("scenario-complete-count"));
            }
            Ok(())
        }
        WitnessKind::RowCloseRequest => {
            exact_keys(
                object,
                &["scenarioComplete", "acceptedModelCalls"],
                "row-close-request-payload",
            )?;
            if object.get("scenarioComplete").and_then(Json::as_bool) != Some(true)
                || required_i64(object, "acceptedModelCalls", "row-close-request-payload")? < 0
            {
                return Err(payload_type_error("row-close-shape"));
            }
            Ok(())
        }
        WitnessKind::WorldError => {
            exact_keys(object, &["errorClass"], "world-error-payload")?;
            if !matches!(
                required_string(object, "errorClass", "world-error-payload")?,
                "boot-failure"
                    | "unexpected-exit"
                    | "agent-version-mismatch"
                    | "output-write-attempt"
                    | "network-route-attempt"
            ) {
                return Err(payload_type_error("world-error-class"));
            }
            Ok(())
        }
        WitnessKind::FixtureNote => {
            exact_keys(object, &["noteClass"], "fixture-note-payload")?;
            if !matches!(
                required_string(object, "noteClass", "fixture-note-payload")?,
                "machinery-control" | "synthetic-marker"
            ) {
                return Err(payload_type_error("fixture-note-class"));
            }
            Ok(())
        }
    }
}

fn payload_type_error(class: &'static str) -> KernelError {
    KernelError::new(
        InvalidationReason::TypeMismatch,
        class,
        "witness payload failed closed type validation",
    )
}

pub fn frame_without_auth_tag(document: &Json) -> KernelResult<Json> {
    let mut object = crate::json::require_object(document, "witness-frame")?.clone();
    if object.remove("authTag").is_none() {
        return Err(KernelError::new(
            InvalidationReason::MissingField,
            "auth-tag-missing",
            "authTag missing",
        ));
    }
    Ok(Json::Object(object))
}

pub fn compute_auth_tag(secret: &[u8; 32], document_without_tag: &Json) -> String {
    hmac_sha256_hex(secret, canonical_json(document_without_tag).as_bytes())
}

pub fn verify_auth_tag(secret: &[u8; 32], document: &Json, expected_tag: &str) -> KernelResult<()> {
    let without = frame_without_auth_tag(document)?;
    let actual = compute_auth_tag(secret, &without);
    if !constant_time_hex_eq(&actual, expected_tag) {
        return Err(KernelError::new(
            InvalidationReason::WitnessAuthFailure,
            "auth-tag-mismatch",
            "witness HMAC authentication failed",
        ));
    }
    Ok(())
}

fn constant_time_hex_eq(actual: &str, expected: &str) -> bool {
    let actual = actual.as_bytes();
    let expected = expected.as_bytes();
    if actual.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in actual.iter().zip(expected) {
        diff |= left ^ right;
    }
    diff == 0
}

pub fn encode_length_prefixed_frame(frame: &Json) -> Vec<u8> {
    let canonical = canonical_json(frame);
    let mut bytes = (canonical.len() as u32).to_be_bytes().to_vec();
    bytes.extend_from_slice(canonical.as_bytes());
    bytes
}

pub fn decode_length_prefixed_frame(bytes: &[u8], max_frame_bytes: usize) -> KernelResult<Vec<u8>> {
    if bytes.len() < 4 {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "truncated-frame-length",
            "witness frame missing length prefix",
        ));
    }
    let len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if len > max_frame_bytes || bytes.len().saturating_sub(4) != len {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "frame-length-mismatch",
            "witness frame length is truncated, concatenated, or oversized",
        ));
    }
    Ok(bytes[4..].to_vec())
}
