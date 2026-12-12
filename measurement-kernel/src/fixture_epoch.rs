use crate::capability::{capability_digest, generate_capability_report};
use crate::cpu::CpuLedger;
use crate::custody::OutputCustody;
use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::inventory::{
    inventory_input_root, parse_inventory, validate_inventory_input_root_anchor,
    verify_inventory_files, ArtifactInventory, InventoryEntry,
};
use crate::json::{
    arr, b, canonical_json, exact_keys, i, obj, parse_strict_json, required_bool, required_i64,
    required_string, s, Json,
};
use crate::row::{RowCapability, RowKey};
use crate::seal::{seal_epoch, verify_epoch_output};
use crate::sha256::sha256_hex;
use crate::witness::{
    compute_auth_tag, decode_length_prefixed_frame, encode_length_prefixed_frame,
    validate_witness_frame, verify_auth_tag, WitnessFrame, WitnessKind,
};
use crate::world::{FixtureBackend, World, WorldBackend, WorldRole, WorldState};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const FIXTURE_SCRIPT_KIND: &str = "perfectman-fixture-epoch-script-v1";
pub const FIXTURE_REPORT_KIND: &str = "perfectman-fixture-epoch-report-v1";
pub const INVALIDATION_KIND: &str = "perfectman-invalidation-v1";
pub const HOST_WITNESS_KIND: &str = "perfectman-host-witness-record-v1";
pub const MODEL_RESPONSE_KIND: &str = "perfectman-model-call-response-v1";
pub const ROW_OPERATIONAL_KIND: &str = "perfectman-row-operational-result-v1";
pub const MAX_FRAME_BYTES: usize = 64 * 1024;

const REQUIRED_SCHEMA_FILES: &[&str] = &[
    "artifact-inventory.schema.json",
    "capability-report.schema.json",
    "common.schema.json",
    "epoch-seal.schema.json",
    "fixture-epoch-report.schema.json",
    "fixture-epoch-script.schema.json",
    "host-witness-record.schema.json",
    "invalidation.schema.json",
    "model-call-request.schema.json",
    "model-call-response.schema.json",
    "row-capability.schema.json",
    "row-key.schema.json",
    "row-operational-result.schema.json",
    "witness-frame.schema.json",
    "world-event.schema.json",
    "world-spec.schema.json",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Expectation {
    Pass,
    Attack(InvalidationReason),
}

#[derive(Debug, Clone)]
pub struct FixtureEpochConfig {
    pub schema_dir: PathBuf,
    pub inventory_path: PathBuf,
    pub script_path: PathBuf,
    pub output_root: PathBuf,
    pub backend: String,
    pub expect: Expectation,
}

#[derive(Debug, Clone)]
pub struct FixtureEpochSummary {
    pub expectation_met: bool,
    pub outcome: String,
    pub observed_invalidation: Option<InvalidationReason>,
    pub seal_type: String,
    pub output_root: PathBuf,
    pub report: Json,
}

#[derive(Debug, Clone)]
struct ScriptRow {
    key: RowKey,
    max_model_calls: u32,
}

#[derive(Debug, Clone)]
enum Operation {
    OpenRow {
        row_index: usize,
    },
    ScenarioEvent {
        row_index: usize,
        event_ordinal: u64,
        stream_seq_override: Option<u64>,
    },
    ModelCall {
        row_index: usize,
        input_ordinal: u64,
        stream_seq_override: Option<u64>,
        auth_tag_mutation: bool,
    },
    ScenarioComplete {
        row_index: usize,
        stream_seq_override: Option<u64>,
    },
    CloseRow {
        row_index: usize,
        stream_seq_override: Option<u64>,
    },
    InjectRawFrame {
        raw_json: String,
    },
    DynamicFrame {
        row_index: usize,
        witness_kind: String,
        payload_json: String,
        stream_seq_override: Option<u64>,
        client_request_id_override: Option<String>,
        capability_id_override: Option<String>,
        world_id_override: Option<String>,
        stream_kind_override: Option<String>,
    },
    ReplayLastFrame,
    CorruptLastFrameAuth,
    CpuRegress,
    CpuUnavailable,
    Finish,
}

#[derive(Debug, Clone)]
struct FixtureScript {
    script_id: String,
    fixture_entropy: String,
    scientific_cpu_budget_micros: Option<u64>,
    host_protection_cpu_cap_micros: Option<u64>,
    rows: Vec<ScriptRow>,
    operations: Vec<Operation>,
    document: Json,
}

struct RowRuntime {
    row_index: usize,
    key: RowKey,
    row_id: String,
    capability: RowCapability,
    workload_world: World,
    inference_world: World,
    next_stream_seq: u64,
    acked: bool,
    scenario_complete: bool,
    accepted_calls: u32,
    last_event_ordinal: Option<u64>,
    closed: bool,
    client_request_ids: HashSet<String>,
}

struct Runner {
    custody: OutputCustody,
    backend: FixtureBackend,
    script: FixtureScript,
    epoch_id: String,
    inventory_digest: String,
    capability_report_digest: String,
    cpu: CpuLedger,
    active_row: Option<RowRuntime>,
    retired_worlds: Vec<World>,
    workload_image: InventoryEntry,
    inference_image: InventoryEntry,
    fixture_input: InventoryEntry,
    used_row_ids: HashSet<String>,
    closed_row_scopes: HashSet<(String, String, String)>,
    stream_last: HashMap<(String, String), u64>,
    stream_frames: HashMap<(String, String, u64), String>,
    host_seq: u64,
    chain_tip: String,
    transcript_genesis: String,
    world_event_seq: u64,
    issuance_count: u64,
    last_wire: Option<Vec<u8>>,
    invalidation: Option<Json>,
}

fn required_inventory_role(
    inventory: &ArtifactInventory,
    role: &str,
) -> KernelResult<InventoryEntry> {
    let matches = inventory
        .entries
        .iter()
        .filter(|entry| entry.role == role)
        .collect::<Vec<_>>();
    if matches.len() != 1 {
        return Err(KernelError::new(
            InvalidationReason::InventoryMismatch,
            format!("inventory-role-{role}"),
            format!("inventory must contain exactly one required {role} entry"),
        ));
    }
    if !matches[0].required {
        return Err(KernelError::new(
            InvalidationReason::InventoryMismatch,
            format!("inventory-role-{role}-optional"),
            format!("inventory {role} entry must be required"),
        ));
    }
    Ok(matches[0].clone())
}

pub fn canonical_now() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let millis = now.as_millis() % 1000;
    let seconds = now.as_secs();
    let days = (seconds / 86_400) as i64;
    let secs = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        secs / 3600,
        (secs / 60) % 60,
        secs % 60
    )
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    let year = y + i64::from(month <= 2);
    (year, month as u32, day as u32)
}

pub fn run_fixture_epoch(config: &FixtureEpochConfig) -> KernelResult<FixtureEpochSummary> {
    if config.backend != "fixture" {
        return Err(KernelError::new(
            InvalidationReason::BackendIsolationUnavailable,
            "backend-not-fixture",
            "pmk-fixture-epoch admits only the explicitly non-isolating fixture backend",
        ));
    }
    let schema_bundle = load_schema_bundle(&config.schema_dir)?;
    let input_root = inventory_input_root(&config.inventory_path);
    validate_inventory_input_root_anchor(&input_root)?;
    let inventory_bytes = crate::controlled_fs::read_file_no_follow(
        &config.inventory_path,
        InvalidationReason::SchemaViolation,
        "inventory-read",
    )?;
    let inventory = parse_inventory(parse_strict_json(&inventory_bytes)?)?;
    verify_inventory_files(&inventory, &input_root)?;
    let script_bytes = crate::controlled_fs::read_file_no_follow(
        &config.script_path,
        InvalidationReason::SchemaViolation,
        "script-read",
    )?;
    let script = parse_fixture_script(parse_strict_json(&script_bytes)?)?;
    validate_fixture_markers(&script.document)?;
    // Validate exact required input roles before exclusive output custody is
    // created. Late input-contract failures must not leave a partial unsealed
    // output root behind.
    let workload_image = required_inventory_role(&inventory, "workload-image")?;
    let inference_image = required_inventory_role(&inventory, "inference-image")?;
    let fixture_input = required_inventory_role(&inventory, "fixture-input")?;

    let epoch_material = obj([
        ("domain", s("perfectman-fixture-epoch-id-v1")),
        ("script", script.document.clone()),
        ("inventoryDigest", s(&inventory.digest)),
    ]);
    let epoch_id = format!(
        "epoch-{}",
        &sha256_hex(canonical_json(&epoch_material).as_bytes())[..24]
    );
    let custody = OutputCustody::create_exclusive(&config.output_root)?;
    custody.write_exclusive_json("control/schema-bundle.json", &schema_bundle)?;
    custody.write_exclusive_json("control/artifact-inventory.json", &inventory.document)?;
    let capability_report = generate_capability_report(&canonical_now());
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/capability-report.schema.json"),
        &capability_report,
    )?;
    let capability_report_digest = capability_digest(&capability_report).ok_or_else(|| {
        KernelError::new(
            InvalidationReason::SchemaViolation,
            "capability-digest",
            "capability report digest could not be computed",
        )
    })?;
    custody.write_exclusive_json("control/capability-report.json", &capability_report)?;

    let genesis_doc = obj([
        ("domain", s("perfectman-host-witness-genesis-v1")),
        ("epochId", s(&epoch_id)),
        ("inventoryDigest", s(&inventory.digest)),
        ("capabilityReportDigest", s(&capability_report_digest)),
        (
            "schemaBundleDigest",
            schema_bundle
                .get("schemaBundleDigest")
                .cloned()
                .unwrap_or(Json::Null),
        ),
    ]);
    let genesis = sha256_hex(canonical_json(&genesis_doc).as_bytes());
    let mut runner = Runner {
        custody,
        backend: FixtureBackend::default(),
        cpu: CpuLedger::fixture(
            script.scientific_cpu_budget_micros,
            script.host_protection_cpu_cap_micros,
        ),
        script,
        epoch_id,
        inventory_digest: inventory.digest,
        capability_report_digest,
        active_row: None,
        retired_worlds: Vec::new(),
        workload_image,
        inference_image,
        fixture_input,
        used_row_ids: HashSet::new(),
        closed_row_scopes: HashSet::new(),
        stream_last: HashMap::new(),
        stream_frames: HashMap::new(),
        host_seq: 0,
        chain_tip: genesis.clone(),
        transcript_genesis: genesis,
        world_event_seq: 0,
        issuance_count: 0,
        last_wire: None,
        invalidation: None,
    };

    let mut terminal_error: Option<KernelError> = None;
    let mut finish_observed = false;
    for operation in runner.script.operations.clone() {
        if let Err(error) = runner.execute_operation(&operation) {
            terminal_error = Some(error);
            break;
        }
        if matches!(operation, Operation::Finish) {
            finish_observed = true;
            break;
        }
    }
    if terminal_error.is_none() && !finish_observed {
        terminal_error = Some(KernelError::new(
            InvalidationReason::WitnessCountMismatch,
            "finish-missing",
            "fixture script ended without an explicit finish operation",
        ));
    }

    let expectation_met = match (&config.expect, &terminal_error) {
        (Expectation::Pass, None) => true,
        (Expectation::Attack(expected), Some(actual)) => expected == &actual.reason,
        _ => false,
    };
    let seal_type = if terminal_error.is_some() {
        "fixture-attack-rejected"
    } else {
        "fixture-pass"
    };
    let outcome = if terminal_error.is_some() {
        "invalid-terminal"
    } else {
        "valid-complete-fixture-only"
    };
    let invalidation_json = if let Some(error) = &terminal_error {
        Some(runner.write_invalidation(error)?)
    } else {
        None
    };
    let report = obj([
        ("schemaVersion", i(1)),
        ("kind", s(FIXTURE_REPORT_KIND)),
        ("scriptId", s(&runner.script.script_id)),
        ("epochId", s(&runner.epoch_id)),
        ("outcome", s(outcome)),
        ("expectationMet", b(expectation_met)),
        (
            "expected",
            match &config.expect {
                Expectation::Pass => s("pass"),
                Expectation::Attack(reason) => s(format!("attack:{}", reason.as_str())),
            },
        ),
        (
            "observedInvalidation",
            terminal_error
                .as_ref()
                .map(|error| s(error.reason.as_str()))
                .unwrap_or(Json::Null),
        ),
        ("backend", s("fixture")),
        ("hardwareIsolation", b(false)),
        ("isolationClass", s("none-synthetic-fixture")),
        (
            "scientificAdmissibility",
            s("machinery-only-never-measurement"),
        ),
        ("generatedAt", s(canonical_now())),
        ("timestampAuthority", s("self_asserted_not_external")),
    ]);
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/fixture-epoch-report.schema.json"),
        &report,
    )?;
    runner
        .custody
        .write_exclusive_json("control/fixture-epoch-report.json", &report)?;
    let transcript_records = runner.host_seq;
    let transcript_tip = runner.chain_tip.clone();
    let mut custody = runner.custody;
    let seal = seal_epoch(
        &mut custody,
        &runner.epoch_id,
        seal_type,
        &transcript_tip,
        &runner.transcript_genesis,
        transcript_records,
        &runner.capability_report_digest,
        &runner.inventory_digest,
        invalidation_json.as_ref(),
        true,
    )?;
    verify_epoch_output(&custody.root)?;
    Ok(FixtureEpochSummary {
        expectation_met,
        outcome: outcome.to_owned(),
        observed_invalidation: terminal_error.as_ref().map(|error| error.reason),
        seal_type: seal
            .get("sealType")
            .and_then(Json::as_str)
            .unwrap_or(seal_type)
            .to_owned(),
        output_root: custody.root.clone(),
        report,
    })
}

fn load_schema_bundle(schema_dir: &Path) -> KernelResult<Json> {
    let mut entries = Vec::new();
    let mut names = Vec::new();
    for name in REQUIRED_SCHEMA_FILES {
        let path = schema_dir.join(name);
        let bytes = crate::controlled_fs::read_file_no_follow(
            &path,
            InvalidationReason::SchemaViolation,
            "schema-file-missing",
        )?;
        let embedded = match *name {
            "artifact-inventory.schema.json" => {
                include_str!("../schema/v1/artifact-inventory.schema.json")
            }
            "capability-report.schema.json" => {
                include_str!("../schema/v1/capability-report.schema.json")
            }
            "common.schema.json" => include_str!("../schema/v1/common.schema.json"),
            "epoch-seal.schema.json" => include_str!("../schema/v1/epoch-seal.schema.json"),
            "fixture-epoch-report.schema.json" => {
                include_str!("../schema/v1/fixture-epoch-report.schema.json")
            }
            "fixture-epoch-script.schema.json" => {
                include_str!("../schema/v1/fixture-epoch-script.schema.json")
            }
            "host-witness-record.schema.json" => {
                include_str!("../schema/v1/host-witness-record.schema.json")
            }
            "invalidation.schema.json" => include_str!("../schema/v1/invalidation.schema.json"),
            "model-call-request.schema.json" => {
                include_str!("../schema/v1/model-call-request.schema.json")
            }
            "model-call-response.schema.json" => {
                include_str!("../schema/v1/model-call-response.schema.json")
            }
            "row-capability.schema.json" => include_str!("../schema/v1/row-capability.schema.json"),
            "row-key.schema.json" => include_str!("../schema/v1/row-key.schema.json"),
            "row-operational-result.schema.json" => {
                include_str!("../schema/v1/row-operational-result.schema.json")
            }
            "witness-frame.schema.json" => include_str!("../schema/v1/witness-frame.schema.json"),
            "world-event.schema.json" => include_str!("../schema/v1/world-event.schema.json"),
            "world-spec.schema.json" => include_str!("../schema/v1/world-spec.schema.json"),
            _ => unreachable!("required schema file outside fixed namespace"),
        };
        if bytes != embedded.as_bytes() {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "schema-bundle-not-authoritative-contract",
                format!(
                    "schema file {name} differs byte-for-byte from the kernel embedded contract"
                ),
            ));
        }
        let parsed = parse_strict_json(&bytes)?;
        if parsed.get("schemaVersion").and_then(Json::as_i64) != Some(1) {
            return Err(KernelError::new(
                InvalidationReason::VersionMismatch,
                "schema-bundle-version",
                format!("schema file {name} is not schemaVersion 1"),
            ));
        }
        entries.push(obj([
            ("path", s(*name)),
            ("bytes", i(bytes.len() as i64)),
            ("sha256", s(sha256_hex(&bytes))),
        ]));
        names.push((*name).to_owned());
    }
    let mut actual_names = Vec::new();
    for entry in fs::read_dir(schema_dir).map_err(|error| {
        KernelError::new(
            InvalidationReason::SchemaViolation,
            "schema-dir-read",
            format!("schema directory unreadable: {error}"),
        )
    })? {
        let entry = entry.map_err(|error| {
            KernelError::new(
                InvalidationReason::SchemaViolation,
                "schema-dir-entry",
                format!("schema directory entry unreadable: {error}"),
            )
        })?;
        if !entry
            .file_type()
            .map_err(|_| {
                KernelError::new(
                    InvalidationReason::SchemaViolation,
                    "schema-file-type",
                    "schema file type unavailable",
                )
            })?
            .is_file()
        {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "schema-nonregular",
                "schema directory contains a nonregular entry",
            ));
        }
        actual_names.push(entry.file_name().to_string_lossy().to_string());
    }
    actual_names.sort();
    names.sort();
    if actual_names != names {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "schema-namespace-inexact",
            "schema directory does not exactly match the v1 namespace",
        ));
    }
    let entries_json = arr(entries);
    let digest = sha256_hex(canonical_json(&entries_json).as_bytes());
    Ok(obj([
        ("schemaVersion", i(1)),
        ("kind", s("perfectman-schema-bundle-v1")),
        ("entries", entries_json),
        ("schemaBundleDigest", s(digest)),
    ]))
}

fn validate_fixture_markers(document: &Json) -> KernelResult<()> {
    if document.get("hardwareIsolation").and_then(Json::as_bool) != Some(false)
        || document.get("isolationClass").and_then(Json::as_str) != Some("none-synthetic-fixture")
        || document
            .get("scientificAdmissibility")
            .and_then(Json::as_str)
            != Some("machinery-only-never-measurement")
    {
        return Err(KernelError::new(
            InvalidationReason::FixtureMisrepresentedAsIsolation,
            "fixture-script-marker-missing",
            "fixture script omits explicit non-isolation/machinery-only markers",
        ));
    }
    Ok(())
}

fn parse_fixture_script(document: Json) -> KernelResult<FixtureScript> {
    // Non-isolation misrepresentation is a governance/capability failure, not
    // merely a schema constant mismatch, so it takes explicit precedence.
    validate_fixture_markers(&document)?;
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/fixture-epoch-script.schema.json"),
        &document,
    )?;
    let object = crate::json::require_object(&document, "fixture-epoch-script")?;
    exact_keys(
        object,
        &[
            "schemaVersion",
            "kind",
            "scriptId",
            "fixtureEntropy",
            "scientificCpuBudgetMicros",
            "hostProtectionCpuCapMicros",
            "hardwareIsolation",
            "isolationClass",
            "scientificAdmissibility",
            "rows",
            "operations",
        ],
        "fixture-epoch-script",
    )?;
    if required_i64(object, "schemaVersion", "fixture-epoch-script")? != 1 {
        return Err(KernelError::new(
            InvalidationReason::VersionMismatch,
            "fixture-script-version",
            "fixture script schemaVersion must be 1",
        ));
    }
    if required_string(object, "kind", "fixture-epoch-script")? != FIXTURE_SCRIPT_KIND {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "fixture-script-kind",
            "fixture script kind mismatch",
        ));
    }
    let rows_json = object.get("rows").and_then(Json::as_array).ok_or_else(|| {
        KernelError::new(
            InvalidationReason::TypeMismatch,
            "rows",
            "rows must be array",
        )
    })?;
    if rows_json.is_empty() {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "fixture-script-empty-rows",
            "fixture script must declare at least one synthetic row",
        ));
    }
    let mut rows = Vec::new();
    let mut seen_row_ids = HashSet::new();
    for row_json in rows_json {
        let row_object = crate::json::require_object(row_json, "fixture-script-row")?;
        exact_keys(
            row_object,
            &["rowKey", "maxModelCalls"],
            "fixture-script-row",
        )?;
        let max_model_calls = required_i64(row_object, "maxModelCalls", "fixture-script-row")?;
        if !(1..=6).contains(&max_model_calls) {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "fixture-max-calls",
                "fixture maxModelCalls must be in 1..=6",
            ));
        }
        let key = RowKey::from_json(row_object.get("rowKey").unwrap_or(&Json::Null))?;
        if !seen_row_ids.insert(key.row_id()) {
            return Err(KernelError::new(
                InvalidationReason::CapabilityReplay,
                "duplicate-fixture-row-id",
                "fixture script declares the same row identity more than once",
            ));
        }
        rows.push(ScriptRow {
            key,
            max_model_calls: max_model_calls as u32,
        });
    }
    let operations_json = object
        .get("operations")
        .and_then(Json::as_array)
        .ok_or_else(|| {
            KernelError::new(
                InvalidationReason::TypeMismatch,
                "operations",
                "operations must be array",
            )
        })?;
    let operations = operations_json
        .iter()
        .map(parse_operation)
        .collect::<KernelResult<Vec<_>>>()?;
    let finish_positions = operations
        .iter()
        .enumerate()
        .filter_map(|(index, operation)| matches!(operation, Operation::Finish).then_some(index))
        .collect::<Vec<_>>();
    if finish_positions.len() > 1
        || finish_positions
            .first()
            .is_some_and(|index| *index != operations.len().saturating_sub(1))
    {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "fixture-finish-placement",
            "finish may appear at most once and only as the final fixture operation",
        ));
    }
    Ok(FixtureScript {
        script_id: required_string(object, "scriptId", "fixture-epoch-script")?.to_owned(),
        fixture_entropy: required_string(object, "fixtureEntropy", "fixture-epoch-script")?
            .to_owned(),
        scientific_cpu_budget_micros: nullable_u64(object, "scientificCpuBudgetMicros")?,
        host_protection_cpu_cap_micros: nullable_u64(object, "hostProtectionCpuCapMicros")?,
        rows,
        operations,
        document,
    })
}

fn nullable_u64(
    object: &std::collections::BTreeMap<String, Json>,
    key: &str,
) -> KernelResult<Option<u64>> {
    match object.get(key) {
        Some(Json::Null) => Ok(None),
        Some(Json::Int(value)) if *value >= 0 => Ok(Some(*value as u64)),
        _ => Err(KernelError::new(
            InvalidationReason::TypeMismatch,
            key,
            "expected explicit nonnegative integer or null",
        )),
    }
}

fn optional_stream_override(
    object: &std::collections::BTreeMap<String, Json>,
) -> KernelResult<Option<u64>> {
    nullable_u64(object, "streamSeqOverride")
}

fn parse_operation(value: &Json) -> KernelResult<Operation> {
    let object = crate::json::require_object(value, "fixture-operation")?;
    let op = required_string(object, "op", "fixture-operation")?;
    match op {
        "open-row" => {
            exact_keys(object, &["op", "rowIndex"], "open-row-operation")?;
            Ok(Operation::OpenRow {
                row_index: row_index(object)?,
            })
        }
        "scenario-event" => {
            exact_keys(
                object,
                &["op", "rowIndex", "eventOrdinal", "streamSeqOverride"],
                "scenario-event-operation",
            )?;
            Ok(Operation::ScenarioEvent {
                row_index: row_index(object)?,
                event_ordinal: positive_u64(object, "eventOrdinal")?,
                stream_seq_override: optional_stream_override(object)?,
            })
        }
        "model-call" => {
            exact_keys(
                object,
                &[
                    "op",
                    "rowIndex",
                    "inputOrdinal",
                    "streamSeqOverride",
                    "authTagMutation",
                ],
                "model-call-operation",
            )?;
            Ok(Operation::ModelCall {
                row_index: row_index(object)?,
                input_ordinal: positive_u64(object, "inputOrdinal")?,
                stream_seq_override: optional_stream_override(object)?,
                auth_tag_mutation: required_bool(
                    object,
                    "authTagMutation",
                    "model-call-operation",
                )?,
            })
        }
        "scenario-complete" => {
            exact_keys(
                object,
                &["op", "rowIndex", "streamSeqOverride"],
                "scenario-complete-operation",
            )?;
            Ok(Operation::ScenarioComplete {
                row_index: row_index(object)?,
                stream_seq_override: optional_stream_override(object)?,
            })
        }
        "close-row" => {
            exact_keys(
                object,
                &["op", "rowIndex", "streamSeqOverride"],
                "close-row-operation",
            )?;
            Ok(Operation::CloseRow {
                row_index: row_index(object)?,
                stream_seq_override: optional_stream_override(object)?,
            })
        }
        "inject-raw-frame" => {
            exact_keys(object, &["op", "rawJson"], "inject-raw-frame-operation")?;
            Ok(Operation::InjectRawFrame {
                raw_json: required_string(object, "rawJson", "inject-raw-frame-operation")?
                    .to_owned(),
            })
        }
        "dynamic-frame" => {
            exact_keys(
                object,
                &[
                    "op",
                    "rowIndex",
                    "witnessKind",
                    "payloadJson",
                    "streamSeqOverride",
                    "clientRequestIdOverride",
                    "capabilityIdOverride",
                    "worldIdOverride",
                    "streamKindOverride",
                ],
                "dynamic-frame-operation",
            )?;
            let witness_kind = required_string(object, "witnessKind", "dynamic-frame-operation")?;
            if crate::witness::WitnessKind::parse(witness_kind).is_none() {
                return Err(KernelError::new(
                    InvalidationReason::SchemaViolation,
                    "dynamic-frame-witness-kind",
                    "dynamic frame witnessKind is outside the closed enum",
                ));
            }
            Ok(Operation::DynamicFrame {
                row_index: row_index(object)?,
                witness_kind: witness_kind.to_owned(),
                payload_json: required_string(object, "payloadJson", "dynamic-frame-operation")?
                    .to_owned(),
                stream_seq_override: optional_stream_override(object)?,
                client_request_id_override: nullable_string_field(
                    object,
                    "clientRequestIdOverride",
                )?,
                capability_id_override: nullable_string_field(object, "capabilityIdOverride")?,
                world_id_override: nullable_string_field(object, "worldIdOverride")?,
                stream_kind_override: nullable_string_field(object, "streamKindOverride")?,
            })
        }
        "replay-last-frame" => {
            exact_keys(object, &["op"], "replay-last-frame-operation")?;
            Ok(Operation::ReplayLastFrame)
        }
        "corrupt-last-frame-auth" => {
            exact_keys(object, &["op"], "corrupt-last-frame-auth-operation")?;
            Ok(Operation::CorruptLastFrameAuth)
        }
        "cpu-regress" => {
            exact_keys(object, &["op"], "cpu-regress-operation")?;
            Ok(Operation::CpuRegress)
        }
        "cpu-unavailable" => {
            exact_keys(object, &["op"], "cpu-unavailable-operation")?;
            Ok(Operation::CpuUnavailable)
        }
        "finish" => {
            exact_keys(object, &["op"], "finish-operation")?;
            Ok(Operation::Finish)
        }
        _ => Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "fixture-operation-enum",
            "operation is outside the closed fixture enum",
        )),
    }
}

fn nullable_string_field(
    object: &std::collections::BTreeMap<String, Json>,
    key: &str,
) -> KernelResult<Option<String>> {
    match object.get(key) {
        Some(Json::Null) => Ok(None),
        Some(Json::String(value)) => Ok(Some(value.clone())),
        _ => Err(KernelError::new(
            InvalidationReason::TypeMismatch,
            key,
            "expected explicit string or null override",
        )),
    }
}

fn row_index(object: &std::collections::BTreeMap<String, Json>) -> KernelResult<usize> {
    let value = required_i64(object, "rowIndex", "fixture-operation")?;
    if value < 0 {
        return Err(KernelError::new(
            InvalidationReason::TypeMismatch,
            "row-index-negative",
            "rowIndex must be nonnegative",
        ));
    }
    Ok(value as usize)
}

fn positive_u64(object: &std::collections::BTreeMap<String, Json>, key: &str) -> KernelResult<u64> {
    let value = required_i64(object, key, "fixture-operation")?;
    if value < 1 {
        return Err(KernelError::new(
            InvalidationReason::TypeMismatch,
            "operation-positive-integer",
            format!("{key} must be positive"),
        ));
    }
    Ok(value as u64)
}

impl Runner {
    fn script_row(&self, row_index: usize) -> KernelResult<ScriptRow> {
        self.script.rows.get(row_index).cloned().ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SchemaViolation,
                "row-index-out-of-range",
                "fixture operation references an undeclared row",
            )
        })
    }

    fn execute_operation(&mut self, operation: &Operation) -> KernelResult<()> {
        match operation {
            Operation::OpenRow { row_index } => self.open_row(*row_index),
            Operation::ScenarioEvent {
                row_index,
                event_ordinal,
                stream_seq_override,
            } => {
                self.ensure_row_index(*row_index)?;
                let payload = obj([("eventOrdinal", i(*event_ordinal as i64))]);
                let wire = self.build_row_wire(
                    WitnessKind::ScenarioEvent,
                    payload,
                    *stream_seq_override,
                    false,
                )?;
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::ModelCall {
                row_index,
                input_ordinal,
                stream_seq_override,
                auth_tag_mutation,
            } => {
                self.ensure_row_index(*row_index)?;
                let input = format!("fixture-input-{input_ordinal}");
                let payload = obj([
                    ("servedModelId", s("fixture-synthetic-model")),
                    ("inputDigest", s(sha256_hex(input.as_bytes()))),
                    ("maxOutputTokens", i(16)),
                    (
                        "sampling",
                        obj([("temperatureMilli", i(700)), ("topPMilli", i(950))]),
                    ),
                ]);
                let wire = self.build_row_wire(
                    WitnessKind::ModelCallRequest,
                    payload,
                    *stream_seq_override,
                    *auth_tag_mutation,
                )?;
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::ScenarioComplete {
                row_index,
                stream_seq_override,
            } => {
                self.ensure_row_index(*row_index)?;
                let count = self
                    .active_row
                    .as_ref()
                    .map(|row| row.accepted_calls)
                    .unwrap_or(0);
                let payload = obj([("acceptedModelCalls", i(i64::from(count)))]);
                let wire = self.build_row_wire(
                    WitnessKind::ScenarioComplete,
                    payload,
                    *stream_seq_override,
                    false,
                )?;
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::CloseRow {
                row_index,
                stream_seq_override,
            } => {
                self.ensure_row_index(*row_index)?;
                let count = self
                    .active_row
                    .as_ref()
                    .map(|row| row.accepted_calls)
                    .unwrap_or(0);
                let payload = obj([
                    ("scenarioComplete", b(true)),
                    ("acceptedModelCalls", i(i64::from(count))),
                ]);
                let wire = self.build_row_wire(
                    WitnessKind::RowCloseRequest,
                    payload,
                    *stream_seq_override,
                    false,
                )?;
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::DynamicFrame {
                row_index,
                witness_kind,
                payload_json,
                stream_seq_override,
                client_request_id_override,
                capability_id_override,
                world_id_override,
                stream_kind_override,
            } => {
                self.ensure_row_index(*row_index)?;
                let wire = self.build_dynamic_row_wire(
                    witness_kind,
                    payload_json,
                    *stream_seq_override,
                    client_request_id_override.as_deref(),
                    capability_id_override.as_deref(),
                    world_id_override.as_deref(),
                    stream_kind_override.as_deref(),
                )?;
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::InjectRawFrame { raw_json } => {
                let mut wire = (raw_json.len() as u32).to_be_bytes().to_vec();
                wire.extend_from_slice(raw_json.as_bytes());
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::ReplayLastFrame => {
                let wire = self.last_wire.clone().ok_or_else(|| {
                    KernelError::new(
                        InvalidationReason::WitnessReplay,
                        "replay-without-prior-frame",
                        "replay operation has no prior frame",
                    )
                })?;
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::CorruptLastFrameAuth => {
                let prior = self.last_wire.clone().ok_or_else(|| {
                    KernelError::new(
                        InvalidationReason::WitnessAuthFailure,
                        "corrupt-without-prior-frame",
                        "auth corruption operation has no prior frame",
                    )
                })?;
                let body = decode_length_prefixed_frame(&prior, MAX_FRAME_BYTES)?;
                let mut frame = parse_strict_json(&body)?;
                let mut object = crate::json::require_object(&frame, "witness-frame")?.clone();
                let tag = object
                    .get("authTag")
                    .and_then(Json::as_str)
                    .ok_or_else(|| {
                        KernelError::new(
                            InvalidationReason::WitnessAuthFailure,
                            "tag-missing",
                            "tag missing",
                        )
                    })?;
                let replacement = if tag.starts_with('0') { '1' } else { '0' };
                let mut corrupted = tag.to_owned();
                corrupted.replace_range(0..1, &replacement.to_string());
                object.insert("authTag".to_owned(), s(corrupted));
                frame = Json::Object(object);
                let wire = encode_length_prefixed_frame(&frame);
                self.ingest_wire(&wire).map(|_| ())
            }
            Operation::CpuRegress => {
                let current = self.cpu.inference_counter().ok_or_else(|| {
                    KernelError::new(
                        InvalidationReason::CpuCounterUnavailable,
                        "counter-absent",
                        "inference counter absent",
                    )
                })?;
                let regressed = current.checked_sub(1).ok_or_else(|| {
                    KernelError::new(
                        InvalidationReason::CpuCounterUnavailable,
                        "cannot-represent-regression",
                        "counter is already zero",
                    )
                })?;
                self.cpu
                    .observe_fixture_inference_counter(regressed)
                    .map(|_| ())
            }
            Operation::CpuUnavailable => {
                self.cpu.set_unavailable();
                let current = self.cpu.inference_counter().unwrap_or(0);
                self.cpu
                    .observe_fixture_inference_counter(current)
                    .map(|_| ())
            }
            Operation::Finish => {
                if self.active_row.as_ref().is_some_and(|row| !row.closed) {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessCountMismatch,
                        "finish-with-open-row",
                        "fixture epoch finished while a row remained open",
                    ));
                }
                if self.used_row_ids.len() != self.script.rows.len() {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessCountMismatch,
                        "finish-rows-incomplete",
                        "fixture finish reached before every declared row identity was used",
                    ));
                }
                self.seal_retired_worlds()
            }
        }
    }

    fn seal_retired_worlds(&mut self) -> KernelResult<()> {
        for index in 0..self.retired_worlds.len() {
            if self.retired_worlds[index].state != WorldState::Sealed {
                let mut world = self.retired_worlds[index].clone();
                transition_world(
                    &mut world,
                    WorldState::Sealed,
                    &self.custody,
                    &mut self.world_event_seq,
                )?;
                self.retired_worlds[index] = world;
            }
        }
        Ok(())
    }

    fn ensure_row_index(&self, row_index: usize) -> KernelResult<()> {
        let active = self.active_row.as_ref().ok_or_else(|| {
            KernelError::new(
                InvalidationReason::CapabilityUnavailable,
                "no-active-row",
                "operation requires an open row",
            )
        })?;
        if active.row_index != row_index {
            return Err(KernelError::new(
                InvalidationReason::CapabilityScopeViolation,
                "wrong-row-index",
                "operation row index does not match active capability scope",
            ));
        }
        Ok(())
    }

    fn open_row(&mut self, row_index: usize) -> KernelResult<()> {
        if self.active_row.as_ref().is_some_and(|row| row.closed) {
            self.active_row = None;
        }
        if self.active_row.is_some() {
            return Err(KernelError::new(
                InvalidationReason::CapabilityScopeViolation,
                "second-active-row",
                "only one active row is permitted in an epoch",
            ));
        }
        // Row-start is the enforcement point for cumulative epoch/model
        // scientific accounting, not a per-row reset. An open row may overrun;
        // the next row is refused once the threshold has been reached. The
        // independent host-protection cap remains separate in the ledger.
        self.cpu.check_row_start_budget()?;
        let script_row = self.script_row(row_index)?;
        if !self.used_row_ids.insert(script_row.key.row_id()) {
            return Err(KernelError::new(
                InvalidationReason::CapabilityReplay,
                "row-id-reuse-after-close",
                "the same row identity cannot be opened twice in one epoch",
            ));
        }
        self.issuance_count += 1;
        let workload_image = self.workload_image.clone();
        let inference_image = self.inference_image.clone();
        let mut workload = self.backend.create_world(
            &self.epoch_id,
            WorldRole::Workload,
            self.issuance_count * 2,
            &workload_image.path,
            &workload_image.sha256,
        )?;
        let inference = self.backend.create_world(
            &self.epoch_id,
            WorldRole::Inference,
            self.issuance_count * 2 + 1,
            &inference_image.path,
            &inference_image.sha256,
        )?;
        workload.input_bundle_digests = vec![self.fixture_input.sha256.clone()];
        let capability = RowCapability::issue(
            &script_row.key,
            &self.epoch_id,
            &workload.world_id,
            &inference.world_id,
            "fixture-backend-instance-0",
            script_row.max_model_calls,
            Some(&self.script.fixture_entropy),
            self.issuance_count,
        )?;
        let mut row = RowRuntime {
            row_index,
            row_id: capability.row_id.clone(),
            key: script_row.key,
            capability,
            workload_world: workload,
            inference_world: inference,
            next_stream_seq: 1,
            acked: false,
            scenario_complete: false,
            accepted_calls: 0,
            last_event_ordinal: None,
            closed: false,
            client_request_ids: HashSet::new(),
        };
        for state in [
            WorldState::InventoryVerified,
            WorldState::Created,
            WorldState::Booted,
            WorldState::Ready,
            WorldState::RowOpen,
        ] {
            transition_world(
                &mut row.workload_world,
                state,
                &self.custody,
                &mut self.world_event_seq,
            )?;
            transition_world(
                &mut row.inference_world,
                state,
                &self.custody,
                &mut self.world_event_seq,
            )?;
        }
        self.custody
            .append_jsonl("control/world-specs.jsonl", &row.workload_world.spec_json())?;
        self.custody.append_jsonl(
            "control/world-specs.jsonl",
            &row.inference_world.spec_json(),
        )?;
        self.custody
            .append_jsonl("rows/capabilities.jsonl", &row.capability.public_json())?;
        self.active_row = Some(row);
        let wire = self.build_row_wire(
            WitnessKind::RowOpenAck,
            Json::Object(Default::default()),
            None,
            false,
        )?;
        self.ingest_wire(&wire).map(|_| ())
    }

    #[allow(clippy::too_many_arguments)] // the dynamic-frame fixture harness makes every override explicit
    fn build_dynamic_row_wire(
        &mut self,
        witness_kind_name: &str,
        payload_json: &str,
        stream_seq_override: Option<u64>,
        client_request_id_override: Option<&str>,
        capability_id_override: Option<&str>,
        world_id_override: Option<&str>,
        stream_kind_override: Option<&str>,
    ) -> KernelResult<Vec<u8>> {
        let witness_kind = WitnessKind::parse(witness_kind_name).ok_or_else(|| {
            KernelError::new(
                InvalidationReason::SchemaViolation,
                "dynamic-frame-witness-kind",
                "dynamic frame witnessKind is outside the closed enum",
            )
        })?;
        let payload = parse_strict_json(payload_json.as_bytes())?;
        let row = self.active_row.as_mut().ok_or_else(|| {
            KernelError::new(
                InvalidationReason::CapabilityUnavailable,
                "no-active-row",
                "cannot construct dynamic row witness without active row",
            )
        })?;
        let seq = stream_seq_override.unwrap_or(row.next_stream_seq);
        row.next_stream_seq = row.next_stream_seq.saturating_add(1);
        let default_world_id = row.workload_world.world_id.clone();
        let world_id = world_id_override.unwrap_or(&default_world_id);
        let default_client_id = format!("fixture-client-{seq}-dynamic");
        let client_request_id = client_request_id_override.unwrap_or(&default_client_id);
        let default_capability_id = row.capability.capability_id.clone();
        let capability_id = capability_id_override.unwrap_or(&default_capability_id);
        let stream_kind = stream_kind_override.unwrap_or("workload-events");
        let stream_id = if stream_kind == "workload-events" && world_id_override.is_none() {
            format!("{}:workload-events", row.workload_world.world_id)
        } else {
            format!("{world_id}:{stream_kind}")
        };
        let frame = obj([
            ("schemaVersion", i(1)),
            ("kind", s(crate::witness::WITNESS_FRAME_KIND)),
            ("epochId", s(&self.epoch_id)),
            ("worldId", s(world_id)),
            ("streamId", s(stream_id)),
            ("streamKind", s(stream_kind)),
            ("rowId", s(&row.row_id)),
            ("capabilityId", s(capability_id)),
            ("streamSeq", i(seq as i64)),
            ("witnessKind", s(witness_kind.as_str())),
            ("clientRequestId", s(client_request_id)),
            ("payload", payload),
        ]);
        let tag = compute_auth_tag(&row.capability.secret, &frame);
        let mut object = crate::json::require_object(&frame, "witness-frame")?.clone();
        object.insert("authTag".to_owned(), s(tag));
        Ok(encode_length_prefixed_frame(&Json::Object(object)))
    }

    fn build_row_wire(
        &mut self,
        kind: WitnessKind,
        payload: Json,
        stream_seq_override: Option<u64>,
        auth_tag_mutation: bool,
    ) -> KernelResult<Vec<u8>> {
        let row = self.active_row.as_mut().ok_or_else(|| {
            KernelError::new(
                InvalidationReason::CapabilityUnavailable,
                "no-active-row",
                "cannot construct row witness without active row",
            )
        })?;
        let seq = stream_seq_override.unwrap_or(row.next_stream_seq);
        row.next_stream_seq = row.next_stream_seq.saturating_add(1);
        let client_request_id = format!("fixture-client-{}-{seq}", row.row_index);
        let frame = obj([
            ("schemaVersion", i(1)),
            ("kind", s(crate::witness::WITNESS_FRAME_KIND)),
            ("epochId", s(&self.epoch_id)),
            ("worldId", s(&row.workload_world.world_id)),
            (
                "streamId",
                s(format!("{}:workload-events", row.workload_world.world_id)),
            ),
            ("streamKind", s("workload-events")),
            ("rowId", s(&row.row_id)),
            ("capabilityId", s(&row.capability.capability_id)),
            ("streamSeq", i(seq as i64)),
            ("witnessKind", s(kind.as_str())),
            ("clientRequestId", s(client_request_id)),
            ("payload", payload),
        ]);
        let tag = compute_auth_tag(&row.capability.secret, &frame);
        let tag = if auth_tag_mutation {
            if let Some(rest) = tag.strip_prefix('0') {
                format!("1{rest}")
            } else {
                format!("0{}", &tag[1..])
            }
        } else {
            tag
        };
        let mut object = crate::json::require_object(&frame, "witness-frame")?.clone();
        object.insert("authTag".to_owned(), s(tag));
        let frame = Json::Object(object);
        Ok(encode_length_prefixed_frame(&frame))
    }

    fn ingest_wire(&mut self, wire: &[u8]) -> KernelResult<WitnessFrame> {
        self.custody
            .append_bytes("transcript/frames.rawlen", wire)?;
        let raw_hash = sha256_hex(wire);
        let decoded = decode_length_prefixed_frame(wire, MAX_FRAME_BYTES);
        let frame_result = decoded.and_then(|body| {
            let document = parse_strict_json(&body)?;
            // Incoming wire JSON must be canonical before semantic validation.
            // Canonical parsed equality is therefore never allowed to launder
            // whitespace/key-order/noncanonical-number byte mutations into an
            // exact-byte replay classification.
            if canonical_json(&document).as_bytes() != body.as_slice() {
                return Err(KernelError::new(
                    InvalidationReason::SchemaViolation,
                    "witness-wire-noncanonical-json",
                    "witness wire bytes are not the canonical JSON encoding of their object",
                ));
            }
            validate_witness_frame(document)
        });
        match frame_result {
            Ok(frame) => {
                let validation = self.validate_frame_semantics(&frame, &raw_hash);
                let valid = validation.is_ok();
                self.append_host_record(
                    &raw_hash,
                    Some(&frame.document),
                    valid,
                    validation.as_ref().err(),
                )?;
                validation?;
                self.last_wire = Some(wire.to_vec());
                Ok(frame)
            }
            Err(error) => {
                self.append_host_record(&raw_hash, None, false, Some(&error))?;
                Err(error)
            }
        }
    }

    fn append_host_record(
        &mut self,
        raw_hash: &str,
        frame: Option<&Json>,
        valid: bool,
        error: Option<&KernelError>,
    ) -> KernelResult<()> {
        self.host_seq += 1;
        let canonical_hash = frame.map(|value| sha256_hex(canonical_json(value).as_bytes()));
        let mut record = obj([
            ("schemaVersion", i(1)),
            ("kind", s(HOST_WITNESS_KIND)),
            ("hostSeq", i(self.host_seq as i64)),
            ("prevRecordSha256", s(&self.chain_tip)),
            ("ingestedAt", s(canonical_now())),
            ("timestampAuthority", s("self_asserted_not_external")),
            ("rawFrameSha256", s(raw_hash)),
            (
                "canonicalFrameSha256",
                canonical_hash.map(s).unwrap_or(Json::Null),
            ),
            (
                "parseStatus",
                s(if frame.is_some() {
                    "strict-json-parsed"
                } else {
                    "strict-parse-failed"
                }),
            ),
            (
                "validationStatus",
                s(if valid { "valid" } else { "invalid-terminal" }),
            ),
            (
                "orderingClass",
                s("host-local-transcription-order-not-external-causal-truth"),
            ),
            ("frame", frame.cloned().unwrap_or(Json::Null)),
            (
                "invalidationReason",
                error
                    .map(|err| s(err.reason.as_str()))
                    .unwrap_or(Json::Null),
            ),
        ]);
        let tip = sha256_hex(canonical_json(&record).as_bytes());
        let mut object = crate::json::require_object(&record, "host-witness-record")?.clone();
        object.insert("recordSha256".to_owned(), s(&tip));
        record = Json::Object(object);
        crate::schema::validate_embedded_schema(
            include_str!("../schema/v1/host-witness-record.schema.json"),
            &record,
        )?;
        self.custody
            .append_jsonl("transcript/host-witness.jsonl", &record)?;
        self.chain_tip = tip;
        Ok(())
    }

    fn validate_frame_semantics(
        &mut self,
        frame: &WitnessFrame,
        raw_hash: &str,
    ) -> KernelResult<()> {
        let mut row = match self.active_row.take() {
            Some(row) => row,
            None => {
                let closed_scope = (
                    frame.row_id.clone().unwrap_or_default(),
                    frame.capability_id.clone().unwrap_or_default(),
                    frame.world_id.clone(),
                );
                if frame.epoch_id == self.epoch_id && self.closed_row_scopes.contains(&closed_scope)
                {
                    return Err(KernelError::new(
                        InvalidationReason::CapabilityAfterClose,
                        "capability-after-close",
                        "witness used a revoked/closed row capability",
                    ));
                }
                return Err(KernelError::new(
                    InvalidationReason::CapabilityUnavailable,
                    "witness-without-open-row",
                    "witness arrived without an open row",
                ));
            }
        };
        let result = self.validate_frame_with_row(frame, raw_hash, &mut row);
        if result.is_ok() && row.closed {
            self.closed_row_scopes.insert((
                row.row_id.clone(),
                row.capability.capability_id.clone(),
                row.workload_world.world_id.clone(),
            ));
            self.retired_worlds.push(row.workload_world.clone());
            self.retired_worlds.push(row.inference_world.clone());
            self.active_row = None;
        } else {
            self.active_row = Some(row);
        }
        result
    }

    fn validate_frame_with_row(
        &mut self,
        frame: &WitnessFrame,
        raw_hash: &str,
        row: &mut RowRuntime,
    ) -> KernelResult<()> {
        if row.closed || row.capability.revoked {
            return Err(KernelError::new(
                InvalidationReason::CapabilityAfterClose,
                "capability-after-close",
                "witness used a revoked/closed row capability",
            ));
        }
        if frame.epoch_id != self.epoch_id
            || frame.row_id.as_deref() != Some(&row.row_id)
            || frame.capability_id.as_deref() != Some(&row.capability.capability_id)
            || frame.world_id != row.workload_world.world_id
        {
            return Err(KernelError::new(
                InvalidationReason::CapabilityScopeViolation,
                "capability-scope-mismatch",
                "witness frame crosses row/world/epoch capability scope",
            ));
        }
        verify_auth_tag(&row.capability.secret, &frame.document, &frame.auth_tag)?;
        let expected_stream_id = format!("{}:workload-events", row.workload_world.world_id);
        if frame.stream_kind != "workload-events" || frame.stream_id != expected_stream_id {
            return Err(KernelError::new(
                InvalidationReason::CapabilityScopeViolation,
                "witness-stream-scope-mismatch",
                "v1 fixture row witness frames must use the owning workload-events stream",
            ));
        }
        let stream_key = (frame.world_id.clone(), frame.stream_id.clone());
        let expected = self.stream_last.get(&stream_key).copied().unwrap_or(0) + 1;
        if frame.stream_seq < expected {
            let prior_hash = self.stream_frames.get(&(
                frame.world_id.clone(),
                frame.stream_id.clone(),
                frame.stream_seq,
            ));
            // Exact replay identity is raw wire-byte identity, not merely
            // equality after canonical JSON parsing/re-encoding.
            let reason = if prior_hash.is_some_and(|prior| prior == raw_hash) {
                InvalidationReason::WitnessReplay
            } else {
                InvalidationReason::WitnessOutOfOrder
            };
            return Err(KernelError::new(
                reason,
                "stream-sequence-replay-or-reorder",
                "witness stream sequence replayed or regressed",
            ));
        }
        if frame.stream_seq > expected {
            return Err(KernelError::new(
                InvalidationReason::WitnessGap,
                "stream-sequence-gap",
                "witness stream sequence gap",
            ));
        }
        self.stream_frames.insert(
            (
                frame.world_id.clone(),
                frame.stream_id.clone(),
                frame.stream_seq,
            ),
            raw_hash.to_owned(),
        );
        self.stream_last.insert(stream_key, frame.stream_seq);
        if let Some(request_id) = &frame.client_request_id {
            if !row.client_request_ids.insert(request_id.clone()) {
                return Err(KernelError::new(
                    InvalidationReason::WitnessReplay,
                    "client-request-id-replay",
                    "client request id replay",
                ));
            }
        }
        match frame.witness_kind {
            WitnessKind::RowOpenAck => {
                if row.acked {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessReplay,
                        "duplicate-open-ack",
                        "duplicate row open ack",
                    ));
                }
                row.acked = true;
            }
            WitnessKind::ScenarioEvent => {
                if !row.acked || row.scenario_complete {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessOutOfOrder,
                        "scenario-event-order",
                        "scenario event outside open scenario phase",
                    ));
                }
                let ordinal = frame
                    .payload
                    .get("eventOrdinal")
                    .and_then(Json::as_i64)
                    .unwrap_or(0) as u64;
                if row.last_event_ordinal.is_some_and(|prior| ordinal <= prior) {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessOutOfOrder,
                        "scenario-event-ordinal-regressed",
                        "scenario event ordinal replayed or regressed within the row",
                    ));
                }
                row.last_event_ordinal = Some(ordinal);
                self.cpu.record_fixture_workload_cost(25)?;
            }
            WitnessKind::ModelCallRequest => {
                if !row.acked || row.scenario_complete {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessOutOfOrder,
                        "call-outside-row-phase",
                        "model call outside active scenario phase",
                    ));
                }
                if row.accepted_calls >= row.capability.max_model_calls {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessOverMaxCalls,
                        "seventh-or-over-cap-call",
                        "model-call request exceeds the host-enforced row maximum before inference",
                    ));
                }
                row.accepted_calls += 1;
                self.cpu
                    .record_fixture_inference_call(1_000 + u64::from(row.accepted_calls))?;
                let response = obj([
                    ("schemaVersion", i(1)),
                    ("kind", s(MODEL_RESPONSE_KIND)),
                    ("epochId", s(&self.epoch_id)),
                    ("rowId", s(&row.row_id)),
                    ("capabilityId", s(&row.capability.capability_id)),
                    ("hostRequestSeq", i((self.host_seq + 1) as i64)),
                    ("modelCallOrdinal", i(i64::from(row.accepted_calls))),
                    ("responseClass", s("fixture-synthetic-completion")),
                    (
                        "completionDigest",
                        s(sha256_hex(canonical_json(&frame.document).as_bytes())),
                    ),
                    ("retryCount", i(0)),
                    ("hardwareIsolation", b(false)),
                    (
                        "scientificAdmissibility",
                        s("machinery-only-never-measurement"),
                    ),
                ]);
                crate::schema::validate_embedded_schema(
                    include_str!("../schema/v1/model-call-response.schema.json"),
                    &response,
                )?;
                self.custody
                    .append_jsonl("mediation/model-calls.jsonl", &response)?;
            }
            WitnessKind::ScenarioComplete => {
                if row.scenario_complete {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessReplay,
                        "duplicate-scenario-complete",
                        "scenario completion cannot be repeated within one row",
                    ));
                }
                let asserted = frame
                    .payload
                    .get("acceptedModelCalls")
                    .and_then(Json::as_i64)
                    .unwrap_or(-1);
                if asserted != i64::from(row.accepted_calls) {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessCountMismatch,
                        "scenario-complete-count-mismatch",
                        "workload-complete count disagrees with host accepted inference count",
                    ));
                }
                row.scenario_complete = true;
            }
            WitnessKind::RowCloseRequest => {
                let asserted = frame
                    .payload
                    .get("acceptedModelCalls")
                    .and_then(Json::as_i64)
                    .unwrap_or(-1);
                if !row.scenario_complete || asserted != i64::from(row.accepted_calls) {
                    return Err(KernelError::new(
                        InvalidationReason::WitnessCountMismatch,
                        "row-close-count-mismatch",
                        "row close reconciliation failed",
                    ));
                }
                row.closed = true;
                row.capability.revoke();
                self.write_row_operational(row)?;
                for state in [
                    WorldState::RowClosing,
                    WorldState::RowClosed,
                    WorldState::Stopping,
                    WorldState::Destroyed,
                    WorldState::QuarantinedForSeal,
                ] {
                    transition_world(
                        &mut row.workload_world,
                        state,
                        &self.custody,
                        &mut self.world_event_seq,
                    )?;
                    transition_world(
                        &mut row.inference_world,
                        state,
                        &self.custody,
                        &mut self.world_event_seq,
                    )?;
                }
                let row_index = row.row_index;
                let _ = row_index;
            }
            WitnessKind::WorldError => {
                return Err(KernelError::new(
                    InvalidationReason::WorldExitUnexpected,
                    "guest-reported-world-error",
                    "guest reported terminal world error",
                ));
            }
            WitnessKind::FixtureNote => {}
        }
        Ok(())
    }

    fn write_row_operational(&self, row: &RowRuntime) -> KernelResult<()> {
        let document = obj([
            ("schemaVersion", i(1)),
            ("kind", s(ROW_OPERATIONAL_KIND)),
            ("rowKey", row.key.to_json()),
            ("rowId", s(&row.row_id)),
            ("capabilityId", s(&row.capability.capability_id)),
            ("attemptIndex", i(0)),
            ("startedAt", s(canonical_now())),
            ("finishedAt", s(canonical_now())),
            ("timestampAuthority", s("self_asserted_not_external")),
            ("hostAcceptedModelCalls", i(i64::from(row.accepted_calls))),
            (
                "cpu",
                arr([
                    obj([
                        ("semanticClass", s("scientific-row-start-inference-budget")),
                        ("meterOrigin", s("fixture-synthetic")),
                        ("unit", s("microseconds")),
                        (
                            "valueMicros",
                            i(self.cpu.accepted_inference_micros() as i64),
                        ),
                    ]),
                    obj([
                        ("semanticClass", s("operational-workload-cost")),
                        ("meterOrigin", s("fixture-synthetic")),
                        ("unit", s("microseconds")),
                        ("valueMicros", i(self.cpu.workload_micros() as i64)),
                    ]),
                    obj([
                        ("semanticClass", s("host-protection-cap")),
                        ("meterOrigin", s("fixture-synthetic")),
                        ("unit", s("microseconds")),
                        ("valueMicros", i(self.cpu.host_protection_micros() as i64)),
                    ]),
                ]),
            ),
            ("journalStateDigest", s(sha256_hex(row.row_id.as_bytes()))),
            ("outcomeFieldsPersisted", b(false)),
            ("analysisPermitted", b(false)),
            ("hardwareIsolation", b(false)),
            (
                "scientificAdmissibility",
                s("machinery-only-never-measurement"),
            ),
        ]);
        crate::schema::validate_embedded_schema(
            include_str!("../schema/v1/row-operational-result.schema.json"),
            &document,
        )?;
        self.custody
            .append_jsonl("rows/row-operational.jsonl", &document)
    }

    fn write_invalidation(&mut self, error: &KernelError) -> KernelResult<Json> {
        if let Some(existing) = &self.invalidation {
            return Ok(existing.clone());
        }
        if let Some(mut row) = self.active_row.take() {
            for state in [WorldState::FailedTerminal, WorldState::QuarantinedForSeal] {
                transition_world(
                    &mut row.workload_world,
                    state,
                    &self.custody,
                    &mut self.world_event_seq,
                )?;
                transition_world(
                    &mut row.inference_world,
                    state,
                    &self.custody,
                    &mut self.world_event_seq,
                )?;
            }
            self.retired_worlds.push(row.workload_world.clone());
            self.retired_worlds.push(row.inference_world.clone());
        }
        self.seal_retired_worlds()?;
        let document = obj([
            ("schemaVersion", i(1)),
            ("kind", s(INVALIDATION_KIND)),
            (
                "invalidationId",
                s(format!("invalidation-{}", self.host_seq)),
            ),
            ("scope", s("epoch")),
            ("terminality", s("terminal-no-silent-rerun")),
            ("reason", s(error.reason.as_str())),
            ("firstObservingHostSeq", i(self.host_seq as i64)),
            ("detailClass", s(&error.detail_class)),
            ("artifactRefs", arr(Vec::new())),
            ("scientificAdmissibility", s("none")),
            (
                "retryWording",
                s("same-row-id-reuse-prohibited-new-attempt-requires-governance"),
            ),
            ("observedAt", s(canonical_now())),
            ("timestampAuthority", s("self_asserted_not_external")),
        ]);
        crate::schema::validate_embedded_schema(
            include_str!("../schema/v1/invalidation.schema.json"),
            &document,
        )?;
        self.custody
            .write_exclusive_json("invalidation/invalidation.json", &document)?;
        self.invalidation = Some(document.clone());
        Ok(document)
    }
}

fn transition_world(
    world: &mut World,
    state: WorldState,
    custody: &OutputCustody,
    event_seq: &mut u64,
) -> KernelResult<()> {
    let prior = world.transition(state)?;
    *event_seq += 1;
    let event = world.event_json(*event_seq, &canonical_now(), prior, state);
    crate::schema::validate_embedded_schema(
        include_str!("../schema/v1/world-event.schema.json"),
        &event,
    )?;
    custody.append_jsonl("lifecycle/world-events.jsonl", &event)
}
