use perfectman_measurement_kernel::capability::capability_digest;
use perfectman_measurement_kernel::cpu::CpuLedger;
use perfectman_measurement_kernel::custody::{artifacts_json, collect_output_artifacts};
use perfectman_measurement_kernel::error::InvalidationReason;
use perfectman_measurement_kernel::fixture_epoch::{
    run_fixture_epoch, Expectation, FixtureEpochConfig,
};
use perfectman_measurement_kernel::inventory::{
    parse_inventory, validate_controlled_relative_path, verify_inventory_files,
};
use perfectman_measurement_kernel::json::{
    canonical_json, obj, parse_strict_json, parse_strict_jsonl, s, Json,
};
use perfectman_measurement_kernel::row::{RowCapability, RowKey};
use perfectman_measurement_kernel::schema::validate_embedded_schema;
use perfectman_measurement_kernel::seal::verify_epoch_output;
use perfectman_measurement_kernel::sha256::{hex, hmac_sha256_hex, sha256_hex};
use perfectman_measurement_kernel::witness::{
    compute_auth_tag, frame_without_auth_tag, validate_witness_frame,
};
use perfectman_measurement_kernel::world::{
    FirecrackerBackendStub, WorldBackend, WorldRole, WorldState,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);
const INPUT_BYTES: &[u8] = b"synthetic fixture machinery input; not a model, not evidence\n";
const WORKLOAD_IMAGE_BYTES: &[u8] =
    b"synthetic workload image fixture; no isolation; not evidence\n";
const INFERENCE_IMAGE_BYTES: &[u8] =
    b"synthetic inference image fixture; no isolation; not evidence\n";

fn unique_root(label: &str) -> PathBuf {
    let id = COUNTER.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("pmk303-{label}-{}-{id}", std::process::id()))
}

fn row_key_json(replicate: u64) -> String {
    format!(
        r#"{{"schemaVersion":1,"kind":"perfectman-row-key-v1","experimentId":"fixture-exp","arm":"fixture-arm","sceneId":"fixture-scene","replicate":{replicate},"modelId":"fixture-model","seed":0}}"#
    )
}

fn script_text_with_rows(
    row_count: usize,
    ops: &str,
    scientific_budget: u64,
    host_cap: u64,
) -> String {
    let rows = (0..row_count)
        .map(|index| {
            format!(
                r#"{{"rowKey": {}, "maxModelCalls": 6}}"#,
                row_key_json(index as u64)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{
  "schemaVersion": 1,
  "kind": "perfectman-fixture-epoch-script-v1",
  "scriptId": "matrix",
  "fixtureEntropy": "1111111111111111111111111111111111111111111111111111111111111111",
  "scientificCpuBudgetMicros": {scientific_budget},
  "hostProtectionCpuCapMicros": {host_cap},
  "hardwareIsolation": false,
  "isolationClass": "none-synthetic-fixture",
  "scientificAdmissibility": "machinery-only-never-measurement",
  "rows": [{rows}],
  "operations": [{ops}]
}}"#
    )
}

fn script_text(ops: &str) -> String {
    script_text_with_rows(1, ops, 1_000_000, 10_000_000)
}

fn write_case_text(label: &str, script: String) -> (PathBuf, FixtureEpochConfig) {
    let root = unique_root(label);
    fs::create_dir(&root).unwrap();
    fs::write(root.join("synthetic-input.bin"), INPUT_BYTES).unwrap();
    fs::write(root.join("workload-image.bin"), WORKLOAD_IMAGE_BYTES).unwrap();
    fs::write(root.join("inference-image.bin"), INFERENCE_IMAGE_BYTES).unwrap();
    let inventory = format!(
        r#"{{
  "schemaVersion": 1,
  "kind": "perfectman-artifact-inventory-v1",
  "inventoryId": "fixture-test-inventory",
  "createdAt": "2026-12-12T00:00:00.000Z",
  "timestampAuthority": "self_asserted_not_external",
  "externalPinAuthority": "absent",
  "entries": [
    {{"path":"inference-image.bin","role":"inference-image","sha256":"{}","bytes":{},"mode":420,"entryType":"regular-file","custodyClass":"fixture-generated","provenanceClass":"synthetic-fixture","build":null,"required":true}},
    {{"path":"synthetic-input.bin","role":"fixture-input","sha256":"{}","bytes":{},"mode":420,"entryType":"regular-file","custodyClass":"fixture-generated","provenanceClass":"synthetic-fixture","build":null,"required":true}},
    {{"path":"workload-image.bin","role":"workload-image","sha256":"{}","bytes":{},"mode":420,"entryType":"regular-file","custodyClass":"fixture-generated","provenanceClass":"synthetic-fixture","build":null,"required":true}}
  ],
  "limitations": ["local-inventory-not-external-proof"]
}}"#,
        sha256_hex(INFERENCE_IMAGE_BYTES),
        INFERENCE_IMAGE_BYTES.len(),
        sha256_hex(INPUT_BYTES),
        INPUT_BYTES.len(),
        sha256_hex(WORKLOAD_IMAGE_BYTES),
        WORKLOAD_IMAGE_BYTES.len()
    );
    let inventory_path = root.join("inventory.json");
    let script_path = root.join("script.json");
    fs::write(&inventory_path, inventory).unwrap();
    fs::write(&script_path, script).unwrap();
    let output_root = root.join("epoch-out");
    let config = FixtureEpochConfig {
        schema_dir: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("schema/v1"),
        inventory_path,
        script_path,
        output_root,
        backend: "fixture".to_owned(),
        expect: Expectation::Pass,
    };
    (root, config)
}

fn write_case(label: &str, ops: &str) -> (PathBuf, FixtureEpochConfig) {
    write_case_text(label, script_text(ops))
}

const VALID_OPS: &str = r#"{"op":"open-row","rowIndex":0},
{"op":"scenario-event","rowIndex":0,"eventOrdinal":1,"streamSeqOverride":null},
{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"close-row","rowIndex":0,"streamSeqOverride":null},
{"op":"finish"}"#;

fn run_ops(
    label: &str,
    ops: &str,
    expect: Expectation,
) -> (
    PathBuf,
    perfectman_measurement_kernel::fixture_epoch::FixtureEpochSummary,
) {
    let (root, mut config) = write_case(label, ops);
    config.expect = expect;
    let summary = run_fixture_epoch(&config).expect("fixture harness itself should complete");
    (root, summary)
}

fn attack_ops(attack: &str) -> String {
    format!(
        r#"{{"op":"open-row","rowIndex":0}},
{{"op":"scenario-event","rowIndex":0,"eventOrdinal":1,"streamSeqOverride":null}},
{attack}"#
    )
}

fn run_attack(label: &str, ops: String, reason: InvalidationReason) {
    let (_root, summary) = run_ops(label, &ops, Expectation::Attack(reason));
    assert_eq!(
        summary.observed_invalidation,
        Some(reason),
        "wrong typed invalidation"
    );
    assert!(
        summary.expectation_met,
        "exact attack expectation was not met"
    );
    assert_eq!(summary.seal_type, "fixture-attack-rejected");
    verify_epoch_output(&summary.output_root).expect("attack epoch seal must verify");
}

#[test]
fn row_id_matches_existing_measurement_runtime_vectors() {
    let vectors = [
        (
            ("exp", "engine", "scene", 0, "model", 0),
            "row-75130cbf970c4ecb9e2c8620cf501975",
        ),
        (
            (
                "exp5-replication-prefreeze-operational-pilot-v1",
                "engine",
                "hold_anxiety_otto_celso",
                0,
                "qwen15",
                12345,
            ),
            "row-50a2e6c4e50be332d154d76b064612d5",
        ),
        (
            ("x", "never-act", "z", 2, "llama1b", 9_007_199_254_740_991),
            "row-2c6a3bb4218ec43e8ec7aadb49f0a4ca",
        ),
    ];
    for ((experiment_id, arm, scene_id, replicate, model_id, seed), expected) in vectors {
        let key = RowKey {
            experiment_id: experiment_id.to_owned(),
            arm: arm.to_owned(),
            scene_id: scene_id.to_owned(),
            replicate,
            model_id: model_id.to_owned(),
            seed,
        };
        assert_eq!(key.row_id(), expected);
    }
}

#[test]
fn documented_fixture_preimage_derivations_match_implementation_and_readme() {
    let entropy = "1".repeat(64);
    let key = RowKey {
        experiment_id: "fixture-exp".to_owned(),
        arm: "fixture-arm".to_owned(),
        scene_id: "fixture-scene".to_owned(),
        replicate: 0,
        model_id: "fixture-model".to_owned(),
        seed: 0,
    };
    let capability = RowCapability::issue(
        &key,
        "epoch-test",
        "world-workload",
        "world-inference",
        "fixture-backend-instance-0",
        6,
        Some(&entropy),
        7,
    )
    .unwrap();
    assert_eq!(
        hex(&capability.nonce),
        "ace69752364adcc77f7cfb66a34f993238168e144660a8c682551f1dbefca72a"
    );
    assert_eq!(
        hex(&capability.secret),
        "e64c57f56786fdcf80ed72611eca9e0da9de6e0d9939d5d7aa00f8a689c5d3f0"
    );
    assert_eq!(
        hex(&capability.nonce),
        sha256_hex(format!("pmk-fixture-nonce-v1:{entropy}:7").as_bytes())
    );
    assert_eq!(
        hex(&capability.secret),
        sha256_hex(format!("pmk-fixture-secret-v1:{entropy}:7").as_bytes())
    );

    let commitment = obj([
        ("domain", s("perfectman-row-capability-commitment-v1")),
        ("nonceHex", s(hex(&capability.nonce))),
        ("rowKey", key.row_id_preimage_json()),
        ("epochId", s("epoch-test")),
        ("workloadWorldId", s("world-workload")),
        ("inferenceWorldId", s("world-inference")),
        ("backendInstanceId", s("fixture-backend-instance-0")),
        ("maxModelCalls", perfectman_measurement_kernel::json::i(6)),
        ("attemptIndex", perfectman_measurement_kernel::json::i(0)),
    ]);
    assert_eq!(
        canonical_json(&commitment),
        r#"{"attemptIndex":0,"backendInstanceId":"fixture-backend-instance-0","domain":"perfectman-row-capability-commitment-v1","epochId":"epoch-test","inferenceWorldId":"world-inference","maxModelCalls":6,"nonceHex":"ace69752364adcc77f7cfb66a34f993238168e144660a8c682551f1dbefca72a","rowKey":{"arm":"fixture-arm","experimentId":"fixture-exp","modelId":"fixture-model","replicate":0,"sceneId":"fixture-scene","seed":0},"workloadWorldId":"world-workload"}"#
    );
    assert_eq!(
        capability.capability_id,
        "ae75951329acdfb830adaf15fb00565668f0a5e5212bf8a5acb9bf34216f78b4"
    );
    assert_eq!(
        capability.capability_id,
        sha256_hex(canonical_json(&commitment).as_bytes())
    );

    let frame_without_tag = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("epoch-test")),
        ("worldId", s("world-workload")),
        ("streamId", s("world-workload:workload-events")),
        ("streamKind", s("workload-events")),
        ("rowId", s("row-x")),
        (
            "capabilityId",
            s("0000000000000000000000000000000000000000000000000000000000000000"),
        ),
        ("streamSeq", perfectman_measurement_kernel::json::i(1)),
        ("witnessKind", s("fixture-note")),
        ("clientRequestId", Json::Null),
        ("payload", obj([("noteClass", s("machinery-control"))])),
    ]);
    let mut full_object = json_object_mut(&mut frame_without_tag.clone()).clone();
    full_object.insert("authTag".to_owned(), s("0".repeat(64)));
    let full_frame = Json::Object(full_object);
    let stripped = frame_without_auth_tag(&full_frame).unwrap();
    assert_eq!(
        canonical_json(&stripped),
        canonical_json(&frame_without_tag)
    );
    let expected_message = canonical_json(&frame_without_tag);
    assert_eq!(
        expected_message,
        r#"{"capabilityId":"0000000000000000000000000000000000000000000000000000000000000000","clientRequestId":null,"epochId":"epoch-test","kind":"perfectman-witness-frame-v1","payload":{"noteClass":"machinery-control"},"rowId":"row-x","schemaVersion":1,"streamId":"world-workload:workload-events","streamKind":"workload-events","streamSeq":1,"witnessKind":"fixture-note","worldId":"world-workload"}"#
    );
    assert_eq!(
        compute_auth_tag(&capability.secret, &stripped),
        "46186ba964045ee3fe8633e79b2274a02503d1366963d72095e711f51ebe2b6a"
    );
    assert_eq!(
        compute_auth_tag(&capability.secret, &stripped),
        hmac_sha256_hex(&capability.secret, expected_message.as_bytes())
    );

    let readme =
        fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("README.md")).unwrap();
    for required_contract_text in [
        "pmk-fixture-nonce-v1:{entropy}:{issuance_index}",
        "pmk-fixture-secret-v1:{entropy}:{issuance_index}",
        "perfectman-row-capability-commitment-v1",
        "canonical JSON of the complete witness frame object after removing only the top-level `authTag` key",
        "one valid `scenario-event` witness frame charges exactly 25 microseconds",
        "`1000+n` microseconds",
    ] {
        assert!(
            readme.contains(required_contract_text),
            "README lacks exact contract documentation: {required_contract_text}"
        );
    }

    let (_root, summary) = run_ops("fixture-secret-custody-scan", VALID_OPS, Expectation::Pass);
    let nonce_hex = sha256_hex(format!("pmk-fixture-nonce-v1:{entropy}:1").as_bytes());
    let secret_hex = sha256_hex(format!("pmk-fixture-secret-v1:{entropy}:1").as_bytes());
    fn scan_no_secret_hex(path: &Path, nonce_hex: &str, secret_hex: &str) {
        for entry in fs::read_dir(path).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                scan_no_secret_hex(&path, nonce_hex, secret_hex);
            } else {
                let bytes = fs::read(&path).unwrap();
                assert!(
                    !bytes
                        .windows(nonce_hex.len())
                        .any(|window| window == nonce_hex.as_bytes()),
                    "raw fixture nonce hex leaked into {}",
                    path.display()
                );
                assert!(
                    !bytes
                        .windows(secret_hex.len())
                        .any(|window| window == secret_hex.as_bytes()),
                    "raw fixture secret hex leaked into {}",
                    path.display()
                );
            }
        }
    }
    scan_no_secret_hex(&summary.output_root, &nonce_hex, &secret_hex);
}

#[test]
fn strict_json_rejects_duplicate_nested_keys_and_non_integer_numbers() {
    let duplicate = br#"{"outer":{"x":1,"x":2}}"#;
    let error = parse_strict_json(duplicate).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::DuplicateJsonKey);
    for non_integer_lexeme in [
        br#"{"x":1.5}"#.as_slice(),
        br#"{"x":1.0}"#.as_slice(),
        br#"{"x":1e0}"#.as_slice(),
    ] {
        assert_eq!(
            parse_strict_json(non_integer_lexeme).unwrap_err().reason,
            InvalidationReason::TypeMismatch
        );
    }
    let overflow = br#"{"x":9223372036854775808}"#;
    assert_eq!(
        parse_strict_json(overflow).unwrap_err().reason,
        InvalidationReason::TypeMismatch
    );
}

#[test]
fn standard_composition_keywords_have_exact_boolean_semantics() {
    let one_of = r#"{"oneOf":[{"type":"string"},{"minLength":1}]}"#;
    let error = validate_embedded_schema(one_of, &s("x")).unwrap_err();
    assert_eq!(error.detail_class, "schema:oneOf-multiple-matched");
    let disjoint_one_of = r#"{"oneOf":[{"const":"a"},{"const":"b"}]}"#;
    validate_embedded_schema(disjoint_one_of, &s("a")).unwrap();
    let error = validate_embedded_schema(disjoint_one_of, &s("c")).unwrap_err();
    assert_eq!(error.detail_class, "schema:oneOf-zero-matched");

    let not_schema = r#"{"not":{"const":"forbidden"}}"#;
    validate_embedded_schema(not_schema, &s("allowed")).unwrap();
    assert_eq!(
        validate_embedded_schema(not_schema, &s("forbidden"))
            .unwrap_err()
            .detail_class,
        "schema:not-matched"
    );
    let unique_schema = r#"{"type":"array","uniqueItems":true}"#;
    let unique_values = parse_strict_json(br#"["a","b"]"#).unwrap();
    let duplicate_values = parse_strict_json(br#"["a","a"]"#).unwrap();
    validate_embedded_schema(unique_schema, &unique_values).unwrap();
    assert_eq!(
        validate_embedded_schema(unique_schema, &duplicate_values)
            .unwrap_err()
            .detail_class,
        "schema:unique-items-duplicate"
    );

    let conditional = r#"{"if":{"required":["kind"],"properties":{"kind":{"const":"a"}}},"then":{"required":["x"]},"else":{"required":["y"]}}"#;
    let valid_then = parse_strict_json(br#"{"kind":"a","x":1}"#).unwrap();
    let valid_else = parse_strict_json(br#"{"kind":"b","y":1}"#).unwrap();
    let invalid_then = parse_strict_json(br#"{"kind":"a"}"#).unwrap();
    let invalid_else = parse_strict_json(br#"{"kind":"b"}"#).unwrap();
    validate_embedded_schema(conditional, &valid_then).unwrap();
    validate_embedded_schema(conditional, &valid_else).unwrap();
    assert!(validate_embedded_schema(conditional, &invalid_then).is_err());
    assert!(validate_embedded_schema(conditional, &invalid_else).is_err());

    let common =
        parse_strict_json(include_str!("../schema/v1/common.schema.json").as_bytes()).unwrap();
    let timestamp_pattern = common.as_object().unwrap()["properties"]
        .as_object()
        .unwrap()["canonicalTimestamp"]
        .as_object()
        .unwrap()["pattern"]
        .as_str()
        .unwrap();
    let timestamp_schema = canonical_json(&obj([
        ("type", s("string")),
        ("pattern", s(timestamp_pattern)),
    ]));
    for valid in [
        "0001-01-01T00:00:00.000Z",
        "2024-02-29T23:59:59.999Z",
        "2000-02-29T00:00:00.000Z",
    ] {
        validate_embedded_schema(&timestamp_schema, &s(valid)).unwrap();
    }
    for invalid in [
        "2026-99-99T99:99:99.999Z",
        "2023-02-29T00:00:00.000Z",
        "1900-02-29T00:00:00.000Z",
        "0000-01-01T00:00:00.000Z",
        "2024-01-01T00:00:60.000Z",
    ] {
        assert!(validate_embedded_schema(&timestamp_schema, &s(invalid)).is_err());
    }
}

#[test]
fn schema_and_rust_witness_validation_agree_on_positive_and_foreign_field() {
    let valid = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("epoch-000000000000000000000000")),
        ("worldId", s("world-test")),
        ("streamId", s("world-test:workload-events")),
        ("streamKind", s("workload-events")),
        ("rowId", s("row-75130cbf970c4ecb9e2c8620cf501975")),
        ("capabilityId", s("0".repeat(64))),
        ("streamSeq", perfectman_measurement_kernel::json::i(1)),
        ("witnessKind", s("row-open-ack")),
        ("clientRequestId", s("client-1")),
        ("payload", Json::Object(Default::default())),
        ("authTag", s("0".repeat(64))),
    ]);
    validate_embedded_schema(
        include_str!("../schema/v1/witness-frame.schema.json"),
        &valid,
    )
    .unwrap();
    validate_witness_frame(valid.clone()).unwrap();
    let mut object = valid.as_object().unwrap().clone();
    object.insert("foreign".to_owned(), Json::Null);
    let invalid = Json::Object(object);
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/witness-frame.schema.json"),
        &invalid
    )
    .is_err());
    assert!(validate_witness_frame(invalid).is_err());
}

#[test]
fn inventory_digest_is_stable_across_operational_metadata() {
    let entry = r#"{"path":"synthetic-input.bin","role":"fixture-input","sha256":"3d6e6ea8e3026ea13aee4fcaa262977281a2670250f93584cf0574837d1422c9","bytes":61,"mode":420,"entryType":"regular-file","custodyClass":"fixture-generated","provenanceClass":"synthetic-fixture","build":null,"required":true}"#;
    let make = |id: &str, time: &str| {
        format!(
            r#"{{"schemaVersion":1,"kind":"perfectman-artifact-inventory-v1","inventoryId":"{id}","createdAt":"{time}","timestampAuthority":"self_asserted_not_external","externalPinAuthority":"absent","entries":[{entry}],"limitations":["local-inventory-not-external-proof"]}}"#
        )
    };
    let one = parse_inventory(
        parse_strict_json(make("one", "2026-12-12T00:00:00.000Z").as_bytes()).unwrap(),
    )
    .unwrap();
    let two = parse_inventory(
        parse_strict_json(make("two", "2026-12-12T00:00:01.000Z").as_bytes()).unwrap(),
    )
    .unwrap();
    assert_eq!(one.digest, two.digest);
}

#[test]
fn inventory_path_and_mutation_attacks_fail_closed() {
    let (root, config) = write_case("inventory", VALID_OPS);
    let bytes = fs::read(&config.inventory_path).unwrap();
    let inventory = parse_inventory(parse_strict_json(&bytes).unwrap()).unwrap();
    verify_inventory_files(&inventory, &root).unwrap();
    fs::write(root.join("synthetic-input.bin"), b"mutated").unwrap();
    let error = verify_inventory_files(&inventory, &root).unwrap_err();
    assert!(matches!(
        error.reason,
        InvalidationReason::InventoryMismatch | InvalidationReason::ImageMutation
    ));
}

#[test]
fn positive_fixture_epoch_seals_and_verifies() {
    let (_root, summary) = run_ops("positive", VALID_OPS, Expectation::Pass);
    assert!(summary.expectation_met);
    assert_eq!(summary.seal_type, "fixture-pass");
    verify_epoch_output(&summary.output_root).unwrap();
    let report = fs::read_to_string(
        summary
            .output_root
            .join("control/fixture-epoch-report.json"),
    )
    .unwrap();
    assert!(report.contains("machinery-only-never-measurement"));
    assert!(report.contains("none-synthetic-fixture"));
    let lifecycle =
        fs::read_to_string(summary.output_root.join("lifecycle/world-events.jsonl")).unwrap();
    assert_eq!(lifecycle.matches("\"toState\":\"sealed\"").count(), 2);
    let world_specs =
        fs::read_to_string(summary.output_root.join("control/world-specs.jsonl")).unwrap();
    assert!(world_specs.contains(
        "\"inputBundleDigests\":[\"3d6e6ea8e3026ea13aee4fcaa262977281a2670250f93584cf0574837d1422c9\"]"
    ));
}

#[test]
fn witness_replay_gap_and_auth_attacks_are_exactly_typed() {
    run_attack(
        "replay",
        attack_ops(r#"{"op":"replay-last-frame"}"#),
        InvalidationReason::WitnessReplay,
    );
    run_attack(
        "gap",
        attack_ops(
            r#"{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":99,"authTagMutation":false}"#,
        ),
        InvalidationReason::WitnessGap,
    );
    run_attack(
        "auth",
        attack_ops(
            r#"{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":true}"#,
        ),
        InvalidationReason::WitnessAuthFailure,
    );
}

#[test]
fn witness_over_six_calls_is_invalid_before_inference() {
    let mut ops = String::from(r#"{"op":"open-row","rowIndex":0}"#);
    for ordinal in 1..=7 {
        ops.push_str(&format!(
            r#",{{"op":"model-call","rowIndex":0,"inputOrdinal":{ordinal},"streamSeqOverride":null,"authTagMutation":false}}"#
        ));
    }
    run_attack("over-six", ops, InvalidationReason::WitnessOverMaxCalls);
}

#[test]
fn schema_version_missing_foreign_and_duplicate_key_injected_frames_fail() {
    let inject = |raw: &str| {
        let canonical_wire = parse_strict_json(raw.as_bytes())
            .map(|value| canonical_json(&value))
            .unwrap_or_else(|_| raw.to_owned());
        format!(
            r#"{{"op":"open-row","rowIndex":0}},{{"op":"inject-raw-frame","rawJson":{}}}"#,
            canonical_json(&Json::String(canonical_wire))
        )
    };
    run_attack(
        "raw-version",
        inject(
            r#"{"schemaVersion":2,"kind":"perfectman-witness-frame-v1","epochId":"e","worldId":"w","streamId":"s","streamKind":"workload-events","rowId":null,"capabilityId":null,"streamSeq":1,"witnessKind":"fixture-note","clientRequestId":null,"payload":{"noteClass":"machinery-control"},"authTag":"0000000000000000000000000000000000000000000000000000000000000000"}"#,
        ),
        InvalidationReason::VersionMismatch,
    );
    run_attack(
        "raw-duplicate",
        inject(r#"{"schemaVersion":1,"schemaVersion":1}"#),
        InvalidationReason::DuplicateJsonKey,
    );
}

#[test]
fn cpu_unavailable_and_regressing_counters_are_exactly_typed() {
    let prefix = r#"{"op":"open-row","rowIndex":0},
{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},"#;
    run_attack(
        "cpu-regress",
        format!(r#"{prefix}{{"op":"cpu-regress"}}"#),
        InvalidationReason::CpuCounterRegressed,
    );
    run_attack(
        "cpu-unavailable",
        format!(r#"{prefix}{{"op":"cpu-unavailable"}}"#),
        InvalidationReason::CpuCounterUnavailable,
    );

    let mut ledger = CpuLedger::fixture(None, None);
    ledger.observe_fixture_inference_counter(100).unwrap();
    assert_eq!(
        ledger
            .observe_fixture_inference_counter(99)
            .unwrap_err()
            .reason,
        InvalidationReason::CpuCounterRegressed
    );
    ledger.set_unavailable();
    assert_eq!(
        ledger
            .observe_fixture_workload_counter(100)
            .unwrap_err()
            .reason,
        InvalidationReason::CpuCounterUnavailable
    );
}

#[test]
fn output_replacement_truncation_and_extra_artifacts_are_detected() {
    let (_root, summary) = run_ops("tamper-replacement", VALID_OPS, Expectation::Pass);
    let report_path = summary
        .output_root
        .join("control/fixture-epoch-report.json");
    let original_len = fs::read(&report_path).unwrap().len();
    fs::write(&report_path, vec![b'x'; original_len]).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputReplaced
    );

    let (_root, summary) = run_ops("tamper-truncation", VALID_OPS, Expectation::Pass);
    let transcript = summary.output_root.join("transcript/host-witness.jsonl");
    let bytes = fs::read(&transcript).unwrap();
    fs::write(&transcript, &bytes[..bytes.len() / 2]).unwrap();
    assert!(matches!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputTruncated | InvalidationReason::OutputReplaced
    ));

    let (_root, summary) = run_ops("tamper-extra", VALID_OPS, Expectation::Pass);
    fs::write(summary.output_root.join("control/extra.bin"), b"extra").unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputCustodyViolation
    );

    let (_root, summary) = run_ops("tamper-empty-dir", VALID_OPS, Expectation::Pass);
    fs::create_dir(summary.output_root.join("control/empty-extra")).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputCustodyViolation
    );

    let (_root, summary) = run_ops("tamper-remove-empty-dir", VALID_OPS, Expectation::Pass);
    fs::remove_dir(summary.output_root.join("invalidation")).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputCustodyViolation
    );
}

#[test]
fn strict_json_rejects_excessive_nesting_without_crashing() {
    let nested = format!("{}{}", "[".repeat(512), "]".repeat(512));
    let error = parse_strict_json(nested.as_bytes()).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::SchemaViolation);
    assert_eq!(error.detail_class, "maximum-json-depth-exceeded");
}

#[test]
fn same_row_identity_cannot_reopen_after_close() {
    let ops = format!(
        "{},{}",
        single_row_ops(0),
        r#"{"op":"open-row","rowIndex":0}"#
    );
    run_attack("row-reopen", ops, InvalidationReason::CapabilityReplay);
}

#[test]
fn missing_finish_and_incomplete_declared_rows_are_not_valid() {
    run_attack(
        "missing-finish",
        single_row_ops(0),
        InvalidationReason::WitnessCountMismatch,
    );

    let incomplete_ops = format!("{},{{\"op\":\"finish\"}}", single_row_ops(0));
    let script = script_text_with_rows(2, &incomplete_ops, 1_000_000, 10_000_000);
    let (_root, mut config) = write_case_text("finish-rows-incomplete", script);
    config.expect = Expectation::Attack(InvalidationReason::WitnessCountMismatch);
    let summary = run_fixture_epoch(&config).expect("incomplete fixture should seal invalidation");
    assert_eq!(
        summary.observed_invalidation,
        Some(InvalidationReason::WitnessCountMismatch)
    );
    assert!(summary.expectation_met);
}

#[test]
fn fixture_requires_exactly_one_inventory_entry_for_each_world_image_role() {
    let (_root, config) = write_case("missing-image-role", VALID_OPS);
    let inventory = fs::read_to_string(&config.inventory_path).unwrap();
    let without_inference = inventory.replacen(
        "    {\"path\":\"inference-image.bin\",\"role\":\"inference-image\",\"sha256\":\"eeb71181bb71ff907601117a0723cc6b501dbdd1cf1670e1c35c7dc0e7dbb778\",\"bytes\":62,\"mode\":420,\"entryType\":\"regular-file\",\"custodyClass\":\"fixture-generated\",\"provenanceClass\":\"synthetic-fixture\",\"build\":null,\"required\":true},\n",
        "",
        1,
    );
    assert_ne!(inventory, without_inference);
    fs::write(&config.inventory_path, without_inference).unwrap();
    let error = run_fixture_epoch(&config).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::InventoryMismatch);
    assert!(
        !config.output_root.exists(),
        "late input-role validation must not leave partial unsealed output custody"
    );
}

#[test]
fn closed_world_reuse_is_typed_as_world_reuse() {
    let mut backend = perfectman_measurement_kernel::world::FixtureBackend::default();
    let mut world = backend
        .create_world(
            "epoch-000000000000000000000000",
            WorldRole::Workload,
            1,
            "image",
            &"0".repeat(64),
        )
        .unwrap();
    world.state = WorldState::RowClosed;
    assert_eq!(
        world.transition(WorldState::RowOpen).unwrap_err().reason,
        InvalidationReason::WorldReuseAttempt
    );
}

#[test]
fn firecracker_backend_is_fail_closed_and_fixture_not_isolation() {
    let error = FirecrackerBackendStub
        .create_world("epoch", WorldRole::Workload, 1, "image", &"0".repeat(64))
        .unwrap_err();
    assert_eq!(
        error.reason,
        InvalidationReason::BackendIsolationUnavailable
    );
}

fn single_row_ops(row_index: usize) -> String {
    format!(
        r#"{{"op":"open-row","rowIndex":{row_index}}},
{{"op":"model-call","rowIndex":{row_index},"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false}},
{{"op":"scenario-complete","rowIndex":{row_index},"streamSeqOverride":null}},
{{"op":"close-row","rowIndex":{row_index},"streamSeqOverride":null}}"#
    )
}

#[test]
fn scientific_cpu_is_cumulative_row_start_threshold_and_host_cap_is_independent() {
    let two_row_ops = format!("{},{}", single_row_ops(0), single_row_ops(1));

    // One accepted call in row 0 costs 1001 fixture microseconds. A budget of
    // 1002 is not exhausted at the next row-start check, so row 1 may start;
    // overrun inside an already open row does not truncate that row.
    let pass_script = script_text_with_rows(
        2,
        &format!("{two_row_ops},{{\"op\":\"finish\"}}"),
        1002,
        10_000,
    );
    let (_root, mut config) = write_case_text("cpu-row-threshold-pass", pass_script);
    config.expect = Expectation::Pass;
    let summary = run_fixture_epoch(&config).expect("two-row fixture should complete");
    assert!(summary.expectation_met);

    // Equality is exhaustion: after row 0 reaches exactly 1001, no new row may
    // start. This is cumulative epoch/model scientific accounting; row-start
    // names the enforcement point, never a per-row reset.
    let equality_ops = format!(
        "{},{}",
        single_row_ops(0),
        r#"{"op":"open-row","rowIndex":1}"#
    );
    let equality_script = script_text_with_rows(2, &equality_ops, 1001, 10_000);
    let (_root, mut config) = write_case_text("cpu-scientific-equality", equality_script);
    config.expect = Expectation::Attack(InvalidationReason::ScientificCpuCapExhaustedIncomplete);
    let summary =
        run_fixture_epoch(&config).expect("scientific-cap fixture should seal invalidation");
    assert_eq!(
        summary.observed_invalidation,
        Some(InvalidationReason::ScientificCpuCapExhaustedIncomplete)
    );
    assert!(summary.expectation_met);

    // The hard host-protection cap is independent operational safety accounting:
    // with scientific budget still available, the separate host-protection cost
    // account (resource delta plus one synthetic mediation microsecond per
    // observation) reaching its cap invalidates as host-protection, not
    // scientific exhaustion. Two 1001-microsecond calls each cost 1002 in that
    // account, so exact equality is 2004.
    let cap_ops = format!(
        "{},{}",
        single_row_ops(0),
        r#"{"op":"open-row","rowIndex":1},
{"op":"model-call","rowIndex":1,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false}"#
    );
    let cap_script = script_text_with_rows(2, &cap_ops, 1_000_000, 2004);
    let (_root, mut config) = write_case_text("cpu-host-cap", cap_script);
    config.expect = Expectation::Attack(InvalidationReason::HostProtectionCpuCapReached);
    let summary = run_fixture_epoch(&config).expect("host-cap fixture should seal invalidation");
    assert_eq!(
        summary.observed_invalidation,
        Some(InvalidationReason::HostProtectionCpuCapReached)
    );
    assert!(summary.expectation_met);
}

#[test]
fn inventory_explicit_path_hardlink_and_symlink_attacks_are_typed() {
    for path in [
        "/absolute",
        "../escape",
        "a/../b",
        "back\\slash",
        "",
        "nonascii-é",
    ] {
        assert_eq!(
            validate_controlled_relative_path(path).unwrap_err().reason,
            InvalidationReason::InventoryPathAttack,
            "path attack was accepted: {path:?}"
        );
    }

    let (root, config) = write_case("inventory-hardlink", VALID_OPS);
    let inventory =
        parse_inventory(parse_strict_json(&fs::read(&config.inventory_path).unwrap()).unwrap())
            .unwrap();
    fs::hard_link(
        root.join("synthetic-input.bin"),
        root.join("hardlink-copy.bin"),
    )
    .unwrap();
    assert_eq!(
        verify_inventory_files(&inventory, &root)
            .unwrap_err()
            .reason,
        InvalidationReason::InventoryHardlinkCustody
    );

    #[cfg(unix)]
    {
        let (root, config) = write_case("inventory-symlink", VALID_OPS);
        let inventory =
            parse_inventory(parse_strict_json(&fs::read(&config.inventory_path).unwrap()).unwrap())
                .unwrap();
        fs::rename(
            root.join("synthetic-input.bin"),
            root.join("real-input.bin"),
        )
        .unwrap();
        std::os::unix::fs::symlink(
            root.join("real-input.bin"),
            root.join("synthetic-input.bin"),
        )
        .unwrap();
        assert_eq!(
            verify_inventory_files(&inventory, &root)
                .unwrap_err()
                .reason,
            InvalidationReason::InventoryNonregularEntry
        );
    }
}

#[test]
fn duplicate_scenario_complete_is_replay_not_a_valid_completion() {
    let ops = attack_ops(
        r#"{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null}"#,
    );
    run_attack(
        "duplicate-scenario-complete",
        ops,
        InvalidationReason::WitnessReplay,
    );
}

#[test]
fn replaying_a_row_witness_after_close_is_capability_after_close() {
    let ops = r#"{"op":"open-row","rowIndex":0},
{"op":"scenario-event","rowIndex":0,"eventOrdinal":1,"streamSeqOverride":null},
{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"close-row","rowIndex":0,"streamSeqOverride":null},
{"op":"replay-last-frame"}"#
        .to_owned();
    run_attack(
        "replay-after-close",
        ops,
        InvalidationReason::CapabilityAfterClose,
    );
}

#[test]
fn witness_out_of_order_differs_from_exact_replay() {
    run_attack(
        "out-of-order",
        attack_ops(
            r#"{"op":"scenario-event","rowIndex":0,"eventOrdinal":2,"streamSeqOverride":1}"#,
        ),
        InvalidationReason::WitnessOutOfOrder,
    );
}

#[test]
fn schema_missing_and_foreign_key_injected_frames_fail_closed() {
    let inject = |raw: &str| {
        format!(
            r#"{{"op":"open-row","rowIndex":0}},{{"op":"inject-raw-frame","rawJson":{}}}"#,
            canonical_json(&Json::String(raw.to_owned()))
        )
    };
    run_attack(
        "raw-missing-field",
        inject(r#"{"schemaVersion":1,"kind":"perfectman-witness-frame-v1"}"#),
        InvalidationReason::SchemaViolation,
    );
    run_attack(
        "raw-foreign-field",
        inject(
            r#"{"schemaVersion":1,"kind":"perfectman-witness-frame-v1","epochId":"e","worldId":"w","streamId":"s","streamKind":"workload-events","rowId":null,"capabilityId":null,"streamSeq":1,"witnessKind":"fixture-note","clientRequestId":null,"payload":{"noteClass":"machinery-control"},"authTag":"0000000000000000000000000000000000000000000000000000000000000000","foreign":true}"#,
        ),
        InvalidationReason::SchemaViolation,
    );
}

#[test]
fn malformed_or_edited_seal_is_detected_as_seal_mismatch() {
    let (_root, summary) = run_ops("seal-tamper", VALID_OPS, Expectation::Pass);
    let seal_path = summary.output_root.join("seal/epoch-seal.json");
    let seal = fs::read_to_string(&seal_path).unwrap();
    let edited = seal.replacen("\"final\":true", "\"final\":false", 1);
    assert_ne!(seal, edited);
    fs::write(&seal_path, edited.clone()).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::SealMismatch
    );

    let (_root, summary) = run_ops("seal-tip-tamper", VALID_OPS, Expectation::Pass);
    let seal_path = summary.output_root.join("seal/epoch-seal.json");
    let seal = fs::read_to_string(&seal_path).unwrap();
    let marker = "\"tipSha256\":\"";
    let position = seal.find(marker).unwrap() + marker.len();
    let mut edited = seal.clone();
    let replacement = if edited.as_bytes()[position] == b'0' {
        "1"
    } else {
        "0"
    };
    edited.replace_range(position..position + 1, replacement);
    assert_ne!(seal, edited);
    fs::write(&seal_path, edited).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::SealMismatch
    );
}

#[cfg(unix)]
#[test]
fn output_chmod_only_evasion_is_detected() {
    use std::os::unix::fs::PermissionsExt;
    let (_root, summary) = run_ops("tamper-chmod", VALID_OPS, Expectation::Pass);
    let report = summary
        .output_root
        .join("control/fixture-epoch-report.json");
    let mut permissions = fs::metadata(&report).unwrap().permissions();
    permissions.set_mode(0o644);
    fs::set_permissions(&report, permissions).unwrap();
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::OutputCustodyViolation);
    assert_eq!(error.detail_class, "sealed-artifact-mode-mismatch");
}

#[cfg(unix)]
#[test]
fn output_root_chmod_only_mutation_is_typed() {
    use std::os::unix::fs::PermissionsExt;
    let (_root, summary) = run_ops("tamper-root-chmod", VALID_OPS, Expectation::Pass);
    let mut permissions = fs::metadata(&summary.output_root).unwrap().permissions();
    permissions.set_mode(0o777);
    fs::set_permissions(&summary.output_root, permissions).unwrap();
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::OutputCustodyViolation);
    assert_eq!(error.detail_class, "sealed-output-root-mode-mismatch");
}

#[cfg(unix)]
#[test]
fn symlinked_inventory_input_root_and_nested_parent_fail_closed() {
    use std::os::unix::fs::symlink;

    let (_root, config) = write_case("input-root-symlink", VALID_OPS);
    let real = unique_root("input-root-real");
    fs::create_dir(&real).unwrap();
    for name in [
        "inventory.json",
        "script.json",
        "synthetic-input.bin",
        "workload-image.bin",
        "inference-image.bin",
    ] {
        fs::copy(
            config.inventory_path.parent().unwrap().join(name),
            real.join(name),
        )
        .unwrap();
    }
    let link = unique_root("input-root-link");
    symlink(&real, &link).unwrap();
    let mut symlinked = config.clone();
    symlinked.inventory_path = link.join("inventory.json");
    symlinked.script_path = link.join("script.json");
    symlinked.output_root = unique_root("input-root-symlink-output");
    let error = run_fixture_epoch(&symlinked).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::InventoryPathAttack);
    assert_eq!(error.detail_class, "input-root-symlink-rejected");
    assert!(!symlinked.output_root.exists());

    // A nested parent symlink beneath an otherwise real controlled root is
    // likewise rejected before the controlled final file open.
    let nested = _root.join("nested");
    let outside = unique_root("nested-parent-outside");
    fs::create_dir(&outside).unwrap();
    fs::copy(
        _root.join("synthetic-input.bin"),
        outside.join("synthetic-input.bin"),
    )
    .unwrap();
    symlink(&outside, &nested).unwrap();
    let mut inventory = parse_strict_json(&fs::read(&config.inventory_path).unwrap()).unwrap();
    let inventory_object = json_object_mut(&mut inventory);
    let entries = match inventory_object.get_mut("entries") {
        Some(Json::Array(entries)) => entries,
        _ => panic!("entries must be array"),
    };
    for entry in entries {
        let entry = json_object_mut(entry);
        if entry.get("path").and_then(Json::as_str) == Some("synthetic-input.bin") {
            entry.insert("path".to_owned(), s("nested/synthetic-input.bin"));
        }
    }
    let inventory = parse_inventory(inventory).unwrap();
    let error = verify_inventory_files(&inventory, &_root).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::InventoryPathAttack);
    assert_eq!(error.detail_class, "parent-not-real-directory");
}

#[test]
fn fixture_cannot_claim_isolation_or_measurement_admissibility() {
    let (_root, config) = write_case("fixture-isolation-claim", VALID_OPS);
    let script = fs::read_to_string(&config.script_path).unwrap();
    fs::write(
        &config.script_path,
        script.replacen(
            "\"hardwareIsolation\": false",
            "\"hardwareIsolation\": true",
            1,
        ),
    )
    .unwrap();
    assert_eq!(
        run_fixture_epoch(&config).unwrap_err().reason,
        InvalidationReason::FixtureMisrepresentedAsIsolation
    );
}

#[test]
fn schema_contracts_have_no_required_but_undeclared_closed_fields_recursively() {
    fn audit(value: &Json, path: &str, file: &str) {
        if let Some(object) = value.as_object() {
            if object.get("additionalProperties").and_then(Json::as_bool) == Some(false) {
                let empty = std::collections::BTreeMap::new();
                let properties = object
                    .get("properties")
                    .and_then(Json::as_object)
                    .unwrap_or(&empty);
                if let Some(required) = object.get("required").and_then(Json::as_array) {
                    for key in required.iter().filter_map(Json::as_str) {
                        assert!(
                            properties.contains_key(key),
                            "{file}:{path} requires {key} but does not declare it in properties"
                        );
                    }
                }
            }
            for (key, child) in object {
                audit(child, &format!("{path}/{key}"), file);
            }
        } else if let Some(items) = value.as_array() {
            for (index, child) in items.iter().enumerate() {
                audit(child, &format!("{path}/{index}"), file);
            }
        }
    }
    let schema_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("schema/v1");
    for entry in fs::read_dir(schema_dir).unwrap() {
        let path = entry.unwrap().path();
        let schema = parse_strict_json(&fs::read(&path).unwrap()).unwrap();
        audit(&schema, "$", path.file_name().unwrap().to_str().unwrap());
    }
}

fn write_json_artifact(path: &std::path::Path, value: &Json) {
    fs::write(path, format!("{}\n", canonical_json(value))).unwrap();
}

fn json_object_mut(value: &mut Json) -> &mut std::collections::BTreeMap<String, Json> {
    match value {
        Json::Object(object) => object,
        _ => panic!("value must be an object"),
    }
}

fn rewrite_anchored_transcript(root: &std::path::Path, genesis: &str) -> (String, String, u64) {
    let path = root.join("transcript/host-witness.jsonl");
    let mut records = parse_strict_jsonl(&fs::read(&path).unwrap()).unwrap();
    let mut prior = genesis.to_owned();
    for (index, record) in records.iter_mut().enumerate() {
        let object = json_object_mut(record);
        object.insert(
            "hostSeq".to_owned(),
            perfectman_measurement_kernel::json::i(index as i64 + 1),
        );
        object.insert("prevRecordSha256".to_owned(), s(&prior));
        object.remove("recordSha256");
        let recomputed = sha256_hex(canonical_json(&Json::Object(object.clone())).as_bytes());
        object.insert("recordSha256".to_owned(), s(&recomputed));
        prior = recomputed;
    }
    let mut bytes = Vec::new();
    for record in &records {
        bytes.extend_from_slice(canonical_json(record).as_bytes());
        bytes.push(b'\n');
    }
    fs::write(&path, &bytes).unwrap();
    (prior, sha256_hex(&bytes), bytes.len() as u64)
}

fn reanchor_epoch_output(root: &std::path::Path) {
    let capability_path = root.join("control/capability-report.json");
    let capability = parse_strict_json(&fs::read(&capability_path).unwrap()).unwrap();
    let capability_digest = capability_digest(&capability).unwrap();
    let schema_bundle =
        parse_strict_json(&fs::read(root.join("control/schema-bundle.json")).unwrap()).unwrap();
    let seal_path = root.join("seal/epoch-seal.json");
    let mut seal = parse_strict_json(&fs::read(&seal_path).unwrap()).unwrap();
    let epoch_id = seal
        .get("epochId")
        .and_then(Json::as_str)
        .unwrap()
        .to_owned();
    let inventory_digest = parse_inventory(
        parse_strict_json(&fs::read(root.join("control/artifact-inventory.json")).unwrap())
            .unwrap(),
    )
    .unwrap()
    .digest;
    let genesis_document = obj([
        ("domain", s("perfectman-host-witness-genesis-v1")),
        ("epochId", s(epoch_id)),
        ("inventoryDigest", s(inventory_digest.clone())),
        ("capabilityReportDigest", s(&capability_digest)),
        (
            "schemaBundleDigest",
            schema_bundle
                .get("schemaBundleDigest")
                .cloned()
                .unwrap_or(Json::Null),
        ),
    ]);
    let genesis = sha256_hex(canonical_json(&genesis_document).as_bytes());
    let (tip, transcript_sha256, transcript_len) = rewrite_anchored_transcript(root, &genesis);
    let artifacts = artifacts_json(&collect_output_artifacts(root, false).unwrap());
    {
        let seal_object = json_object_mut(&mut seal);
        seal_object.insert("artifacts".to_owned(), artifacts);
        seal_object.insert("capabilityReportDigest".to_owned(), s(&capability_digest));
        seal_object.insert("inputInventoryDigest".to_owned(), s(&inventory_digest));
        let transcript = match seal_object.get_mut("transcript") {
            Some(Json::Object(transcript)) => transcript,
            _ => panic!("seal transcript must be object"),
        };
        transcript.insert("genesisSha256".to_owned(), s(genesis));
        transcript.insert("tipSha256".to_owned(), s(tip));
        transcript.insert("sha256".to_owned(), s(transcript_sha256));
        transcript.insert(
            "bytes".to_owned(),
            perfectman_measurement_kernel::json::i(transcript_len as i64),
        );
        let record_count =
            parse_strict_jsonl(&fs::read(root.join("transcript/host-witness.jsonl")).unwrap())
                .unwrap()
                .len() as i64;
        transcript.insert(
            "recordCount".to_owned(),
            perfectman_measurement_kernel::json::i(record_count),
        );
    }
    write_json_artifact(&seal_path, &seal);
}

fn mutate_json_object_file(
    path: &std::path::Path,
    mutate: impl Fn(&mut std::collections::BTreeMap<String, Json>),
) {
    let mut value = parse_strict_json(&fs::read(path).unwrap()).unwrap();
    mutate(json_object_mut(&mut value));
    write_json_artifact(path, &value);
}

fn backend_object_mut<'a>(
    capability: &'a mut std::collections::BTreeMap<String, Json>,
    name: &str,
) -> &'a mut std::collections::BTreeMap<String, Json> {
    let backends = match capability.get_mut("backends") {
        Some(Json::Array(backends)) => backends,
        _ => panic!("capability backends must be array"),
    };
    for backend in backends.iter_mut() {
        let matches = backend.get("backend").and_then(Json::as_str) == Some(name);
        if matches {
            return json_object_mut(backend);
        }
    }
    panic!("missing backend {name}");
}

fn verify_consistently_reanchored_mutation(
    label: &str,
    mutate_capability: impl Fn(&mut std::collections::BTreeMap<String, Json>),
    mutate_seal: impl Fn(&mut std::collections::BTreeMap<String, Json>),
) -> Result<(), perfectman_measurement_kernel::error::KernelError> {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    mutate_json_object_file(
        &summary.output_root.join("control/capability-report.json"),
        mutate_capability,
    );
    mutate_json_object_file(
        &summary.output_root.join("seal/epoch-seal.json"),
        mutate_seal,
    );
    reanchor_epoch_output(&summary.output_root);
    verify_epoch_output(&summary.output_root)
}

#[test]
fn consistently_reanchored_output_rewrites_cannot_launder_backend_ontology() {
    let control = verify_consistently_reanchored_mutation("reanchored-control", |_| {}, |_| {});
    assert!(control.is_ok(), "unmodified re-anchored control must pass");

    let fixture_isolation = verify_consistently_reanchored_mutation(
        "reanchored-fixture-isolation",
        |capability| {
            backend_object_mut(capability, "fixture")
                .insert("hardwareIsolation".to_owned(), Json::Bool(true));
        },
        |seal| {
            seal.insert("hardwareIsolation".to_owned(), Json::Bool(true));
        },
    )
    .unwrap_err();
    assert_eq!(
        fixture_isolation.detail_class,
        "capability-backend-state-not-closed-v1"
    );

    let invented_class = verify_consistently_reanchored_mutation(
        "reanchored-invented-class",
        |capability| {
            backend_object_mut(capability, "fixture")
                .insert("isolationClass".to_owned(), s("invented-class"));
        },
        |_| {},
    )
    .unwrap_err();
    assert_eq!(
        invented_class.detail_class,
        "capability-backend-state-not-closed-v1"
    );

    let zero_usable = verify_consistently_reanchored_mutation(
        "reanchored-zero-usable",
        |capability| {
            backend_object_mut(capability, "fixture")
                .insert("usable".to_owned(), Json::Bool(false));
        },
        |_| {},
    )
    .unwrap_err();
    assert_eq!(
        zero_usable.detail_class,
        "capability-backend-state-not-closed-v1"
    );

    let two_usable = verify_consistently_reanchored_mutation(
        "reanchored-two-usable",
        |capability| {
            backend_object_mut(capability, "firecracker")
                .insert("usable".to_owned(), Json::Bool(true));
        },
        |_| {},
    )
    .unwrap_err();
    assert_eq!(
        two_usable.detail_class,
        "capability-backend-state-not-closed-v1"
    );

    let firecracker_laundering = verify_consistently_reanchored_mutation(
        "reanchored-firecracker-laundering",
        |capability| {
            let firecracker = backend_object_mut(capability, "firecracker");
            firecracker.insert("available".to_owned(), Json::Bool(true));
            firecracker.insert("usable".to_owned(), Json::Bool(true));
            firecracker.insert("hardwareIsolation".to_owned(), Json::Bool(true));
        },
        |seal| {
            seal.insert("sealType".to_owned(), s("valid-complete"));
            seal.insert("hardwareIsolation".to_owned(), Json::Bool(true));
            seal.insert("scientificAdmissibility".to_owned(), s("not-established"));
        },
    )
    .unwrap_err();
    assert_eq!(
        firecracker_laundering.detail_class,
        "capability-backend-state-not-closed-v1"
    );

    let availability_incoherent = verify_consistently_reanchored_mutation(
        "reanchored-firecracker-availability-incoherent",
        |capability| {
            let firecracker = backend_object_mut(capability, "firecracker");
            let available = firecracker
                .get("available")
                .and_then(Json::as_bool)
                .expect("generated availability bit");
            firecracker.insert("available".to_owned(), Json::Bool(!available));
        },
        |_| {},
    )
    .unwrap_err();
    assert_eq!(
        availability_incoherent.detail_class,
        "capability-firecracker-availability-incoherent"
    );

    let binary_evidence_incoherent = verify_consistently_reanchored_mutation(
        "reanchored-firecracker-binary-evidence-incoherent",
        |capability| {
            let firecracker = backend_object_mut(capability, "firecracker");
            let binary = match firecracker.get_mut("binary") {
                Some(value) => json_object_mut(value),
                None => panic!("generated firecracker binary object"),
            };
            if binary.get("present").and_then(Json::as_bool) == Some(true) {
                binary.insert("sha256".to_owned(), Json::Null);
            } else {
                binary.insert("path".to_owned(), s("/invented/firecracker"));
            }
        },
        |_| {},
    )
    .unwrap_err();
    assert_eq!(
        binary_evidence_incoherent.detail_class,
        "capability-firecracker-binary-evidence-incoherent"
    );

    let zero_embedded_digest = verify_consistently_reanchored_mutation(
        "reanchored-zero-report-digest",
        |capability| {
            capability.insert("reportDigest".to_owned(), s("0".repeat(64)));
        },
        |_| {},
    )
    .unwrap_err();
    assert_eq!(
        zero_embedded_digest.detail_class,
        "capability-report-digest-mismatch"
    );
}

fn verify_with_seal_mutation(
    label: &str,
    mutate: impl Fn(&mut std::collections::BTreeMap<String, Json>),
) -> perfectman_measurement_kernel::error::KernelError {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    let seal_path = summary.output_root.join("seal/epoch-seal.json");
    let mut seal = parse_strict_json(&fs::read(&seal_path).unwrap()).unwrap();
    match &mut seal {
        Json::Object(object) => mutate(object),
        _ => panic!("seal must be object"),
    }
    write_json_artifact(&seal_path, &seal);
    verify_epoch_output(&summary.output_root).unwrap_err()
}

#[test]
fn verifier_rejects_fixture_seal_isolation_scientific_and_type_overclaims() {
    let error = verify_with_seal_mutation("seal-isolation-overclaim", |object| {
        object.insert("hardwareIsolation".to_owned(), Json::Bool(true));
    });
    assert_eq!(
        error.reason,
        InvalidationReason::FixtureMisrepresentedAsIsolation
    );
    assert_eq!(error.detail_class, "seal-backend-context-mismatch");

    let error = verify_with_seal_mutation("seal-scientific-overclaim", |object| {
        object.insert(
            "scientificAdmissibility".to_owned(),
            s("scientifically-admissible"),
        );
    });
    assert_eq!(error.reason, InvalidationReason::SealMismatch);

    let error = verify_with_seal_mutation("seal-real-world-type-laundering", |object| {
        object.insert("sealType".to_owned(), s("valid-complete"));
    });
    assert_eq!(error.reason, InvalidationReason::SealMismatch);
    assert_eq!(error.detail_class, "seal-type-backend-class-mismatch");
}

#[test]
fn recursive_schema_and_rust_validation_agree_on_nested_foreign_keys() {
    let (_root, config) = write_case("schema-nested-foreign", VALID_OPS);
    let inventory = parse_strict_json(&fs::read(&config.inventory_path).unwrap()).unwrap();
    let mut object = inventory.as_object().unwrap().clone();
    let entries = match object.get_mut("entries").unwrap() {
        Json::Array(entries) => entries,
        _ => panic!("entries must be array"),
    };
    let entry = match &mut entries[0] {
        Json::Object(entry) => entry,
        _ => panic!("entry must be object"),
    };
    entry.insert(
        "build".to_owned(),
        obj([
            ("recipeSha256", s("0".repeat(64))),
            ("builderVersion", s("fixture-builder")),
            (
                "doubleBuildEqual",
                perfectman_measurement_kernel::json::b(true),
            ),
        ]),
    );
    let build = match entry.get_mut("build").unwrap() {
        Json::Object(build) => build,
        _ => panic!("build must be object"),
    };
    build.insert("foreignNested".to_owned(), Json::Bool(true));
    let inventory = Json::Object(object);
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/artifact-inventory.schema.json"),
        &inventory
    )
    .is_err());
    assert!(parse_inventory(inventory).is_err());

    let valid = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("epoch-000000000000000000000000")),
        ("worldId", s("world-test")),
        ("streamId", s("world-test:workload-events")),
        ("streamKind", s("workload-events")),
        ("rowId", s("row-75130cbf970c4ecb9e2c8620cf501975")),
        ("capabilityId", s("0".repeat(64))),
        ("streamSeq", perfectman_measurement_kernel::json::i(1)),
        ("witnessKind", s("fixture-note")),
        ("clientRequestId", s("client-1")),
        ("payload", obj([("noteClass", s("machinery-control"))])),
        ("authTag", s("0".repeat(64))),
    ]);
    validate_embedded_schema(
        include_str!("../schema/v1/witness-frame.schema.json"),
        &valid,
    )
    .unwrap();
    validate_witness_frame(valid.clone()).unwrap();
    let mut attacked = valid.as_object().unwrap().clone();
    match attacked.get_mut("payload").unwrap() {
        Json::Object(payload) => {
            payload.insert("foreignNested".to_owned(), Json::Bool(true));
        }
        _ => panic!("payload must be object"),
    }
    let attacked = Json::Object(attacked);
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/witness-frame.schema.json"),
        &attacked
    )
    .is_err());
    assert!(validate_witness_frame(attacked).is_err());
}

#[test]
fn inventory_rejects_lexical_normalization_aliases_before_path_components() {
    for path in ["a//alias.bin", "a/./alias.bin", "./alias.bin", "a/", "."] {
        let error = validate_controlled_relative_path(path).unwrap_err();
        assert_eq!(error.reason, InvalidationReason::InventoryPathAttack);
        assert_eq!(error.detail_class, "lexical-normalization-alias");
    }
}

#[test]
fn terminal_world_lifecycle_cannot_regress_or_repeat() {
    let mut backend = perfectman_measurement_kernel::world::FixtureBackend::default();
    let mut make_world = || {
        backend
            .create_world(
                "epoch-000000000000000000000000",
                WorldRole::Workload,
                1,
                "image",
                &"0".repeat(64),
            )
            .unwrap()
    };
    let mut world = make_world();
    world.state = WorldState::FailedTerminal;
    assert!(world.transition(WorldState::FailedTerminal).is_err());
    assert!(world.transition(WorldState::QuarantinedForSeal).is_ok());
    assert!(world.transition(WorldState::FailedTerminal).is_err());
    assert!(world.transition(WorldState::Sealed).is_ok());
    assert!(world.transition(WorldState::FailedTerminal).is_err());

    let mut valid = make_world();
    valid.state = WorldState::Destroyed;
    assert!(valid.transition(WorldState::QuarantinedForSeal).is_ok());
    assert!(valid.transition(WorldState::Sealed).is_ok());
}

fn canonical_fixture_note_wire() -> String {
    let frame = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("e")),
        ("worldId", s("w")),
        ("streamId", s("s")),
        ("streamKind", s("workload-events")),
        ("rowId", Json::Null),
        ("capabilityId", Json::Null),
        ("streamSeq", perfectman_measurement_kernel::json::i(1)),
        ("witnessKind", s("fixture-note")),
        ("clientRequestId", Json::Null),
        ("payload", obj([("noteClass", s("machinery-control"))])),
        ("authTag", s("0".repeat(64))),
    ]);
    canonical_json(&frame)
}

fn inject_raw_attack(
    label: &str,
    raw: String,
) -> perfectman_measurement_kernel::fixture_epoch::FixtureEpochSummary {
    let ops = format!(
        r#"{{"op":"open-row","rowIndex":0}},{{"op":"inject-raw-frame","rawJson":{}}}"#,
        canonical_json(&Json::String(raw))
    );
    let (_root, summary) = run_ops(
        label,
        &ops,
        Expectation::Attack(InvalidationReason::SchemaViolation),
    );
    summary
}

#[test]
fn noncanonical_witness_wire_bytes_are_rejected_before_replay_classification() {
    let canonical = canonical_fixture_note_wire();
    let whitespace = canonical.replacen('{', "{ ", 1);
    for (label, raw) in [
        ("wire-whitespace", whitespace),
        (
            "wire-key-order",
            canonical.chars().rev().collect::<String>(),
        ),
    ] {
        if label == "wire-key-order" {
            // A pure key-order mutation: use the semantically complete frame in the legacy
            // nonsorted ordering, with no whitespace or numeric spelling change.
            let legacy_order = r#"{"schemaVersion":1,"kind":"perfectman-witness-frame-v1","epochId":"e","worldId":"w","streamId":"s","streamKind":"workload-events","rowId":null,"capabilityId":null,"streamSeq":1,"witnessKind":"fixture-note","clientRequestId":null,"payload":{"noteClass":"machinery-control"},"authTag":"0000000000000000000000000000000000000000000000000000000000000000"}"#;
            let summary = inject_raw_attack(label, legacy_order.to_owned());
            assert_eq!(
                summary.observed_invalidation,
                Some(InvalidationReason::SchemaViolation)
            );
            continue;
        }
        let summary = inject_raw_attack(label, raw);
        assert_eq!(
            summary.observed_invalidation,
            Some(InvalidationReason::SchemaViolation)
        );
    }
}

#[test]
fn cross_language_safe_integer_boundaries_are_enforced_in_schema_and_rust() {
    let frame = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("epoch-000000000000000000000000")),
        ("worldId", s("world-test")),
        ("streamId", s("world-test:workload-events")),
        ("streamKind", s("workload-events")),
        ("rowId", s("row-75130cbf970c4ecb9e2c8620cf501975")),
        ("capabilityId", s("0".repeat(64))),
        (
            "streamSeq",
            perfectman_measurement_kernel::json::i(9_007_199_254_740_992),
        ),
        ("witnessKind", s("row-open-ack")),
        ("clientRequestId", s("client-1")),
        ("payload", Json::Object(Default::default())),
        ("authTag", s("0".repeat(64))),
    ]);
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/witness-frame.schema.json"),
        &frame
    )
    .is_err());
    assert!(validate_witness_frame(frame).is_err());
}

#[test]
fn schema_objects_and_arrays_are_recursively_exact_or_discriminated() {
    fn audit(value: &Json, path: &str, file: &str) {
        if let Some(object) = value.as_object() {
            let type_is_object = object.get("type").and_then(Json::as_str) == Some("object")
                || object
                    .get("type")
                    .and_then(Json::as_array)
                    .is_some_and(|types| types.iter().any(|v| v.as_str() == Some("object")));
            if type_is_object {
                let discriminated_payload_position = path.ends_with("/properties/payload");
                // `contains`/`not` applicator subschemas are existential or
                // negated partial matchers, not instance-shape contracts:
                // requiring exact additionalProperties there would defeat the
                // matcher's purpose. Every concrete instance position still
                // validates exact object shape through `items`/`properties`.
                let applicator_matcher_position =
                    path.ends_with("/contains") || path.ends_with("/not");
                // Host transcript invalid frames are attacker-controlled parse
                // evidence. They cannot have a closed exact shape precisely
                // because schema-invalid input must remain representable; the
                // `validationStatus == valid` conditional branch still applies
                // the recursively exact witness-frame contract.
                let attacker_controlled_invalid_frame_position =
                    file == "host-witness-record.schema.json" && path == "$/properties/frame";
                assert!(
                    object.get("additionalProperties").and_then(Json::as_bool) == Some(false)
                        || object.contains_key("oneOf")
                        || discriminated_payload_position
                        || applicator_matcher_position
                        || attacker_controlled_invalid_frame_position,
                    "{file}:{path} is a coarse object outside the discriminated payload contract"
                );
            }
            if object.get("type").and_then(Json::as_str) == Some("array") {
                assert!(
                    object.contains_key("items"),
                    "{file}:{path} array lacks exact items"
                );
            }
            for (key, child) in object {
                audit(child, &format!("{path}/{key}"), file);
            }
        } else if let Some(items) = value.as_array() {
            for (index, child) in items.iter().enumerate() {
                audit(child, &format!("{path}/{index}"), file);
            }
        }
    }
    let schema_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("schema/v1");
    for entry in fs::read_dir(schema_dir).unwrap() {
        let path = entry.unwrap().path();
        let schema = parse_strict_json(&fs::read(&path).unwrap()).unwrap();
        audit(&schema, "$", path.file_name().unwrap().to_str().unwrap());
    }
}

#[test]
fn host_protection_cap_uses_separate_fixture_cost_account() {
    // Fixture cost model: each host-mediated counter observation charges the
    // observed resource delta plus one microsecond of synthetic host mediation
    // overhead to the independent host-protection account. Equality of that
    // independent account is terminal.
    let mut ledger = CpuLedger::fixture(None, Some(202));
    ledger.observe_fixture_inference_counter(100).unwrap();
    assert_eq!(ledger.accepted_inference_micros(), 100);
    assert_eq!(ledger.host_protection_micros(), 101);
    let error = ledger.observe_fixture_inference_counter(200).unwrap_err();
    assert_eq!(
        error.reason,
        InvalidationReason::HostProtectionCpuCapReached
    );
    assert_eq!(ledger.host_protection_micros(), 202);
    assert_eq!(ledger.accepted_inference_micros(), 200);

    // Workload observations are operational cost but still consume the
    // independent host-protection safety account; they never enter scientific
    // inference accounting.
    let mut ledger = CpuLedger::fixture(None, Some(3));
    ledger.observe_fixture_workload_counter(1).unwrap();
    assert_eq!(ledger.accepted_inference_micros(), 0);
    assert_eq!(ledger.host_protection_micros(), 2);
    assert_eq!(
        ledger
            .observe_fixture_workload_counter(2)
            .unwrap_err()
            .reason,
        InvalidationReason::HostProtectionCpuCapReached
    );
}

fn dynamic_frame_op(
    row_index: usize,
    witness_kind: &str,
    payload: &str,
    client_request_id_override: &Json,
    capability_id_override: &Json,
) -> String {
    format!(
        r#"{{"op":"dynamic-frame","rowIndex":{row_index},"witnessKind":"{witness_kind}","payloadJson":{},"streamSeqOverride":null,"clientRequestIdOverride":{},"capabilityIdOverride":{},"worldIdOverride":null,"streamKindOverride":null}}"#,
        canonical_json(&Json::String(payload.to_owned())),
        canonical_json(client_request_id_override),
        canonical_json(capability_id_override)
    )
}

#[test]
fn dynamic_fixture_frame_harness_validly_resigns_semantic_attacks() {
    let count_lie = dynamic_frame_op(
        0,
        "scenario-complete",
        r#"{"acceptedModelCalls":1}"#,
        &Json::Null,
        &Json::Null,
    );
    run_attack(
        "dynamic-count-lie",
        format!(r#"{{"op":"open-row","rowIndex":0}},{count_lie}"#),
        InvalidationReason::WitnessCountMismatch,
    );

    let first = dynamic_frame_op(
        0,
        "scenario-event",
        r#"{"eventOrdinal":1}"#,
        &s("shared-client-id"),
        &Json::Null,
    );
    let second = dynamic_frame_op(
        0,
        "scenario-event",
        r#"{"eventOrdinal":2}"#,
        &s("shared-client-id"),
        &Json::Null,
    );
    run_attack(
        "dynamic-client-id-replay",
        format!(r#"{{"op":"open-row","rowIndex":0}},{first},{second}"#),
        InvalidationReason::WitnessReplay,
    );

    let scope_attack = dynamic_frame_op(
        0,
        "scenario-event",
        r#"{"eventOrdinal":1}"#,
        &Json::Null,
        &s("1".repeat(64)),
    );
    run_attack(
        "dynamic-capability-scope-substitution",
        format!(r#"{{"op":"open-row","rowIndex":0}},{scope_attack}"#),
        InvalidationReason::CapabilityScopeViolation,
    );
}

fn insert_nested_foreign(document: &mut Json, nested_key: &str) {
    let object = match document {
        Json::Object(object) => object,
        _ => panic!("document must be object"),
    };
    let nested = match object.get_mut(nested_key).unwrap() {
        Json::Object(nested) => nested,
        _ => panic!("nested value must be object"),
    };
    nested.insert("foreignNested".to_owned(), Json::Bool(true));
}

#[test]
fn generated_nested_contracts_reject_foreign_keys_recursively() {
    let (_root, summary) = run_ops("nested-generated-foreign", VALID_OPS, Expectation::Pass);

    let capability_path = summary.output_root.join("control/capability-report.json");
    let mut capability = parse_strict_json(&fs::read(&capability_path).unwrap()).unwrap();
    validate_embedded_schema(
        include_str!("../schema/v1/capability-report.schema.json"),
        &capability,
    )
    .unwrap();
    insert_nested_foreign(&mut capability, "host");
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/capability-report.schema.json"),
        &capability
    )
    .is_err());

    let transcript_path = summary.output_root.join("transcript/host-witness.jsonl");
    let first_line = fs::read_to_string(&transcript_path)
        .unwrap()
        .lines()
        .next()
        .unwrap()
        .to_owned();
    let mut host_record = parse_strict_json(first_line.as_bytes()).unwrap();
    validate_embedded_schema(
        include_str!("../schema/v1/host-witness-record.schema.json"),
        &host_record,
    )
    .unwrap();
    insert_nested_foreign(&mut host_record, "frame");
    // A foreign key directly on the frame is closed too. Payload kind-dependent
    // foreign keys are covered by the dedicated witness schema agreement test.
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/host-witness-record.schema.json"),
        &host_record
    )
    .is_err());

    let row_path = summary.output_root.join("rows/row-operational.jsonl");
    let first_line = fs::read_to_string(&row_path)
        .unwrap()
        .lines()
        .next()
        .unwrap()
        .to_owned();
    let mut row = parse_strict_json(first_line.as_bytes()).unwrap();
    validate_embedded_schema(
        include_str!("../schema/v1/row-operational-result.schema.json"),
        &row,
    )
    .unwrap();
    insert_nested_foreign(&mut row, "rowKey");
    assert!(validate_embedded_schema(
        include_str!("../schema/v1/row-operational-result.schema.json"),
        &row
    )
    .is_err());

    let world_path = summary.output_root.join("control/world-specs.jsonl");
    let first_line = fs::read_to_string(&world_path)
        .unwrap()
        .lines()
        .next()
        .unwrap()
        .to_owned();
    let mut world = parse_strict_json(first_line.as_bytes()).unwrap();
    validate_embedded_schema(include_str!("../schema/v1/world-spec.schema.json"), &world).unwrap();
    insert_nested_foreign(&mut world, "image");
    assert!(
        validate_embedded_schema(include_str!("../schema/v1/world-spec.schema.json"), &world)
            .is_err()
    );
}

fn refresh_seal_artifacts(root: &Path) {
    let seal_path = root.join("seal/epoch-seal.json");
    let mut seal = parse_strict_json(&fs::read(&seal_path).unwrap()).unwrap();
    json_object_mut(&mut seal).insert(
        "artifacts".to_owned(),
        artifacts_json(&collect_output_artifacts(root, false).unwrap()),
    );
    write_json_artifact(&seal_path, &seal);
}

fn rewrite_jsonl_artifact(path: &Path, mutate: impl Fn(&mut Json)) {
    let mut rows = parse_strict_jsonl(&fs::read(path).unwrap()).unwrap();
    for row in &mut rows {
        mutate(row);
    }
    let mut bytes = Vec::new();
    for row in &rows {
        bytes.extend_from_slice(canonical_json(row).as_bytes());
        bytes.push(b'\n');
    }
    fs::write(path, bytes).unwrap();
}

fn set_operational_cpu_value(row: &mut Json, semantic_class: &str, value: i64) {
    let Some(Json::Array(cpu)) = json_object_mut(row).get_mut("cpu") else {
        panic!("operational row cpu must be array")
    };
    for entry in cpu.iter_mut() {
        if entry.get("semanticClass").and_then(Json::as_str) == Some(semantic_class) {
            json_object_mut(entry).insert(
                "valueMicros".to_owned(),
                perfectman_measurement_kernel::json::i(value),
            );
            return;
        }
    }
    panic!("missing CPU semantic class {semantic_class}");
}

fn operational_cpu_value(row: &Json, semantic_class: &str) -> i64 {
    row.get("cpu")
        .and_then(Json::as_array)
        .expect("operational cpu array")
        .iter()
        .find(|entry| entry.get("semanticClass").and_then(Json::as_str) == Some(semantic_class))
        .and_then(|entry| entry.get("valueMicros"))
        .and_then(Json::as_i64)
        .expect("semantic CPU value")
}

fn rewrite_operational_rows(root: &Path, mutate: impl FnOnce(&mut Vec<Json>)) {
    let path = root.join("rows/row-operational.jsonl");
    let mut rows = parse_strict_jsonl(&fs::read(&path).unwrap()).unwrap();
    mutate(&mut rows);
    write_jsonl_values(&path, &rows);
}

fn verify_after_artifact_mutation(
    label: &str,
    mutate: impl FnOnce(&Path),
) -> Result<(), perfectman_measurement_kernel::error::KernelError> {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    mutate(&summary.output_root);
    refresh_seal_artifacts(&summary.output_root);
    verify_epoch_output(&summary.output_root)
}

fn verify_after_consistently_reanchored_artifact_mutation(
    label: &str,
    mutate: impl FnOnce(&Path),
) -> Result<(), perfectman_measurement_kernel::error::KernelError> {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    mutate(&summary.output_root);
    reanchor_epoch_output(&summary.output_root);
    verify_epoch_output(&summary.output_root)
}

fn insert_artifact_overclaims(document: &mut Json) {
    let object = json_object_mut(document);
    if object.contains_key("hardwareIsolation") {
        object.insert("hardwareIsolation".to_owned(), Json::Bool(true));
    }
    if object.contains_key("isolationClass") {
        object.insert("isolationClass".to_owned(), s("invented-isolating-class"));
    }
    if object.contains_key("scientificAdmissibility") {
        object.insert(
            "scientificAdmissibility".to_owned(),
            s("invented-scientifically-admissible"),
        );
    }
}

#[test]
fn reanchored_artifact_level_ontology_overclaims_fail_across_artifacts() {
    let control = verify_after_artifact_mutation("artifact-overclaim-control", |_| {});
    assert!(control.is_ok(), "valid re-anchored control must verify");

    for (label, relative) in [
        ("world-spec-overclaim", "control/world-specs.jsonl"),
        ("row-capability-overclaim", "rows/capabilities.jsonl"),
        ("row-operational-overclaim", "rows/row-operational.jsonl"),
        ("model-response-overclaim", "mediation/model-calls.jsonl"),
        ("world-event-overclaim", "lifecycle/world-events.jsonl"),
    ] {
        let relative = relative.to_owned();
        let result = verify_after_artifact_mutation(label, move |root| {
            rewrite_jsonl_artifact(&root.join(&relative), insert_artifact_overclaims);
        });
        assert!(
            result.is_err(),
            "{label} verified an artifact ontology overclaim"
        );
    }

    let result = verify_after_artifact_mutation("fixture-report-overclaim", |root| {
        mutate_json_object_file(&root.join("control/fixture-epoch-report.json"), |report| {
            report.insert("hardwareIsolation".to_owned(), Json::Bool(true));
            report.insert("isolationClass".to_owned(), s("invented-isolating-class"));
            report.insert(
                "scientificAdmissibility".to_owned(),
                s("invented-scientifically-admissible"),
            );
        });
    });
    assert!(result.is_err());
}

#[test]
fn reanchored_row_cpu_account_attacks_fail() {
    for (label, attack) in [
        ("cpu-empty", "empty"),
        ("cpu-missing-host", "missing-host"),
        ("cpu-duplicate-scientific", "duplicate-scientific"),
        ("cpu-foreign-meter", "foreign-meter"),
        ("cpu-negative", "negative"),
        ("cpu-foreign-class", "foreign-class"),
    ] {
        let result = verify_after_artifact_mutation(label, move |root| {
            rewrite_jsonl_artifact(&root.join("rows/row-operational.jsonl"), |row| {
                let object = json_object_mut(row);
                match attack {
                    "empty" => {
                        object.insert("cpu".to_owned(), Json::Array(Vec::new()));
                    }
                    "missing-host" => {
                        let Some(Json::Array(cpu)) = object.get_mut("cpu") else {
                            panic!("cpu must be array")
                        };
                        cpu.retain(|entry| {
                            entry.get("semanticClass").and_then(Json::as_str)
                                != Some("host-protection-cap")
                        });
                    }
                    "duplicate-scientific" => {
                        let Some(Json::Array(cpu)) = object.get_mut("cpu") else {
                            panic!("cpu must be array")
                        };
                        let operational = cpu
                            .iter_mut()
                            .find(|entry| {
                                entry.get("semanticClass").and_then(Json::as_str)
                                    == Some("operational-workload-cost")
                            })
                            .unwrap();
                        json_object_mut(operational).insert(
                            "semanticClass".to_owned(),
                            s("scientific-row-start-inference-budget"),
                        );
                    }
                    "foreign-meter" => {
                        let Some(Json::Array(cpu)) = object.get_mut("cpu") else {
                            panic!("cpu must be array")
                        };
                        json_object_mut(&mut cpu[0])
                            .insert("meterOrigin".to_owned(), s("host-cgroup-v2"));
                    }
                    "negative" => {
                        let Some(Json::Array(cpu)) = object.get_mut("cpu") else {
                            panic!("cpu must be array")
                        };
                        json_object_mut(&mut cpu[0]).insert(
                            "valueMicros".to_owned(),
                            perfectman_measurement_kernel::json::i(-1),
                        );
                    }
                    "foreign-class" => {
                        let Some(Json::Array(cpu)) = object.get_mut("cpu") else {
                            panic!("cpu must be array")
                        };
                        json_object_mut(&mut cpu[0])
                            .insert("semanticClass".to_owned(), s("invented-cpu-class"));
                    }
                    _ => unreachable!(),
                }
            });
        });
        assert!(result.is_err(), "{label} verified a CPU contract attack");
    }
}

#[test]
fn cpu_invalidation_after_close_preserves_exact_prior_row_cpu_and_rejects_zeroing() {
    for (label, operation, reason) in [
        (
            "cpu-regress-after-close",
            r#"{"op":"cpu-regress"}"#,
            InvalidationReason::CpuCounterRegressed,
        ),
        (
            "cpu-unavailable-after-close",
            r#"{"op":"cpu-unavailable"}"#,
            InvalidationReason::CpuCounterUnavailable,
        ),
    ] {
        let ops = format!(
            r#"{{"op":"open-row","rowIndex":0}},
{{"op":"scenario-event","rowIndex":0,"eventOrdinal":1,"streamSeqOverride":null}},
{{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false}},
{{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null}},
{{"op":"close-row","rowIndex":0,"streamSeqOverride":null}},
{operation}"#
        );
        let (_root, mut config) = write_case_text(label, script_text(&ops));
        config.expect = Expectation::Attack(reason);
        let summary = run_fixture_epoch(&config).unwrap();
        assert_eq!(summary.observed_invalidation, Some(reason));
        verify_epoch_output(&summary.output_root).unwrap();
        let rows = parse_strict_jsonl(
            &fs::read(summary.output_root.join("rows/row-operational.jsonl")).unwrap(),
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            operational_cpu_value(&rows[0], "scientific-row-start-inference-budget"),
            1001
        );
        assert_eq!(
            operational_cpu_value(&rows[0], "operational-workload-cost"),
            25
        );
        assert_eq!(operational_cpu_value(&rows[0], "host-protection-cap"), 1028);

        rewrite_operational_rows(&summary.output_root, |rows| {
            for class in [
                "scientific-row-start-inference-budget",
                "operational-workload-cost",
                "host-protection-cap",
            ] {
                set_operational_cpu_value(&mut rows[0], class, 0);
            }
        });
        reanchor_epoch_output(&summary.output_root);
        let error = verify_epoch_output(&summary.output_root).unwrap_err();
        assert_eq!(error.detail_class, "cross-file-cpu-account-mismatch");
    }
}

#[test]
fn consistently_reanchored_cpu_zeroed_and_small_semantic_lies_fail() {
    let control = verify_after_consistently_reanchored_artifact_mutation(
        "cpu-semantic-exact-positive-control",
        |_| {},
    );
    assert!(
        control.is_ok(),
        "exact correct re-anchored CPU positive control must verify: {control:?}"
    );

    let (_root, summary) = run_ops("cpu-exact-values-positive", VALID_OPS, Expectation::Pass);
    let rows = parse_strict_jsonl(
        &fs::read(summary.output_root.join("rows/row-operational.jsonl")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        operational_cpu_value(&rows[0], "scientific-row-start-inference-budget"),
        1001
    );
    assert_eq!(
        operational_cpu_value(&rows[0], "operational-workload-cost"),
        25
    );
    assert_eq!(operational_cpu_value(&rows[0], "host-protection-cap"), 1028);

    for (label, attack) in [
        ("cpu-values-zeroed-evidence", "zero-all"),
        ("cpu-scientific-up-one", "scientific-up"),
        ("cpu-scientific-down-one", "scientific-down"),
        ("cpu-workload-up-one", "workload-up"),
        ("cpu-workload-down-one", "workload-down"),
        ("cpu-host-up-one", "host-up"),
        ("cpu-host-down-one", "host-down"),
        ("cpu-account-value-swap", "swap-scientific-workload"),
    ] {
        let result = verify_after_consistently_reanchored_artifact_mutation(label, move |root| {
            rewrite_operational_rows(root, |rows| {
                let row = &mut rows[0];
                match attack {
                    "zero-all" => {
                        for class in [
                            "scientific-row-start-inference-budget",
                            "operational-workload-cost",
                            "host-protection-cap",
                        ] {
                            set_operational_cpu_value(row, class, 0);
                        }
                    }
                    "scientific-up" => set_operational_cpu_value(
                        row,
                        "scientific-row-start-inference-budget",
                        1002,
                    ),
                    "scientific-down" => set_operational_cpu_value(
                        row,
                        "scientific-row-start-inference-budget",
                        1000,
                    ),
                    "workload-up" => {
                        set_operational_cpu_value(row, "operational-workload-cost", 26)
                    }
                    "workload-down" => {
                        set_operational_cpu_value(row, "operational-workload-cost", 24)
                    }
                    "host-up" => set_operational_cpu_value(row, "host-protection-cap", 1029),
                    "host-down" => set_operational_cpu_value(row, "host-protection-cap", 1027),
                    "swap-scientific-workload" => {
                        let scientific =
                            operational_cpu_value(row, "scientific-row-start-inference-budget");
                        let workload = operational_cpu_value(row, "operational-workload-cost");
                        set_operational_cpu_value(
                            row,
                            "scientific-row-start-inference-budget",
                            workload,
                        );
                        set_operational_cpu_value(row, "operational-workload-cost", scientific);
                    }
                    _ => unreachable!(),
                }
            });
        });
        let error = result.unwrap_err();
        assert_eq!(
            error.detail_class, "cross-file-cpu-account-mismatch",
            "{label} produced unexpected classification {error}"
        );
    }
}

#[test]
fn deleting_required_artifact_and_seal_entry_fails_fixed_namespace() {
    for relative in [
        "control/artifact-inventory.json",
        "control/capability-report.json",
        "control/fixture-epoch-report.json",
        "control/schema-bundle.json",
        "control/world-specs.jsonl",
        "lifecycle/world-events.jsonl",
        "mediation/model-calls.jsonl",
        "rows/capabilities.jsonl",
        "rows/row-operational.jsonl",
        "transcript/frames.rawlen",
        "transcript/host-witness.jsonl",
    ] {
        let (_root, summary) = run_ops("delete-required-artifact", VALID_OPS, Expectation::Pass);
        fs::remove_file(summary.output_root.join(relative)).unwrap();
        refresh_seal_artifacts(&summary.output_root);
        let error = verify_epoch_output(&summary.output_root).unwrap_err();
        assert!(
            matches!(
                error.reason,
                InvalidationReason::OutputCustodyViolation | InvalidationReason::SealMismatch
            ),
            "{relative} produced unexpected error classification {error}"
        );
    }

    let (_root, summary) = run_ops(
        "delete-required-invalidation-dir",
        VALID_OPS,
        Expectation::Pass,
    );
    fs::remove_dir(summary.output_root.join("invalidation")).unwrap();
    refresh_seal_artifacts(&summary.output_root);
    assert!(verify_epoch_output(&summary.output_root).is_err());
}

#[test]
fn reanchored_not_json_content_fails_every_json_artifact() {
    for relative in [
        "control/artifact-inventory.json",
        "control/capability-report.json",
        "control/fixture-epoch-report.json",
        "control/schema-bundle.json",
        "control/world-specs.jsonl",
        "lifecycle/world-events.jsonl",
        "mediation/model-calls.jsonl",
        "rows/capabilities.jsonl",
        "rows/row-operational.jsonl",
        "transcript/host-witness.jsonl",
    ] {
        let result = verify_after_artifact_mutation("not-json-artifact", |root| {
            fs::write(root.join(relative), b"not json\n").unwrap();
        });
        assert!(
            result.is_err(),
            "{relative} accepted re-anchored malformed JSON"
        );
    }
}

fn schema_bundle_attack(
    label: &str,
    refresh_digest: bool,
    mutate: impl Fn(&mut std::collections::BTreeMap<String, Json>),
) -> perfectman_measurement_kernel::error::KernelError {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    let bundle_path = summary.output_root.join("control/schema-bundle.json");
    let mut bundle = parse_strict_json(&fs::read(&bundle_path).unwrap()).unwrap();
    mutate(json_object_mut(&mut bundle));
    if refresh_digest {
        let entries = bundle
            .get("entries")
            .cloned()
            .unwrap_or(Json::Array(Vec::new()));
        let digest = sha256_hex(canonical_json(&entries).as_bytes());
        json_object_mut(&mut bundle).insert("schemaBundleDigest".to_owned(), s(digest));
    }
    write_json_artifact(&bundle_path, &bundle);
    refresh_seal_artifacts(&summary.output_root);
    verify_epoch_output(&summary.output_root).unwrap_err()
}

#[test]
fn schema_bundle_self_assertion_rewrites_fail_even_when_reanchored() {
    let zero_digest = schema_bundle_attack("bundle-zero-digest", false, |bundle| {
        bundle.insert("schemaBundleDigest".to_owned(), s("0".repeat(64)));
    });
    assert_eq!(zero_digest.detail_class, "schema-bundle-digest-mismatch");

    let zero_entry = schema_bundle_attack("bundle-zero-entry", true, |bundle| {
        let Some(Json::Array(entries)) = bundle.get_mut("entries") else {
            panic!("entries must be array")
        };
        json_object_mut(&mut entries[0]).insert("sha256".to_owned(), s("0".repeat(64)));
    });
    assert_eq!(
        zero_entry.detail_class,
        "schema-bundle-entry-not-authoritative"
    );

    let emptied = schema_bundle_attack("bundle-empty-entries", true, |bundle| {
        bundle.insert("entries".to_owned(), Json::Array(Vec::new()));
    });
    assert_eq!(emptied.detail_class, "schema-bundle-entry-count-mismatch");

    let extra = schema_bundle_attack("bundle-extra-entry", true, |bundle| {
        let Some(Json::Array(entries)) = bundle.get_mut("entries") else {
            panic!("entries must be array")
        };
        entries.push(entries[0].clone());
    });
    assert_eq!(extra.detail_class, "schema-bundle-entry-count-mismatch");

    let missing = schema_bundle_attack("bundle-missing-entry", true, |bundle| {
        let Some(Json::Array(entries)) = bundle.get_mut("entries") else {
            panic!("entries must be array")
        };
        entries.pop();
    });
    assert_eq!(missing.detail_class, "schema-bundle-entry-count-mismatch");

    let wrong_order = schema_bundle_attack("bundle-wrong-order", true, |bundle| {
        let Some(Json::Array(entries)) = bundle.get_mut("entries") else {
            panic!("entries must be array")
        };
        entries.swap(0, 1);
    });
    assert_eq!(
        wrong_order.detail_class,
        "schema-bundle-entry-order-or-name-mismatch"
    );

    let wrong_bytes = schema_bundle_attack("bundle-wrong-bytes", true, |bundle| {
        let Some(Json::Array(entries)) = bundle.get_mut("entries") else {
            panic!("entries must be array")
        };
        json_object_mut(&mut entries[0]).insert(
            "bytes".to_owned(),
            perfectman_measurement_kernel::json::i(0),
        );
    });
    assert_eq!(
        wrong_bytes.detail_class,
        "schema-bundle-entry-not-authoritative"
    );

    let result = verify_after_artifact_mutation("bundle-empty-object", |root| {
        fs::write(root.join("control/schema-bundle.json"), b"{}\n").unwrap();
    })
    .unwrap_err();
    assert_eq!(result.detail_class, "schema-bundle-header-mismatch");
}

fn split_raw_frames(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut frames = Vec::new();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
            as usize;
        let end = pos + 4 + len;
        frames.push(bytes[pos..end].to_vec());
        pos = end;
    }
    frames
}

fn write_raw_frames(root: &Path, frames: &[Vec<u8>]) {
    let mut bytes = Vec::new();
    for frame in frames {
        bytes.extend_from_slice(frame);
    }
    fs::write(root.join("transcript/frames.rawlen"), bytes).unwrap();
}

fn rawlen_attack(
    label: &str,
    mutate: impl Fn(&Path),
) -> perfectman_measurement_kernel::error::KernelError {
    verify_after_artifact_mutation(label, mutate).unwrap_err()
}

#[test]
fn rawlen_bitflip_truncation_empty_reorder_extra_dangling_and_length_attacks_fail() {
    let control = verify_after_artifact_mutation("rawlen-control", |_| {});
    assert!(control.is_ok());

    for (label, attack) in [
        ("rawlen-bitflip", "bitflip"),
        ("rawlen-truncate", "truncate"),
        ("rawlen-empty", "empty"),
        ("rawlen-reorder", "reorder"),
        ("rawlen-extra", "extra"),
        ("rawlen-dangling", "dangling"),
        ("rawlen-zero-length", "zero-length"),
        ("rawlen-oversized", "oversized"),
    ] {
        let error = rawlen_attack(label, move |root| {
            let path = root.join("transcript/frames.rawlen");
            let bytes = fs::read(&path).unwrap();
            match attack {
                "bitflip" => {
                    let mut mutated = bytes;
                    let last = mutated.len() - 1;
                    mutated[last] ^= 1;
                    fs::write(&path, mutated).unwrap();
                }
                "truncate" => {
                    fs::write(&path, &bytes[..bytes.len() - 1]).unwrap();
                }
                "empty" => {
                    fs::write(&path, Vec::<u8>::new()).unwrap();
                }
                "reorder" => {
                    let mut frames = split_raw_frames(&bytes);
                    frames.swap(0, 1);
                    write_raw_frames(root, &frames);
                }
                "extra" => {
                    let mut frames = split_raw_frames(&bytes);
                    let first = frames[0].clone();
                    frames.push(first);
                    write_raw_frames(root, &frames);
                }
                "dangling" => {
                    let mut mutated = bytes;
                    mutated.push(0);
                    fs::write(&path, mutated).unwrap();
                }
                "zero-length" => {
                    let mut mutated = bytes;
                    mutated[..4].copy_from_slice(&0u32.to_be_bytes());
                    fs::write(&path, mutated).unwrap();
                }
                "oversized" => {
                    let mut mutated = bytes;
                    mutated[..4].copy_from_slice(&65_537u32.to_be_bytes());
                    fs::write(&path, mutated).unwrap();
                }
                _ => unreachable!(),
            }
        });
        assert!(
            error.detail_class.starts_with("witness-output-binding-")
                || error.detail_class == "witness-output-binding-count-mismatch",
            "{label} unexpectedly classified as {error}"
        );
    }
}

fn mutate_first_host_record(
    root: &Path,
    mutate: impl Fn(&mut std::collections::BTreeMap<String, Json>),
) {
    let path = root.join("transcript/host-witness.jsonl");
    let mut records = parse_strict_jsonl(&fs::read(&path).unwrap()).unwrap();
    mutate(json_object_mut(&mut records[0]));
    let mut bytes = Vec::new();
    for record in &records {
        bytes.extend_from_slice(canonical_json(record).as_bytes());
        bytes.push(b'\n');
    }
    fs::write(&path, bytes).unwrap();
    reanchor_epoch_output(root);
}

fn host_record_attack(
    label: &str,
    mutate: impl Fn(&mut std::collections::BTreeMap<String, Json>),
) -> perfectman_measurement_kernel::error::KernelError {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    mutate_first_host_record(&summary.output_root, mutate);
    verify_epoch_output(&summary.output_root).unwrap_err()
}

#[test]
fn host_record_hash_status_frame_and_invalidation_rewrites_fail_when_reanchored() {
    let zero_raw = host_record_attack("host-zero-raw-hash", |record| {
        record.insert("rawFrameSha256".to_owned(), s("0".repeat(64)));
    });
    assert_eq!(
        zero_raw.detail_class,
        "witness-output-binding-raw-hash-mismatch"
    );

    let zero_canonical = host_record_attack("host-zero-canonical-hash", |record| {
        record.insert("canonicalFrameSha256".to_owned(), s("0".repeat(64)));
    });
    assert!(
        zero_canonical.detail_class.contains("schema")
            || zero_canonical.detail_class.contains("canonical-hash")
    );

    for (label, key, value) in [
        ("host-invented-parse", "parseStatus", "invented-parse-state"),
        (
            "host-invented-validation",
            "validationStatus",
            "invented-validation-state",
        ),
    ] {
        let error = host_record_attack(label, |record| {
            record.insert(key.to_owned(), s(value));
        });
        assert!(error.detail_class.contains("schema"), "{label}: {error}");
    }

    let null_with_hash = host_record_attack("host-frame-null-hash-present", |record| {
        record.insert("frame".to_owned(), Json::Null);
    });
    assert!(
        null_with_hash.detail_class.contains("schema")
            || null_with_hash.detail_class.contains("frame-parse")
    );

    let null_and_hash_null = host_record_attack("host-frame-null-and-hash-null", |record| {
        record.insert("frame".to_owned(), Json::Null);
        record.insert("canonicalFrameSha256".to_owned(), Json::Null);
    });
    assert!(
        null_and_hash_null.detail_class.contains("schema")
            || null_and_hash_null.detail_class.contains("frame-parse")
    );

    let valid_reason = host_record_attack("host-valid-record-invention", |record| {
        record.insert("invalidationReason".to_owned(), s("witness-replay"));
    });
    assert!(
        valid_reason.detail_class.contains("schema")
            || valid_reason.detail_class.contains("terminal")
    );

    let invalid_on_pass = host_record_attack("host-invalid-record-on-pass", |record| {
        record.insert("validationStatus".to_owned(), s("invalid-terminal"));
        record.insert("invalidationReason".to_owned(), s("witness-replay"));
    });
    assert!(
        invalid_on_pass.detail_class.contains("terminal")
            || invalid_on_pass.detail_class.contains("validation-status")
    );
}

#[test]
fn consistently_reanchored_empty_pass_witness_transcript_fails() {
    let (_root, summary) = run_ops(
        "consistent-empty-witness-pass",
        VALID_OPS,
        Expectation::Pass,
    );
    fs::write(
        summary.output_root.join("transcript/frames.rawlen"),
        Vec::<u8>::new(),
    )
    .unwrap();
    fs::write(
        summary.output_root.join("transcript/host-witness.jsonl"),
        Vec::<u8>::new(),
    )
    .unwrap();
    // Keep the independent mediated/operational projections internally
    // consistent for a zero-call row; only the mandatory witness evidence is
    // absent. This is the dangerous consistent-reanchoring composition.
    fs::write(
        summary.output_root.join("mediation/model-calls.jsonl"),
        Vec::<u8>::new(),
    )
    .unwrap();
    rewrite_jsonl_artifact(
        &summary.output_root.join("rows/row-operational.jsonl"),
        |row| {
            json_object_mut(row).insert(
                "hostAcceptedModelCalls".to_owned(),
                perfectman_measurement_kernel::json::i(0),
            );
        },
    );
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-row-not-closed");
}

#[test]
fn terminal_witness_records_distinguish_parseable_schema_evidence_from_wire_parse_failure() {
    let parseable_frame = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("epoch-000000000000000000000000")),
        ("worldId", s("world")),
        ("streamId", s("stream")),
        ("streamKind", s("workload-events")),
        ("rowId", s("row-00000000000000000000000000000000")),
        ("capabilityId", s("0".repeat(64))),
        ("streamSeq", perfectman_measurement_kernel::json::i(1)),
        ("witnessKind", s("fixture-note")),
        ("clientRequestId", Json::Null),
        ("payload", obj([("noteClass", s("machinery-control"))])),
        ("authTag", s("0".repeat(64))),
        ("foreign", Json::Bool(true)),
    ]);
    let parseable = inject_raw_attack(
        "schema-invalid-frame-retained",
        canonical_json(&parseable_frame),
    );
    let records = parse_strict_jsonl(
        &fs::read(parseable.output_root.join("transcript/host-witness.jsonl")).unwrap(),
    )
    .unwrap();
    let terminal = records.last().unwrap();
    assert_eq!(
        terminal.get("parseStatus").and_then(Json::as_str),
        Some("strict-json-parsed")
    );
    assert!(matches!(terminal.get("frame"), Some(Json::Object(_))));
    assert!(terminal
        .get("canonicalFrameSha256")
        .and_then(Json::as_str)
        .is_some_and(|value| value.len() == 64));
    verify_epoch_output(&parseable.output_root).unwrap();

    let canonical = canonical_fixture_note_wire();
    let noncanonical = canonical.replacen('{', "{ ", 1);
    let wire_failed = inject_raw_attack("wire-noncanonical-frame-null", noncanonical);
    let records = parse_strict_jsonl(
        &fs::read(
            wire_failed
                .output_root
                .join("transcript/host-witness.jsonl"),
        )
        .unwrap(),
    )
    .unwrap();
    let terminal = records.last().unwrap();
    assert_eq!(
        terminal.get("parseStatus").and_then(Json::as_str),
        Some("strict-parse-failed")
    );
    assert!(matches!(terminal.get("frame"), Some(Json::Null)));
    assert!(matches!(
        terminal.get("canonicalFrameSha256"),
        Some(Json::Null)
    ));
    verify_epoch_output(&wire_failed.output_root).unwrap();
}

#[test]
fn host_valid_frame_conditional_schema_exactly_matches_witness_frame_contract() {
    let witness =
        parse_strict_json(include_str!("../schema/v1/witness-frame.schema.json").as_bytes())
            .unwrap();
    let host =
        parse_strict_json(include_str!("../schema/v1/host-witness-record.schema.json").as_bytes())
            .unwrap();
    let frame_schema = host
        .get("allOf")
        .and_then(Json::as_array)
        .and_then(|all_of| all_of.get(1))
        .and_then(|branch| branch.get("then"))
        .and_then(|then| then.get("properties"))
        .and_then(|properties| properties.get("frame"))
        .expect("host valid-frame conditional schema");
    for key in [
        "type",
        "additionalProperties",
        "required",
        "properties",
        "allOf",
    ] {
        assert_eq!(
            frame_schema.get(key),
            witness.get(key),
            "host valid-frame conditional diverged from witness-frame schema at {key}"
        );
    }
}

#[test]
fn reanchored_cross_file_coherence_attacks_fail() {
    let epoch_other = s("epoch-111111111111111111111111");
    let cases: &[(&str, &str)] = &[
        ("cross-report-epoch", "report-epoch"),
        ("cross-worldspec-empty", "worldspec-empty"),
        ("cross-lifecycle-illegal", "lifecycle-illegal"),
        ("cross-lifecycle-reorder", "lifecycle-reorder"),
        ("cross-mediation-digest", "mediation-digest"),
        ("cross-mediation-hostseq", "mediation-hostseq"),
        ("cross-row-operational-missing", "row-operational-missing"),
        (
            "cross-row-operational-duplicate",
            "row-operational-duplicate",
        ),
        ("cross-capability-world", "capability-world"),
        ("cross-expectation-flip", "expectation-flip"),
    ];
    for (label, attack) in cases {
        let attack = *attack;
        let epoch_other = epoch_other.clone();
        let result = verify_after_artifact_mutation(label, move |root| match attack {
            "report-epoch" => {
                mutate_json_object_file(&root.join("control/fixture-epoch-report.json"), |report| {
                    report.insert("epochId".to_owned(), epoch_other.clone());
                })
            }
            "worldspec-empty" => {
                fs::write(root.join("control/world-specs.jsonl"), Vec::<u8>::new()).unwrap();
            }
            "lifecycle-illegal" => {
                rewrite_jsonl_artifact(&root.join("lifecycle/world-events.jsonl"), |event| {
                    if event.get("eventSeq").and_then(Json::as_i64) == Some(1) {
                        json_object_mut(event).insert("toState".to_owned(), s("sealed"));
                    }
                })
            }
            "lifecycle-reorder" => {
                let path = root.join("lifecycle/world-events.jsonl");
                let mut events = parse_strict_jsonl(&fs::read(&path).unwrap()).unwrap();
                events.swap(0, 1);
                let mut bytes = Vec::new();
                for event in &events {
                    bytes.extend_from_slice(canonical_json(event).as_bytes());
                    bytes.push(b'\n');
                }
                fs::write(&path, bytes).unwrap();
            }
            "mediation-digest" => {
                rewrite_jsonl_artifact(&root.join("mediation/model-calls.jsonl"), |call| {
                    json_object_mut(call).insert("completionDigest".to_owned(), s("0".repeat(64)));
                })
            }
            "mediation-hostseq" => {
                rewrite_jsonl_artifact(&root.join("mediation/model-calls.jsonl"), |call| {
                    json_object_mut(call).insert(
                        "hostRequestSeq".to_owned(),
                        perfectman_measurement_kernel::json::i(1),
                    );
                })
            }
            "row-operational-missing" => {
                fs::write(root.join("rows/row-operational.jsonl"), Vec::<u8>::new()).unwrap();
            }
            "row-operational-duplicate" => {
                let path = root.join("rows/row-operational.jsonl");
                let rows = parse_strict_jsonl(&fs::read(&path).unwrap()).unwrap();
                let mut bytes = Vec::new();
                for row in [&rows[0], &rows[0]] {
                    bytes.extend_from_slice(canonical_json(row).as_bytes());
                    bytes.push(b'\n');
                }
                fs::write(&path, bytes).unwrap();
            }
            "capability-world" => {
                rewrite_jsonl_artifact(&root.join("rows/capabilities.jsonl"), |capability| {
                    let inference = capability
                        .get("inferenceWorldId")
                        .and_then(Json::as_str)
                        .unwrap()
                        .to_owned();
                    json_object_mut(capability).insert("workloadWorldId".to_owned(), s(inference));
                })
            }
            "expectation-flip" => {
                mutate_json_object_file(&root.join("control/fixture-epoch-report.json"), |report| {
                    report.insert("expectationMet".to_owned(), Json::Bool(false));
                })
            }
            _ => unreachable!(),
        });
        assert!(result.is_err(), "{label} verified a cross-file attack");
    }
}

#[test]
fn consistently_reanchored_terminal_invalidation_hostseq_lie_fails() {
    let summary = inject_raw_attack(
        "terminal-invalidation-hostseq-lie",
        canonical_fixture_note_wire().replacen('{', "{ ", 1),
    );
    let invalidation_path = summary.output_root.join("invalidation/invalidation.json");
    let mut invalidation = parse_strict_json(&fs::read(&invalidation_path).unwrap()).unwrap();
    let original_seq = invalidation
        .get("firstObservingHostSeq")
        .and_then(Json::as_i64)
        .unwrap();
    json_object_mut(&mut invalidation).insert(
        "firstObservingHostSeq".to_owned(),
        perfectman_measurement_kernel::json::i(original_seq + 1),
    );
    write_json_artifact(&invalidation_path, &invalidation);
    mutate_json_object_file(&summary.output_root.join("seal/epoch-seal.json"), |seal| {
        seal.insert("invalidation".to_owned(), invalidation.clone());
    });
    refresh_seal_artifacts(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert!(
        error.detail_class.contains("invalidation") || error.detail_class.contains("terminal"),
        "unexpected classification {error}"
    );
}

fn write_host_records(root: &Path, records: &[Json]) {
    let mut bytes = Vec::new();
    for record in records {
        bytes.extend_from_slice(canonical_json(record).as_bytes());
        bytes.push(b'\n');
    }
    fs::write(root.join("transcript/host-witness.jsonl"), bytes).unwrap();
}

fn resynchronize_host_wire_hashes(root: &Path) {
    let raw = fs::read(root.join("transcript/frames.rawlen")).unwrap();
    let frames = split_raw_frames(&raw);
    let mut records =
        parse_strict_jsonl(&fs::read(root.join("transcript/host-witness.jsonl")).unwrap()).unwrap();
    assert_eq!(frames.len(), records.len());
    for (wire, record) in frames.iter().zip(records.iter_mut()) {
        let object = json_object_mut(record);
        object.insert("rawFrameSha256".to_owned(), s(sha256_hex(wire)));
        if let Some(Json::Object(_)) = object.get("frame") {
            object.insert("canonicalFrameSha256".to_owned(), s(sha256_hex(&wire[4..])));
        }
    }
    write_host_records(root, &records);
}

#[test]
fn consistently_reanchored_wire_order_removal_and_canonical_policy_lies_fail() {
    // A whitespace mutation is parseable JSON but not canonical witness wire.
    // Recompute both raw and canonical hash assertions so only the canonical-wire
    // semantic binding can reject the composition.
    let (_root, summary) = run_ops("wire-canonical-policy-lie", VALID_OPS, Expectation::Pass);
    let raw_path = summary.output_root.join("transcript/frames.rawlen");
    let raw = fs::read(&raw_path).unwrap();
    let mut frames = split_raw_frames(&raw);
    let body = frames[0][4..].to_vec();
    let mut noncanonical_body = b" ".to_vec();
    noncanonical_body.extend_from_slice(&body);
    let mut wire = (noncanonical_body.len() as u32).to_be_bytes().to_vec();
    wire.extend_from_slice(&noncanonical_body);
    frames[0] = wire;
    write_raw_frames(&summary.output_root, &frames);
    resynchronize_host_wire_hashes(&summary.output_root);
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(
        error.detail_class,
        "witness-output-binding-parse-status-lie"
    );

    // Move the first two wire frames and move their corresponding host records
    // with them. Raw/frame/hash binding remains exact, so only stream order can reject it.
    let (_root, summary) = run_ops(
        "wire-order-consistent-reanchor",
        VALID_OPS,
        Expectation::Pass,
    );
    let raw = fs::read(summary.output_root.join("transcript/frames.rawlen")).unwrap();
    let mut frames = split_raw_frames(&raw);
    frames.swap(0, 1);
    write_raw_frames(&summary.output_root, &frames);
    let mut records = parse_strict_jsonl(
        &fs::read(summary.output_root.join("transcript/host-witness.jsonl")).unwrap(),
    )
    .unwrap();
    records.swap(0, 1);
    write_host_records(&summary.output_root, &records);
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert!(
        error.detail_class.contains("stream-order") || error.detail_class.contains("witness-order"),
        "unexpected classification {error}"
    );

    // Remove the second wire frame and its corresponding host record together.
    // The count binding is consistent, but the remaining stream sequence has a gap.
    let (_root, summary) = run_ops(
        "wire-removal-consistent-reanchor",
        VALID_OPS,
        Expectation::Pass,
    );
    let raw = fs::read(summary.output_root.join("transcript/frames.rawlen")).unwrap();
    let mut frames = split_raw_frames(&raw);
    frames.remove(1);
    write_raw_frames(&summary.output_root, &frames);
    let mut records = parse_strict_jsonl(
        &fs::read(summary.output_root.join("transcript/host-witness.jsonl")).unwrap(),
    )
    .unwrap();
    records.remove(1);
    write_host_records(&summary.output_root, &records);
    rewrite_jsonl_artifact(
        &summary.output_root.join("mediation/model-calls.jsonl"),
        |call| {
            json_object_mut(call).insert(
                "hostRequestSeq".to_owned(),
                perfectman_measurement_kernel::json::i(2),
            );
        },
    );
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert!(
        error.detail_class.contains("stream-order") || error.detail_class.contains("witness-order"),
        "unexpected classification {error}"
    );
}

fn write_jsonl_values(path: &Path, rows: &[Json]) {
    let mut bytes = Vec::new();
    for row in rows {
        bytes.extend_from_slice(canonical_json(row).as_bytes());
        bytes.push(b'\n');
    }
    fs::write(path, bytes).unwrap();
}

#[test]
fn reanchored_row_key_attempt_and_journal_identity_attacks_fail() {
    let control = verify_after_artifact_mutation("row-identity-control", |_| {});
    assert!(control.is_ok(), "re-anchored positive control must verify");

    let rowkey_lie = verify_after_artifact_mutation("rowkey-preimage-lie", |root| {
        rewrite_jsonl_artifact(&root.join("rows/row-operational.jsonl"), |row| {
            let row_key = match row.get_mut("rowKey") {
                Some(value) => json_object_mut(value),
                None => panic!("operational row must contain rowKey"),
            };
            row_key.insert("experimentId".to_owned(), s("fixture-exp-lie"));
        });
    })
    .unwrap_err();
    assert_eq!(
        rowkey_lie.detail_class,
        "cross-file-row-key-preimage-mismatch"
    );

    let attempt_op_lie = verify_after_artifact_mutation("attempt-op-lie", |root| {
        rewrite_jsonl_artifact(&root.join("rows/row-operational.jsonl"), |row| {
            json_object_mut(row).insert(
                "attemptIndex".to_owned(),
                perfectman_measurement_kernel::json::i(1),
            );
        });
    })
    .unwrap_err();
    assert_eq!(
        attempt_op_lie.detail_class,
        "cross-file-row-attempt-index-mismatch"
    );

    let attempt_cap_lie = verify_after_artifact_mutation("attempt-cap-lie", |root| {
        rewrite_jsonl_artifact(&root.join("rows/capabilities.jsonl"), |capability| {
            json_object_mut(capability).insert(
                "attemptIndex".to_owned(),
                perfectman_measurement_kernel::json::i(1),
            );
        });
    })
    .unwrap_err();
    assert_eq!(
        attempt_cap_lie.detail_class,
        "cross-file-row-attempt-index-mismatch"
    );

    let journal_zero = verify_after_artifact_mutation("journaldigest-zero", |root| {
        rewrite_jsonl_artifact(&root.join("rows/row-operational.jsonl"), |row| {
            json_object_mut(row).insert("journalStateDigest".to_owned(), s("0".repeat(64)));
        });
    })
    .unwrap_err();
    assert_eq!(
        journal_zero.detail_class,
        "cross-file-journal-state-digest-mismatch"
    );
}

fn rewrite_lifecycle_branch(root: &Path, mode: &str) {
    let path = root.join("lifecycle/world-events.jsonl");
    let events = parse_strict_jsonl(&fs::read(&path).unwrap()).unwrap();
    let mut by_world: std::collections::BTreeMap<String, Vec<Json>> =
        std::collections::BTreeMap::new();
    for event in events {
        let world_id = event
            .get("worldId")
            .and_then(Json::as_str)
            .unwrap()
            .to_owned();
        by_world.entry(world_id).or_default().push(event);
    }
    let mut rewritten = Vec::new();
    for (_world_id, world_events) in by_world {
        let mut branch = match mode {
            "no-row" => world_events
                .into_iter()
                .filter(|event| {
                    !matches!(
                        event.get("toState").and_then(Json::as_str),
                        Some("row-open") | Some("row-closing") | Some("row-closed")
                    )
                })
                .collect::<Vec<_>>(),
            "failed-terminal" => world_events
                .into_iter()
                .filter(|event| {
                    !matches!(
                        event.get("toState").and_then(Json::as_str),
                        Some("row-closing")
                            | Some("row-closed")
                            | Some("stopping")
                            | Some("destroyed")
                    )
                })
                .collect::<Vec<_>>(),
            _ => unreachable!(),
        };
        for event in &mut branch {
            let to_state = event
                .get("toState")
                .and_then(Json::as_str)
                .unwrap_or("")
                .to_owned();
            match (mode, to_state.as_str()) {
                ("no-row", "stopping") | ("no-row", "failed-terminal") => {
                    json_object_mut(event).insert("fromState".to_owned(), s("ready"));
                }
                ("failed-terminal", "row-open") => {
                    json_object_mut(event).insert("toState".to_owned(), s("failed-terminal"));
                }
                ("failed-terminal", "quarantined-for-seal") => {
                    json_object_mut(event).insert("fromState".to_owned(), s("failed-terminal"));
                }
                _ => {}
            }
        }
        rewritten.extend(branch);
    }
    for (index, event) in rewritten.iter_mut().enumerate() {
        json_object_mut(event).insert(
            "eventSeq".to_owned(),
            perfectman_measurement_kernel::json::i(index as i64 + 1),
        );
    }
    write_jsonl_values(&path, &rewritten);
}

#[test]
fn reanchored_lifecycle_row_witness_terminal_ontology_attacks_fail() {
    let no_row =
        verify_after_artifact_mutation("lifecycle-no-row-branch-despite-witness-row", |root| {
            rewrite_lifecycle_branch(root, "no-row");
        })
        .unwrap_err();
    assert_eq!(
        no_row.detail_class,
        "cross-file-lifecycle-row-witness-incoherent"
    );

    let failed_pass =
        verify_after_artifact_mutation("lifecycle-failed-terminal-in-fixture-pass", |root| {
            rewrite_lifecycle_branch(root, "failed-terminal");
        })
        .unwrap_err();
    assert_eq!(
        failed_pass.detail_class,
        "cross-file-terminal-state-incoherent"
    );

    // A legal transition mutation still fails in isolation, demonstrating that
    // the new checks did not replace or weaken lifecycle-machine replay.
    let illegal = verify_after_artifact_mutation("lifecycle-illegal-control", |root| {
        rewrite_jsonl_artifact(&root.join("lifecycle/world-events.jsonl"), |event| {
            if event.get("eventSeq").and_then(Json::as_i64) == Some(1) {
                json_object_mut(event).insert("toState".to_owned(), s("sealed"));
            }
        });
    })
    .unwrap_err();
    assert_eq!(
        illegal.detail_class,
        "cross-file-lifecycle-transition-illegal"
    );

    // Nearby terminal composition: even when the terminal output is a
    // legitimate witness-replay attack, a serialized row capability cannot
    // coexist with lifecycle evidence whose worlds never opened that row.
    let (_attack_root, attack_summary) = run_ops(
        "lifecycle-no-row-in-attack-output",
        &attack_ops(r#"{"op":"replay-last-frame"}"#),
        Expectation::Attack(InvalidationReason::WitnessReplay),
    );
    verify_epoch_output(&attack_summary.output_root).unwrap();
    rewrite_lifecycle_branch(&attack_summary.output_root, "no-row");
    reanchor_epoch_output(&attack_summary.output_root);
    let attack_error = verify_epoch_output(&attack_summary.output_root).unwrap_err();
    assert_eq!(
        attack_error.detail_class,
        "cross-file-lifecycle-row-witness-incoherent"
    );
}

const TWO_CALL_OPS: &str = r#"{"op":"open-row","rowIndex":0},
{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"model-call","rowIndex":0,"inputOrdinal":2,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"close-row","rowIndex":0,"streamSeqOverride":null},
{"op":"finish"}"#;

fn write_model_calls(root: &Path, rows: &[Json]) {
    write_jsonl_values(&root.join("mediation/model-calls.jsonl"), rows);
}

#[test]
fn reanchored_mediation_ordinal_permutations_fail_and_multicall_control_passes() {
    let (_root, summary) = run_ops("twocall-positive-control", TWO_CALL_OPS, Expectation::Pass);
    verify_epoch_output(&summary.output_root).unwrap();
    let mediation_path = summary.output_root.join("mediation/model-calls.jsonl");
    let calls = parse_strict_jsonl(&fs::read(&mediation_path).unwrap()).unwrap();
    assert_eq!(calls.len(), 2);

    let (_root, summary) = run_ops("twocall-mediation-swapped", TWO_CALL_OPS, Expectation::Pass);
    let mediation_path = summary.output_root.join("mediation/model-calls.jsonl");
    let mut calls = parse_strict_jsonl(&fs::read(&mediation_path).unwrap()).unwrap();
    let first_seq = calls[0].get("hostRequestSeq").cloned().unwrap();
    let first_digest = calls[0].get("completionDigest").cloned().unwrap();
    let second_seq = calls[1].get("hostRequestSeq").cloned().unwrap();
    let second_digest = calls[1].get("completionDigest").cloned().unwrap();
    json_object_mut(&mut calls[0]).insert("hostRequestSeq".to_owned(), second_seq);
    json_object_mut(&mut calls[0]).insert("completionDigest".to_owned(), second_digest);
    json_object_mut(&mut calls[1]).insert("hostRequestSeq".to_owned(), first_seq);
    json_object_mut(&mut calls[1]).insert("completionDigest".to_owned(), first_digest);
    write_model_calls(&summary.output_root, &calls);
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(
        error.detail_class,
        "cross-file-model-call-ordinal-order-mismatch"
    );

    let (_root, summary) = run_ops(
        "twocall-mediation-reversed",
        TWO_CALL_OPS,
        Expectation::Pass,
    );
    let mediation_path = summary.output_root.join("mediation/model-calls.jsonl");
    let mut calls = parse_strict_jsonl(&fs::read(&mediation_path).unwrap()).unwrap();
    calls.reverse();
    for (index, call) in calls.iter_mut().enumerate() {
        json_object_mut(call).insert(
            "modelCallOrdinal".to_owned(),
            perfectman_measurement_kernel::json::i(index as i64 + 1),
        );
    }
    write_model_calls(&summary.output_root, &calls);
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(
        error.detail_class,
        "cross-file-model-call-ordinal-order-mismatch"
    );
}

fn nested_object_mut<'a>(
    value: &'a mut Json,
    path: &[&str],
) -> &'a mut std::collections::BTreeMap<String, Json> {
    if path.is_empty() {
        return json_object_mut(value);
    }
    let child = json_object_mut(value)
        .get_mut(path[0])
        .expect("nested capability-report path");
    nested_object_mut(child, &path[1..])
}

fn verify_capability_report_semantic_mutation(
    label: &str,
    mutate: impl Fn(&mut Json),
) -> Result<(), perfectman_measurement_kernel::error::KernelError> {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    let path = summary.output_root.join("control/capability-report.json");
    let mut report = parse_strict_json(&fs::read(&path).unwrap()).unwrap();
    mutate(&mut report);
    let digest = capability_digest(&report).unwrap();
    json_object_mut(&mut report).insert("reportDigest".to_owned(), s(digest));
    write_json_artifact(&path, &report);
    reanchor_epoch_output(&summary.output_root);
    verify_epoch_output(&summary.output_root)
}

#[test]
fn reanchored_cpu_guest_and_filesystem_capability_contradictions_fail() {
    let control =
        verify_capability_report_semantic_mutation("capability-dependency-control", |_| {});
    assert!(
        control.is_ok(),
        "re-anchored capability control must verify"
    );

    for (label, leaf) in [
        ("cpu-fixture-synthetic-unavailable", "available"),
        ("cpu-fixture-synthetic-unusable", "usable"),
    ] {
        let result = verify_capability_report_semantic_mutation(label, move |report| {
            nested_object_mut(report, &["cpuMeters", "fixtureSynthetic"])
                .insert(leaf.to_owned(), Json::Bool(false));
        })
        .unwrap_err();
        assert_eq!(
            result.detail_class,
            "cross-file-capability-report-incoherent"
        );
    }

    let guest =
        verify_capability_report_semantic_mutation("cpu-guest-diagnostic-false", |report| {
            nested_object_mut(report, &["cpuMeters", "guestSelfReport"])
                .insert("diagnosticOnly".to_owned(), Json::Bool(false));
        })
        .unwrap_err();
    assert_eq!(
        guest.detail_class,
        "cross-file-capability-report-incoherent"
    );

    for key in [
        "exclusiveCreate",
        "noFollowOpen",
        "appendMode",
        "hardLinkCountObservation",
        "fsync",
        "controlledDirectoryValidation",
    ] {
        let result =
            verify_capability_report_semantic_mutation("filesystem-safety-false", move |report| {
                nested_object_mut(report, &["filesystem"])
                    .insert(key.to_owned(), Json::Bool(false));
            })
            .unwrap_err();
        assert_eq!(
            result.detail_class,
            "cross-file-capability-report-incoherent"
        );
    }
}

fn verify_inventory_class_mutation(
    label: &str,
    key: &str,
    value: &str,
) -> perfectman_measurement_kernel::error::KernelError {
    let (_root, summary) = run_ops(label, VALID_OPS, Expectation::Pass);
    mutate_json_object_file(
        &summary.output_root.join("control/artifact-inventory.json"),
        |inventory| {
            let Some(Json::Array(entries)) = inventory.get_mut("entries") else {
                panic!("inventory entries must be array")
            };
            for entry in entries {
                json_object_mut(entry).insert(key.to_owned(), s(value));
            }
        },
    );
    reanchor_epoch_output(&summary.output_root);
    verify_epoch_output(&summary.output_root).unwrap_err()
}

#[test]
fn reanchored_inventory_provenance_and_custody_overclaims_fail() {
    let custody = verify_inventory_class_mutation(
        "inventory-custody-overclaim",
        "custodyClass",
        "immutable-git-object",
    );
    assert_eq!(
        custody.detail_class,
        "cross-file-inventory-class-incoherent"
    );
    let provenance = verify_inventory_class_mutation(
        "inventory-provenance-overclaim",
        "provenanceClass",
        "revision-pinned-download",
    );
    assert_eq!(
        provenance.detail_class,
        "cross-file-inventory-class-incoherent"
    );

    // Nearby composition: even if the two class enum values remain the exact
    // synthetic fixture values, invention of recipe/double-build evidence is
    // still an impossible v1 fixture provenance strengthening.
    let build_evidence =
        verify_after_artifact_mutation("inventory-build-evidence-overclaim", |root| {
            let inventory_path = root.join("control/artifact-inventory.json");
            let mut inventory = parse_strict_json(&fs::read(&inventory_path).unwrap()).unwrap();
            if let Some(Json::Array(entries)) = inventory.get_mut("entries") {
                for entry in entries {
                    json_object_mut(entry).insert(
                    "build".to_owned(),
                    obj([
                        (
                            "recipeSha256",
                            s("1111111111111111111111111111111111111111111111111111111111111111"),
                        ),
                        ("builderVersion", s("fixture-builder-v1")),
                        ("doubleBuildEqual", Json::Bool(true)),
                    ]),
                );
                }
            }
            write_json_artifact(&inventory_path, &inventory);
            reanchor_epoch_output(root);
        })
        .unwrap_err();
    assert_eq!(
        build_evidence.detail_class,
        "cross-file-inventory-class-incoherent"
    );
}

const ZERO_CALL_OPS: &str = r#"{"op":"open-row","rowIndex":0},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"close-row","rowIndex":0,"streamSeqOverride":null},
{"op":"finish"}"#;

#[test]
fn zero_call_control_passes_but_no_open_ack_pass_closure_fails() {
    let (_root, summary) = run_ops(
        "zero-call-positive-control",
        ZERO_CALL_OPS,
        Expectation::Pass,
    );
    verify_epoch_output(&summary.output_root).unwrap();
    let rows = parse_strict_jsonl(
        &fs::read(summary.output_root.join("rows/row-operational.jsonl")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        rows[0].get("hostAcceptedModelCalls").and_then(Json::as_i64),
        Some(0)
    );
    assert!(
        fs::read(summary.output_root.join("mediation/model-calls.jsonl"))
            .unwrap()
            .is_empty()
    );

    let (_root, summary) = run_ops(
        "no-openack-zero-call-complete-close",
        ZERO_CALL_OPS,
        Expectation::Pass,
    );
    let mut records = parse_strict_jsonl(
        &fs::read(summary.output_root.join("transcript/host-witness.jsonl")).unwrap(),
    )
    .unwrap();
    records.remove(0);
    for (index, record) in records.iter_mut().enumerate() {
        let Some(frame) = json_object_mut(record).get_mut("frame") else {
            panic!("zero-call records must retain embedded frames")
        };
        json_object_mut(frame).insert(
            "streamSeq".to_owned(),
            perfectman_measurement_kernel::json::i(index as i64 + 1),
        );
    }
    write_host_records(&summary.output_root, &records);
    let mut frames = Vec::new();
    for record in &records {
        let body = canonical_json(record.get("frame").expect("embedded frame"));
        let mut wire = (body.len() as u32).to_be_bytes().to_vec();
        wire.extend_from_slice(body.as_bytes());
        frames.push(wire);
    }
    write_raw_frames(&summary.output_root, &frames);
    resynchronize_host_wire_hashes(&summary.output_root);
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-witness-count-mismatch");
}

#[test]
fn positive_multirow_multicall_control_verifies() {
    let row0 = r#"{"op":"open-row","rowIndex":0},
{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"model-call","rowIndex":0,"inputOrdinal":2,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"close-row","rowIndex":0,"streamSeqOverride":null}"#;
    let row1 = r#"{"op":"open-row","rowIndex":1},
{"op":"model-call","rowIndex":1,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"model-call","rowIndex":1,"inputOrdinal":2,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":1,"streamSeqOverride":null},
{"op":"close-row","rowIndex":1,"streamSeqOverride":null}"#;
    let script = script_text_with_rows(
        2,
        &format!("{row0},{row1},{{\"op\":\"finish\"}}"),
        1_000_000,
        10_000_000,
    );
    let (_root, mut config) = write_case_text("multirow-multicall-positive", script);
    config.expect = Expectation::Pass;
    let summary = run_fixture_epoch(&config).unwrap();
    verify_epoch_output(&summary.output_root).unwrap();
    assert_eq!(
        parse_strict_jsonl(&fs::read(summary.output_root.join("rows/capabilities.jsonl")).unwrap())
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        parse_strict_jsonl(
            &fs::read(summary.output_root.join("mediation/model-calls.jsonl")).unwrap()
        )
        .unwrap()
        .len(),
        4
    );
}

fn costed_row_operations(row_index: usize, costed: bool) -> String {
    let mut operations = vec![format!(r#"{{"op":"open-row","rowIndex":{row_index}}}"#)];
    if costed {
        operations.push(format!(
            r#"{{"op":"scenario-event","rowIndex":{row_index},"eventOrdinal":1,"streamSeqOverride":null}}"#
        ));
        for input_ordinal in 1..=2 {
            operations.push(format!(
                r#"{{"op":"model-call","rowIndex":{row_index},"inputOrdinal":{input_ordinal},"streamSeqOverride":null,"authTagMutation":false}}"#
            ));
        }
    }
    operations.push(format!(
        r#"{{"op":"scenario-complete","rowIndex":{row_index},"streamSeqOverride":null}}"#
    ));
    operations.push(format!(
        r#"{{"op":"close-row","rowIndex":{row_index},"streamSeqOverride":null}}"#
    ));
    operations.join(",\n")
}

fn run_costed_multirow_positive(
    label: &str,
    second_row_zero_cost: bool,
) -> perfectman_measurement_kernel::fixture_epoch::FixtureEpochSummary {
    let ops = format!(
        "{},\n{},\n{{\"op\":\"finish\"}}",
        costed_row_operations(0, true),
        costed_row_operations(1, !second_row_zero_cost)
    );
    let script = script_text_with_rows(2, &ops, 1_000_000, 10_000_000);
    let (_root, mut config) = write_case_text(label, script);
    config.expect = Expectation::Pass;
    let summary = run_fixture_epoch(&config).unwrap();
    verify_epoch_output(&summary.output_root).unwrap();
    summary
}

#[test]
fn consistently_reanchored_multirow_cpu_regression_permutation_and_equal_boundary() {
    let summary = run_costed_multirow_positive("costed-multirow-cpu-positive-control", false);
    let rows = parse_strict_jsonl(
        &fs::read(summary.output_root.join("rows/row-operational.jsonl")).unwrap(),
    )
    .unwrap();
    assert_eq!(rows.len(), 2);
    for (index, scientific, workload, host) in [
        (0usize, 2003i64, 25i64, 2031i64),
        (1usize, 4006i64, 50i64, 4062i64),
    ] {
        assert_eq!(
            operational_cpu_value(&rows[index], "scientific-row-start-inference-budget"),
            scientific
        );
        assert_eq!(
            operational_cpu_value(&rows[index], "operational-workload-cost"),
            workload
        );
        assert_eq!(
            operational_cpu_value(&rows[index], "host-protection-cap"),
            host
        );
    }

    let regression = run_costed_multirow_positive("cpu-cumulative-regression-evidence", false);
    rewrite_operational_rows(&regression.output_root, |rows| {
        set_operational_cpu_value(&mut rows[1], "scientific-row-start-inference-budget", 2002);
        set_operational_cpu_value(&mut rows[1], "operational-workload-cost", 24);
        set_operational_cpu_value(&mut rows[1], "host-protection-cap", 2030);
    });
    reanchor_epoch_output(&regression.output_root);
    let error = verify_epoch_output(&regression.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-cpu-cumulative-regression");

    let permuted = run_costed_multirow_positive("cpu-row-close-order-permutation", false);
    rewrite_operational_rows(&permuted.output_root, |rows| rows.reverse());
    reanchor_epoch_output(&permuted.output_root);
    let error = verify_epoch_output(&permuted.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-row-close-order-mismatch");

    let equal = run_costed_multirow_positive("cpu-equal-cumulative-boundary-control", true);
    verify_epoch_output(&equal.output_root).unwrap();
    let equal_rows = parse_strict_jsonl(
        &fs::read(equal.output_root.join("rows/row-operational.jsonl")).unwrap(),
    )
    .unwrap();
    assert_eq!(equal_rows.len(), 2);
    for class in [
        "scientific-row-start-inference-budget",
        "operational-workload-cost",
        "host-protection-cap",
    ] {
        assert_eq!(
            operational_cpu_value(&equal_rows[0], class),
            operational_cpu_value(&equal_rows[1], class),
            "zero-cost second row must preserve exact cumulative equality for {class}"
        );
    }
}

#[test]
fn consistently_reanchored_interleaved_active_rows_fail() {
    // Keep every per-stream sequence, mediation hostSeq projection, digest,
    // inventory entry, and seal consistently reanchored, but move the second
    // row's open acknowledgement before the first row closes. The v1 runtime
    // admits only one active row, so this is impossible evidence even though
    // the row-close ledger itself remains coherent.
    let summary = run_costed_multirow_positive("active-row-overlap-control", false);
    let raw = fs::read(summary.output_root.join("transcript/frames.rawlen")).unwrap();
    let frames = split_raw_frames(&raw);
    let mut records = parse_strict_jsonl(
        &fs::read(summary.output_root.join("transcript/host-witness.jsonl")).unwrap(),
    )
    .unwrap();
    assert_eq!(frames.len(), 12);
    assert_eq!(records.len(), 12);
    let order = [0usize, 6, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11];
    let reordered_frames = order
        .iter()
        .map(|index| frames[*index].clone())
        .collect::<Vec<_>>();
    let reordered_records = order
        .iter()
        .map(|index| records[*index].clone())
        .collect::<Vec<_>>();
    write_raw_frames(&summary.output_root, &reordered_frames);
    records = reordered_records;
    write_host_records(&summary.output_root, &records);

    let old_to_new = [0i64, 1, 3, 4, 5, 6, 7, 2, 8, 9, 10, 11, 12];
    rewrite_jsonl_artifact(
        &summary.output_root.join("mediation/model-calls.jsonl"),
        |call| {
            let old = call.get("hostRequestSeq").and_then(Json::as_i64).unwrap() as usize;
            json_object_mut(call).insert(
                "hostRequestSeq".to_owned(),
                perfectman_measurement_kernel::json::i(old_to_new[old]),
            );
        },
    );
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-witness-active-row-overlap");
}

fn run_multirow_multicall_positive(
    label: &str,
) -> perfectman_measurement_kernel::fixture_epoch::FixtureEpochSummary {
    let row0 = r#"{"op":"open-row","rowIndex":0},
{"op":"model-call","rowIndex":0,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"model-call","rowIndex":0,"inputOrdinal":2,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":0,"streamSeqOverride":null},
{"op":"close-row","rowIndex":0,"streamSeqOverride":null}"#;
    let row1 = r#"{"op":"open-row","rowIndex":1},
{"op":"model-call","rowIndex":1,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false},
{"op":"model-call","rowIndex":1,"inputOrdinal":2,"streamSeqOverride":null,"authTagMutation":false},
{"op":"scenario-complete","rowIndex":1,"streamSeqOverride":null},
{"op":"close-row","rowIndex":1,"streamSeqOverride":null}"#;
    let script = script_text_with_rows(
        2,
        &format!("{row0},{row1},{{\"op\":\"finish\"}}"),
        1_000_000,
        10_000_000,
    );
    let (_root, mut config) = write_case_text(label, script);
    config.expect = Expectation::Pass;
    let summary = run_fixture_epoch(&config).unwrap();
    verify_epoch_output(&summary.output_root).unwrap();
    summary
}

fn rebuild_witness_wire_from_embedded_frames(root: &Path) {
    let records =
        parse_strict_jsonl(&fs::read(root.join("transcript/host-witness.jsonl")).unwrap()).unwrap();
    let mut frames = Vec::new();
    for record in &records {
        let body = canonical_json(record.get("frame").expect("pass frames must be embedded"));
        let mut wire = (body.len() as u32).to_be_bytes().to_vec();
        wire.extend_from_slice(body.as_bytes());
        frames.push(wire);
    }
    write_raw_frames(root, &frames);
}

fn rewrite_frame_streams_contiguously(records: &mut [Json]) {
    let mut next_by_stream: std::collections::BTreeMap<String, i64> =
        std::collections::BTreeMap::new();
    for record in records {
        let frame = json_object_mut(record)
            .get_mut("frame")
            .expect("pass host record must embed a frame");
        let stream_id = frame
            .get("streamId")
            .and_then(Json::as_str)
            .expect("frame stream id")
            .to_owned();
        let next = next_by_stream.entry(stream_id).or_insert(1);
        json_object_mut(frame).insert(
            "streamSeq".to_owned(),
            perfectman_measurement_kernel::json::i(*next),
        );
        *next += 1;
    }
}

fn rewrite_shared_world_pair_multirow_attack(root: &Path, rewrite_witness_stream: bool) {
    let capability_path = root.join("rows/capabilities.jsonl");
    let mut capabilities = parse_strict_jsonl(&fs::read(&capability_path).unwrap()).unwrap();
    assert_eq!(capabilities.len(), 2);
    let first_workload = capabilities[0]
        .get("workloadWorldId")
        .and_then(Json::as_str)
        .unwrap()
        .to_owned();
    let first_inference = capabilities[0]
        .get("inferenceWorldId")
        .and_then(Json::as_str)
        .unwrap()
        .to_owned();
    let second_row = capabilities[1]
        .get("rowId")
        .and_then(Json::as_str)
        .unwrap()
        .to_owned();
    json_object_mut(&mut capabilities[1]).insert("workloadWorldId".to_owned(), s(&first_workload));
    json_object_mut(&mut capabilities[1])
        .insert("inferenceWorldId".to_owned(), s(&first_inference));
    write_jsonl_values(&capability_path, &capabilities);

    if rewrite_witness_stream {
        let transcript_path = root.join("transcript/host-witness.jsonl");
        let mut records = parse_strict_jsonl(&fs::read(&transcript_path).unwrap()).unwrap();
        for record in &mut records {
            let frame_row = record
                .get("frame")
                .and_then(|frame| frame.get("rowId"))
                .and_then(Json::as_str)
                .unwrap_or("")
                .to_owned();
            if frame_row == second_row {
                let frame = json_object_mut(record)
                    .get_mut("frame")
                    .expect("host record must embed a frame");
                json_object_mut(frame).insert("worldId".to_owned(), s(&first_workload));
                json_object_mut(frame).insert(
                    "streamId".to_owned(),
                    s(format!("{first_workload}:workload-events")),
                );
            }
        }
        rewrite_frame_streams_contiguously(&mut records);
        write_host_records(root, &records);
        rebuild_witness_wire_from_embedded_frames(root);
        resynchronize_host_wire_hashes(root);
    }
    reanchor_epoch_output(root);
}

#[test]
fn consistently_reanchored_unmediated_and_missing_witness_model_calls_fail() {
    // Positive control: two valid calls, two mediated rows, operational count two.
    let (_root, summary) = run_ops(
        "projection-exact-positive-control",
        TWO_CALL_OPS,
        Expectation::Pass,
    );
    verify_epoch_output(&summary.output_root).unwrap();

    // Remove only the second mediation row and lower the operational count to
    // match the incomplete mediation projection. The two valid witness calls
    // remain, so this tests projection completeness rather than stale digests.
    let (_root, summary) = run_ops(
        "unmediated-extra-valid-model-call",
        TWO_CALL_OPS,
        Expectation::Pass,
    );
    let mediation_path = summary.output_root.join("mediation/model-calls.jsonl");
    let mut calls = parse_strict_jsonl(&fs::read(&mediation_path).unwrap()).unwrap();
    assert_eq!(calls.len(), 2);
    calls.pop();
    write_model_calls(&summary.output_root, &calls);
    rewrite_jsonl_artifact(
        &summary.output_root.join("rows/row-operational.jsonl"),
        |row| {
            json_object_mut(row).insert(
                "hostAcceptedModelCalls".to_owned(),
                perfectman_measurement_kernel::json::i(1),
            );
        },
    );
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(
        error.detail_class, "cross-file-model-call-projection-mismatch",
        "unexpected classification {error}"
    );

    // Inverse control: remove the second valid witness request while mediation
    // and operational counts still assert two accepted calls. The row's own
    // scenario completion evidence exposes the contradiction.
    let (_root, summary) = run_ops(
        "missing-witness-inverse-control",
        TWO_CALL_OPS,
        Expectation::Pass,
    );
    let transcript_path = summary.output_root.join("transcript/host-witness.jsonl");
    let mut records = parse_strict_jsonl(&fs::read(&transcript_path).unwrap()).unwrap();
    let second_call_position = records
        .iter()
        .position(|record| {
            record
                .get("frame")
                .and_then(|frame| frame.get("witnessKind"))
                .and_then(Json::as_str)
                == Some("model-call-request")
                && record
                    .get("frame")
                    .and_then(|frame| frame.get("streamSeq"))
                    .and_then(Json::as_i64)
                    == Some(3)
        })
        .expect("two-call transcript must contain a second model call");
    records.remove(second_call_position);
    rewrite_frame_streams_contiguously(&mut records);
    write_host_records(&summary.output_root, &records);
    rebuild_witness_wire_from_embedded_frames(&summary.output_root);
    resynchronize_host_wire_hashes(&summary.output_root);
    reanchor_epoch_output(&summary.output_root);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-witness-count-mismatch");
}

#[test]
fn consistently_reanchored_shared_world_pair_and_orphan_lifecycle_fail() {
    // Pairwise-disjoint two-row positive control remains valid.
    let summary = run_multirow_multicall_positive("pairwise-disjoint-multirow-positive");
    verify_epoch_output(&summary.output_root).unwrap();

    // The blocker composition: point row 2 at row 1's workload/inference pair,
    // rewrite every row-2 witness frame into that same workload stream with
    // contiguous stream sequence, and consistently re-anchor raw frames,
    // transcript chain, artifact inventory, and seal. Worlds 4/5 still contain
    // complete row lifecycle branches despite no longer being referenced.
    let summary = run_multirow_multicall_positive("shared-world-pair-multirow");
    rewrite_shared_world_pair_multirow_attack(&summary.output_root, true);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.detail_class, "cross-file-world-custody-pair-reuse");

    // Nearby control: the same capability rewrite without rewriting witness
    // stream scope must still fail, showing that the attack above exercises the
    // intended coherent-stream composition rather than an unrelated parse error.
    let summary = run_multirow_multicall_positive("shared-world-pair-no-witness-rewrite");
    rewrite_shared_world_pair_multirow_attack(&summary.output_root, false);
    assert!(verify_epoch_output(&summary.output_root).is_err());

    // Unused worlds carrying complete row lifecycle branches are rejected even
    // when their world specifications and events are otherwise schema-valid.
    let summary = run_multirow_multicall_positive("unused-world-lifecycle-branches");
    let specs_path = summary.output_root.join("control/world-specs.jsonl");
    let mut specs = parse_strict_jsonl(&fs::read(&specs_path).unwrap()).unwrap();
    let mut extra_specs = Vec::new();
    for (source_index, world_id) in [
        (2usize, "fixture-world-6-workload"),
        (3usize, "fixture-world-7-inference"),
    ] {
        let mut spec = specs[source_index].clone();
        json_object_mut(&mut spec).insert("worldId".to_owned(), s(world_id));
        extra_specs.push(spec);
    }
    specs.extend(extra_specs);
    write_jsonl_values(&specs_path, &specs);

    let events_path = summary.output_root.join("lifecycle/world-events.jsonl");
    let mut events = parse_strict_jsonl(&fs::read(&events_path).unwrap()).unwrap();
    let source_events = events.clone();
    for (source_world, extra_world) in [
        ("fixture-world-4-workload", "fixture-world-6-workload"),
        ("fixture-world-5-inference", "fixture-world-7-inference"),
    ] {
        for event in source_events
            .iter()
            .filter(|event| event.get("worldId").and_then(Json::as_str) == Some(source_world))
            .cloned()
        {
            let mut event = event;
            json_object_mut(&mut event).insert("worldId".to_owned(), s(extra_world));
            events.push(event);
        }
    }
    for (index, event) in events.iter_mut().enumerate() {
        json_object_mut(event).insert(
            "eventSeq".to_owned(),
            perfectman_measurement_kernel::json::i(index as i64 + 1),
        );
    }
    write_jsonl_values(&events_path, &events);
    reanchor_epoch_output(&summary.output_root);
    assert!(verify_epoch_output(&summary.output_root).is_err());
}

#[cfg(unix)]
fn make_fifo(path: &Path) {
    let status = std::process::Command::new("mkfifo")
        .arg(path)
        .status()
        .unwrap();
    assert!(status.success(), "mkfifo failed for {path:?}");
}

fn copy_tree_exact_for_test(source: &Path, destination: &Path) {
    fs::create_dir(destination).unwrap();
    fs::set_permissions(destination, fs::metadata(source).unwrap().permissions()).unwrap();
    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        let meta = fs::symlink_metadata(&source_path).unwrap();
        if meta.is_dir() {
            copy_tree_exact_for_test(&source_path, &destination_path);
        } else {
            fs::copy(&source_path, &destination_path).unwrap();
        }
    }
}

#[cfg(unix)]
#[test]
fn fifo_and_nonregular_controlled_files_fail_promptly_and_regular_custody_controls_pass() {
    // Regular-file input control.
    let (root, config) = write_case("input-regular-positive-control", VALID_OPS);
    let inventory =
        parse_inventory(parse_strict_json(&fs::read(&config.inventory_path).unwrap()).unwrap())
            .unwrap();
    verify_inventory_files(&inventory, &root).unwrap();

    // FIFO input is rejected by metadata-before-open as a typed nonregular
    // inventory error; it must not block in open.
    fs::remove_file(root.join("synthetic-input.bin")).unwrap();
    make_fifo(&root.join("synthetic-input.bin"));
    let error = verify_inventory_files(&inventory, &root).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::InventoryNonregularEntry);
    assert_eq!(error.detail_class, "inventory-entry-not-regular");

    // Directory input remains a typed nonregular rejection.
    let (root, config) = write_case("input-directory-control", VALID_OPS);
    let inventory =
        parse_inventory(parse_strict_json(&fs::read(&config.inventory_path).unwrap()).unwrap())
            .unwrap();
    fs::remove_file(root.join("synthetic-input.bin")).unwrap();
    fs::create_dir(root.join("synthetic-input.bin")).unwrap();
    let error = verify_inventory_files(&inventory, &root).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::InventoryNonregularEntry);

    // Exact byte/mode copy of a regular-file output tree remains a positive
    // verification control; this is not claimed as ownership proof.
    let (_root, summary) = run_ops("output-copy-positive-control", VALID_OPS, Expectation::Pass);
    let copied = unique_root("output-copy-positive-copy");
    copy_tree_exact_for_test(&summary.output_root, &copied);
    verify_epoch_output(&copied).unwrap();

    // FIFO output artifact read is rejected promptly before open/read can block.
    let (_root, summary) = run_ops("output-fifo-prompt-control", VALID_OPS, Expectation::Pass);
    let capability_path = summary.output_root.join("control/capability-report.json");
    fs::remove_file(&capability_path).unwrap();
    make_fifo(&capability_path);
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::OutputCustodyViolation);
    assert!(
        error.detail_class.contains("nonregular"),
        "FIFO output was not typed as nonregular: {error}"
    );

    // Symlink and directory output substitution remain fail-closed.
    let (_root, summary) = run_ops("output-symlink-control", VALID_OPS, Expectation::Pass);
    let capability_path = summary.output_root.join("control/capability-report.json");
    let target = summary
        .output_root
        .join("control/fixture-epoch-report.json");
    fs::remove_file(&capability_path).unwrap();
    std::os::unix::fs::symlink(target, &capability_path).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputCustodyViolation
    );

    let (_root, summary) = run_ops("output-directory-control", VALID_OPS, Expectation::Pass);
    let capability_path = summary.output_root.join("control/capability-report.json");
    fs::remove_file(&capability_path).unwrap();
    fs::create_dir(&capability_path).unwrap();
    assert_eq!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputCustodyViolation
    );

    // External hard-link custody remains rejected after the regular file is
    // readable; the artifact walker reaches its hard-link check.
    let (_root, summary) = run_ops("output-hardlink-control", VALID_OPS, Expectation::Pass);
    let outside = unique_root("output-hardlink-outside");
    fs::hard_link(
        summary.output_root.join("control/capability-report.json"),
        &outside,
    )
    .unwrap();
    let error = verify_epoch_output(&summary.output_root).unwrap_err();
    assert_eq!(error.detail_class, "output-hardlink-custody");
}

fn mutate_schema_version_lexeme(root: &Path, relative: &str, spelling: &str) {
    let path = root.join(relative);
    let text = fs::read_to_string(&path).unwrap();
    let mutated = text.replacen(
        "\"schemaVersion\":1",
        &format!("\"schemaVersion\":{spelling}"),
        1,
    );
    assert_ne!(
        text, mutated,
        "{relative} did not contain an integer schemaVersion"
    );
    fs::write(&path, mutated).unwrap();
}

fn refresh_transcript_metadata_after_lexical_mutation(root: &Path) {
    let bytes = fs::read(root.join("transcript/host-witness.jsonl")).unwrap();
    mutate_json_object_file(&root.join("seal/epoch-seal.json"), |seal| {
        let Some(Json::Object(transcript)) = seal.get_mut("transcript") else {
            panic!("seal transcript must be object")
        };
        transcript.insert(
            "bytes".to_owned(),
            perfectman_measurement_kernel::json::i(bytes.len() as i64),
        );
        transcript.insert("sha256".to_owned(), s(sha256_hex(&bytes)));
    });
}

#[test]
fn decimal_and_exponent_integer_spellings_fail_in_every_final_artifact_class() {
    let artifacts = [
        "control/artifact-inventory.json",
        "control/capability-report.json",
        "control/fixture-epoch-report.json",
        "control/schema-bundle.json",
        "control/world-specs.jsonl",
        "lifecycle/world-events.jsonl",
        "mediation/model-calls.jsonl",
        "rows/capabilities.jsonl",
        "rows/row-operational.jsonl",
    ];
    for spelling in ["1.0", "1e0"] {
        for relative in artifacts {
            let result = verify_after_artifact_mutation("decimal-integer-artifact", move |root| {
                mutate_schema_version_lexeme(root, relative, spelling);
            });
            assert!(
                result.is_err(),
                "{relative} accepted integer spelled {spelling}"
            );
        }

        let result = verify_after_artifact_mutation("decimal-integer-transcript", move |root| {
            mutate_schema_version_lexeme(root, "transcript/host-witness.jsonl", spelling);
            refresh_transcript_metadata_after_lexical_mutation(root);
        });
        assert!(
            result.is_err(),
            "host transcript accepted integer spelled {spelling}"
        );

        // The seal is the root document and is not a member of its own artifact
        // list; mutate it directly after generation. This is still the exact
        // abstractly equivalent consistent instance because canonical numeric
        // semantics are unchanged.
        let (_root, summary) = run_ops("decimal-integer-seal", VALID_OPS, Expectation::Pass);
        mutate_schema_version_lexeme(&summary.output_root, "seal/epoch-seal.json", spelling);
        assert!(verify_epoch_output(&summary.output_root).is_err());

        let attack = r#"{"op":"open-row","rowIndex":0},
{"op":"scenario-event","rowIndex":0,"eventOrdinal":1,"streamSeqOverride":null},
{"op":"replay-last-frame"}"#
            .to_owned();
        let (_root, summary) = run_ops(
            "decimal-integer-invalidation",
            &attack,
            Expectation::Attack(InvalidationReason::WitnessReplay),
        );
        mutate_schema_version_lexeme(
            &summary.output_root,
            "invalidation/invalidation.json",
            spelling,
        );
        refresh_seal_artifacts(&summary.output_root);
        assert!(verify_epoch_output(&summary.output_root).is_err());
    }
}
