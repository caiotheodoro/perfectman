use perfectman_measurement_kernel::cpu::CpuLedger;
use perfectman_measurement_kernel::error::InvalidationReason;
use perfectman_measurement_kernel::fixture_epoch::{
    run_fixture_epoch, Expectation, FixtureEpochConfig,
};
use perfectman_measurement_kernel::inventory::{
    parse_inventory, validate_controlled_relative_path, verify_inventory_files,
};
use perfectman_measurement_kernel::json::{canonical_json, obj, parse_strict_json, s, Json};
use perfectman_measurement_kernel::row::RowKey;
use perfectman_measurement_kernel::schema::validate_embedded_schema;
use perfectman_measurement_kernel::seal::verify_epoch_output;
use perfectman_measurement_kernel::sha256::sha256_hex;
use perfectman_measurement_kernel::witness::validate_witness_frame;
use perfectman_measurement_kernel::world::{
    FirecrackerBackendStub, WorldBackend, WorldRole, WorldState,
};
use std::fs;
use std::path::PathBuf;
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
fn strict_json_rejects_duplicate_nested_keys_and_non_integer_numbers() {
    let duplicate = br#"{"outer":{"x":1,"x":2}}"#;
    let error = parse_strict_json(duplicate).unwrap_err();
    assert_eq!(error.reason, InvalidationReason::DuplicateJsonKey);
    let float = br#"{"x":1.5}"#;
    assert_eq!(
        parse_strict_json(float).unwrap_err().reason,
        InvalidationReason::TypeMismatch
    );
    let overflow = br#"{"x":9223372036854775808}"#;
    assert_eq!(
        parse_strict_json(overflow).unwrap_err().reason,
        InvalidationReason::TypeMismatch
    );
}

#[test]
fn schema_and_rust_witness_validation_agree_on_positive_and_foreign_field() {
    let valid = obj([
        ("schemaVersion", perfectman_measurement_kernel::json::i(1)),
        ("kind", s("perfectman-witness-frame-v1")),
        ("epochId", s("epoch-test")),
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
        format!(
            r#"{{"op":"open-row","rowIndex":0}},{{"op":"inject-raw-frame","rawJson":{}}}"#,
            canonical_json(&Json::String(raw.to_owned()))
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
}

#[test]
fn closed_world_reuse_is_typed_as_world_reuse() {
    let mut backend = perfectman_measurement_kernel::world::FixtureBackend::default();
    let mut world = backend
        .create_world(
            "epoch-test",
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
    // with scientific budget still available, cumulative inference cost crossing
    // the hard cap invalidates as host-protection, not scientific exhaustion.
    let cap_ops = format!(
        "{},{}",
        single_row_ops(0),
        r#"{"op":"open-row","rowIndex":1},
{"op":"model-call","rowIndex":1,"inputOrdinal":1,"streamSeqOverride":null,"authTagMutation":false}"#
    );
    let cap_script = script_text_with_rows(2, &cap_ops, 1_000_000, 1002);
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
    assert!(matches!(
        verify_epoch_output(&summary.output_root)
            .unwrap_err()
            .reason,
        InvalidationReason::OutputReplaced | InvalidationReason::SealMismatch
    ));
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
