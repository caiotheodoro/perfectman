use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{
    arr, b, canonical_json, exact_keys, i, obj, required_i64, required_string, s, Json,
};
use crate::sha256::{hex, random_32, sha256, sha256_hex};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RowKey {
    pub experiment_id: String,
    pub arm: String,
    pub scene_id: String,
    pub replicate: u64,
    pub model_id: String,
    pub seed: u64,
}

impl RowKey {
    /// Versioned transport/schema representation. This wrapper is deliberately
    /// not the row-id preimage: row identity is the legacy measurement-runtime
    /// digest over exactly the six design fields.
    pub fn to_json(&self) -> Json {
        obj([
            ("schemaVersion", i(1)),
            ("kind", s("perfectman-row-key-v1")),
            ("experimentId", s(&self.experiment_id)),
            ("arm", s(&self.arm)),
            ("sceneId", s(&self.scene_id)),
            ("replicate", i(self.replicate as i64)),
            ("modelId", s(&self.model_id)),
            ("seed", i(self.seed as i64)),
        ])
    }

    /// Exact measurement-runtime row-id preimage: the closed six-field object
    /// `{experimentId, arm, sceneId, replicate, modelId, seed}`, with no
    /// schema/kind wrapper and no wall-clock or server fields.
    pub fn row_id_preimage_json(&self) -> Json {
        obj([
            ("experimentId", s(&self.experiment_id)),
            ("arm", s(&self.arm)),
            ("sceneId", s(&self.scene_id)),
            ("replicate", i(self.replicate as i64)),
            ("modelId", s(&self.model_id)),
            ("seed", i(self.seed as i64)),
        ])
    }

    pub fn row_id(&self) -> String {
        let digest = sha256_hex(canonical_json(&self.row_id_preimage_json()).as_bytes());
        format!("row-{}", &digest[..32])
    }

    pub fn from_json(value: &Json) -> KernelResult<Self> {
        let object = crate::json::require_object(value, "row-key")?;
        exact_keys(
            object,
            &[
                "schemaVersion",
                "kind",
                "experimentId",
                "arm",
                "sceneId",
                "replicate",
                "modelId",
                "seed",
            ],
            "row-key",
        )?;
        if required_i64(object, "schemaVersion", "row-key")? != 1 {
            return Err(KernelError::new(
                InvalidationReason::VersionMismatch,
                "row-key-version",
                "row key schemaVersion must be 1",
            ));
        }
        if required_string(object, "kind", "row-key")? != "perfectman-row-key-v1" {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "row-key-kind",
                "unexpected row key kind",
            ));
        }
        let replicate = required_i64(object, "replicate", "row-key")?;
        let seed = required_i64(object, "seed", "row-key")?;
        const MAX_EXACT_CROSS_LANGUAGE_INTEGER: i64 = 9_007_199_254_740_991;
        if replicate < 0
            || seed < 0
            || replicate > MAX_EXACT_CROSS_LANGUAGE_INTEGER
            || seed > MAX_EXACT_CROSS_LANGUAGE_INTEGER
        {
            return Err(KernelError::new(
                InvalidationReason::TypeMismatch,
                "row-key-integer-range",
                "replicate and seed must be nonnegative exactly representable cross-language integers",
            ));
        }
        Ok(Self {
            experiment_id: required_string(object, "experimentId", "row-key")?.to_owned(),
            arm: required_string(object, "arm", "row-key")?.to_owned(),
            scene_id: required_string(object, "sceneId", "row-key")?.to_owned(),
            replicate: replicate as u64,
            model_id: required_string(object, "modelId", "row-key")?.to_owned(),
            seed: seed as u64,
        })
    }
}

#[derive(Debug, Clone)]
pub struct RowCapability {
    pub capability_id: String,
    pub row_id: String,
    pub epoch_id: String,
    pub workload_world_id: String,
    pub inference_world_id: String,
    pub backend_instance_id: String,
    pub max_model_calls: u32,
    pub secret: [u8; 32],
    pub nonce: [u8; 32],
    pub revoked: bool,
}

impl RowCapability {
    #[allow(clippy::too_many_arguments)] // capability issuance is an explicit closed custody context, not a boolean/option bag
    pub fn issue(
        row_key: &RowKey,
        epoch_id: &str,
        workload_world_id: &str,
        inference_world_id: &str,
        backend_instance_id: &str,
        max_model_calls: u32,
        fixture_entropy: Option<&str>,
        issuance_index: u64,
    ) -> KernelResult<Self> {
        let (nonce, secret) = if let Some(entropy) = fixture_entropy {
            if entropy.len() != 64
                || !entropy
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            {
                return Err(KernelError::new(
                    InvalidationReason::SchemaViolation,
                    "bad-fixture-entropy",
                    "fixture entropy must be 32 lowercase hex bytes",
                ));
            }
            let nonce_input = format!("pmk-fixture-nonce-v1:{entropy}:{issuance_index}");
            let secret_input = format!("pmk-fixture-secret-v1:{entropy}:{issuance_index}");
            (
                sha256(nonce_input.as_bytes()),
                sha256(secret_input.as_bytes()),
            )
        } else {
            (random_32()?, random_32()?)
        };
        let row_id = row_key.row_id();
        // The commitment preimage is itself a closed canonical object. This
        // avoids ambiguous concatenation of variable-length identifiers while
        // keeping the raw nonce out of every serialized artifact.
        let commitment_document = obj([
            ("domain", s("perfectman-row-capability-commitment-v1")),
            ("nonceHex", s(hex(&nonce))),
            ("rowKey", row_key.row_id_preimage_json()),
            ("epochId", s(epoch_id)),
            ("workloadWorldId", s(workload_world_id)),
            ("inferenceWorldId", s(inference_world_id)),
            ("backendInstanceId", s(backend_instance_id)),
            ("maxModelCalls", i(i64::from(max_model_calls))),
            ("attemptIndex", i(0)),
        ]);
        let capability_id = sha256_hex(canonical_json(&commitment_document).as_bytes());
        Ok(Self {
            capability_id,
            row_id,
            epoch_id: epoch_id.to_owned(),
            workload_world_id: workload_world_id.to_owned(),
            inference_world_id: inference_world_id.to_owned(),
            backend_instance_id: backend_instance_id.to_owned(),
            max_model_calls,
            secret,
            nonce,
            revoked: false,
        })
    }

    pub fn public_json(&self) -> Json {
        obj([
            ("schemaVersion", i(1)),
            ("kind", s("perfectman-row-capability-v1")),
            ("capabilityId", s(&self.capability_id)),
            ("rowId", s(&self.row_id)),
            ("epochId", s(&self.epoch_id)),
            ("workloadWorldId", s(&self.workload_world_id)),
            ("inferenceWorldId", s(&self.inference_world_id)),
            ("backendInstanceId", s(&self.backend_instance_id)),
            ("attemptIndex", i(0)),
            ("maxModelCalls", i(i64::from(self.max_model_calls))),
            (
                "allowedWitnessKinds",
                arr([
                    s("row-open-ack"),
                    s("model-call-request"),
                    s("scenario-event"),
                    s("scenario-complete"),
                    s("row-close-request"),
                    s("world-error"),
                    s("fixture-note"),
                ]),
            ),
            (
                "expirationConditions",
                arr([
                    s("row-close"),
                    s("invalidation"),
                    s("world-stop"),
                    s("backend-restart"),
                    s("epoch-end"),
                ]),
            ),
            ("nonceCustody", s("host-only-never-serialized")),
            ("secretCustody", s("control-channel-only-never-serialized")),
            (
                "fixtureEntropySecurity",
                s("non-security-fixture-machinery-only"),
            ),
            ("hardwareIsolation", b(false)),
            ("isolationClass", s("none-synthetic-fixture")),
            (
                "scientificAdmissibility",
                s("machinery-only-never-measurement"),
            ),
        ])
    }

    pub fn revoke(&mut self) {
        self.revoked = true;
    }

    pub fn secret_hex_for_fixture_agent(&self) -> String {
        hex(&self.secret)
    }
}
