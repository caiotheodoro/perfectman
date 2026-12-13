use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{
    is_canonical_timestamp, is_epoch_id, is_row_id, is_sha256_hex, parse_strict_json, Json,
};

/// The exact fixed v1 schema namespace. Ordering is byte-sorted and part of
/// the versioned contract: the schema bundle entries appear in exactly this
/// order and the bundle digest commits to it.
pub const REQUIRED_SCHEMA_FILES: &[&str] = &[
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

/// The authoritative schema bytes compiled into the kernel. Generation and
/// verification both bind the schema bundle byte-for-byte/hash-for-hash
/// against these bytes; the bundle is never an opaque self-assertion.
pub fn embedded_schema_bytes(name: &str) -> Option<&'static str> {
    Some(match name {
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
        _ => return None,
    })
}

pub fn validate_embedded_schema(schema_text: &str, instance: &Json) -> KernelResult<()> {
    let schema = parse_strict_json(schema_text.as_bytes())?;
    validate_json_schema(&schema, instance)
}

/// Validate the deliberately small JSON-Schema subset used by the closed v1
/// contracts. This is not a general-purpose schema engine; unsupported schema
/// features fail closed rather than being silently ignored.
pub fn validate_json_schema(schema: &Json, instance: &Json) -> KernelResult<()> {
    validate_node(schema, instance, "$")
}

fn validate_node(schema: &Json, instance: &Json, path: &str) -> KernelResult<()> {
    let object = crate::json::require_object(schema, "json-schema")?;
    for key in object.keys() {
        if !matches!(
            key.as_str(),
            "$schema"
                | "schemaVersion"
                | "contractKind"
                | "title"
                | "type"
                | "required"
                | "properties"
                | "additionalProperties"
                | "items"
                | "enum"
                | "const"
                | "minimum"
                | "maximum"
                | "minLength"
                | "maxLength"
                | "minItems"
                | "maxItems"
                | "pattern"
                | "oneOf"
                | "allOf"
                | "if"
                | "then"
                | "else"
                | "contains"
                | "not"
                | "uniqueItems"
                | "$comment"
        ) {
            return Err(schema_error(path, "unsupported-schema-feature"));
        }
    }
    if let Some(expected) = object.get("const") {
        if expected != instance {
            if path.ends_with(".schemaVersion") || path == "$.schemaVersion" {
                return Err(KernelError::new(
                    InvalidationReason::VersionMismatch,
                    "schema:version-mismatch",
                    format!("instance schemaVersion failed closed v1 validation at {path}"),
                ));
            }
            return Err(schema_error(path, "const-mismatch"));
        }
    }
    if let Some(values) = object.get("enum").and_then(Json::as_array) {
        if !values.iter().any(|value| value == instance) {
            return Err(schema_error(path, "enum-mismatch"));
        }
    }
    if let Some(type_value) = object.get("type") {
        let types: Vec<&str> = match type_value {
            Json::String(one) => vec![one.as_str()],
            Json::Array(many) => many.iter().filter_map(Json::as_str).collect(),
            _ => return Err(schema_error(path, "bad-schema-type")),
        };
        if !types.iter().any(|kind| type_matches(kind, instance)) {
            return Err(schema_error(path, "type-mismatch"));
        }
    }
    match instance {
        Json::Object(instance_object) => {
            let properties = object.get("properties").and_then(Json::as_object);
            if let Some(required) = object.get("required").and_then(Json::as_array) {
                for key in required.iter().filter_map(Json::as_str) {
                    if !instance_object.contains_key(key) {
                        return Err(schema_error(path, "missing-required-field"));
                    }
                }
            }
            if let Some(properties) = properties {
                for (key, child_schema) in properties {
                    if let Some(child) = instance_object.get(key) {
                        validate_node(child_schema, child, &format!("{path}.{key}"))?;
                    }
                }
            }
            if object.get("additionalProperties").and_then(Json::as_bool) == Some(false) {
                for key in instance_object.keys() {
                    if properties.is_none_or(|props| !props.contains_key(key)) {
                        return Err(schema_error(path, "foreign-field"));
                    }
                }
            }
        }
        Json::Array(items) => {
            if let Some(min) = object.get("minItems").and_then(Json::as_i64) {
                if (items.len() as i64) < min {
                    return Err(schema_error(path, "min-items"));
                }
            }
            if let Some(max) = object.get("maxItems").and_then(Json::as_i64) {
                if (items.len() as i64) > max {
                    return Err(schema_error(path, "max-items"));
                }
            }
            if let Some(child_schema) = object.get("items") {
                for (index, item) in items.iter().enumerate() {
                    validate_node(child_schema, item, &format!("{path}[{index}]"))?;
                }
            }
            if let Some(contains_schema) = object.get("contains") {
                crate::json::require_object(contains_schema, "json-schema-contains")?;
                if !items.iter().any(|item| node_valid(contains_schema, item)) {
                    return Err(schema_error(path, "contains-no-item"));
                }
            }
            if object.get("uniqueItems").and_then(Json::as_bool) == Some(true) {
                for (index, item) in items.iter().enumerate() {
                    if items[..index].contains(item) {
                        return Err(schema_error(path, "unique-items-duplicate"));
                    }
                }
            }
        }
        Json::String(text) => {
            if let Some(min) = object.get("minLength").and_then(Json::as_i64) {
                if (text.chars().count() as i64) < min {
                    return Err(schema_error(path, "min-length"));
                }
            }
            if let Some(max) = object.get("maxLength").and_then(Json::as_i64) {
                if (text.chars().count() as i64) > max {
                    return Err(schema_error(path, "max-length"));
                }
            }
            if let Some(pattern) = object.get("pattern").and_then(Json::as_str) {
                if !pattern_matches(pattern, text) {
                    return Err(schema_error(path, "pattern-mismatch"));
                }
            }
        }
        Json::Int(number) => {
            if let Some(min) = object.get("minimum").and_then(Json::as_i64) {
                if number < &min {
                    return Err(schema_error(path, "minimum"));
                }
            }
            if let Some(max) = object.get("maximum").and_then(Json::as_i64) {
                if number > &max {
                    return Err(schema_error(path, "maximum"));
                }
            }
        }
        Json::Bool(_) | Json::Null => {}
    }
    // Standard applicator composition. These keywords mean exactly what the
    // declared JSON Schema draft says for the schema language used in v1:
    // `allOf` requires every subschema, `oneOf` requires exactly one, and
    // `if`/`then`/`else` are conditional applicators. Evaluation is boolean,
    // not an `or`-classification shortcut.
    if let Some(all_of) = object.get("allOf") {
        let schemas = all_of
            .as_array()
            .ok_or_else(|| schema_error(path, "bad-schema-allOf"))?;
        if schemas.is_empty() {
            return Err(schema_error(path, "bad-schema-allOf"));
        }
        for (index, child) in schemas.iter().enumerate() {
            validate_node(child, instance, &format!("{path}/allOf[{index}]"))?;
        }
    }
    if let Some(one_of) = object.get("oneOf") {
        let schemas = one_of
            .as_array()
            .ok_or_else(|| schema_error(path, "bad-schema-oneOf"))?;
        if schemas.is_empty() {
            return Err(schema_error(path, "bad-schema-oneOf"));
        }
        let matches = schemas
            .iter()
            .filter(|child| node_valid(child, instance))
            .count();
        if matches == 0 {
            return Err(schema_error(path, "oneOf-zero-matched"));
        }
        if matches != 1 {
            return Err(schema_error(path, "oneOf-multiple-matched"));
        }
    }
    if let Some(not_schema) = object.get("not") {
        crate::json::require_object(not_schema, "json-schema-not")?;
        if node_valid(not_schema, instance) {
            return Err(schema_error(path, "not-matched"));
        }
    }
    if let Some(if_schema) = object.get("if") {
        crate::json::require_object(if_schema, "json-schema-if")?;
        let condition_passed = node_valid(if_schema, instance);
        if condition_passed {
            if let Some(then_schema) = object.get("then") {
                validate_node(then_schema, instance, &format!("{path}/then"))?;
            }
        } else if let Some(else_schema) = object.get("else") {
            validate_node(else_schema, instance, &format!("{path}/else"))?;
        }
    } else {
        // Without `if`, `then` and `else` have no validation effect under the
        // standard conditional-applicator semantics.
        if object.contains_key("then") {
            crate::json::require_object(
                object.get("then").expect("presence checked"),
                "json-schema-then",
            )?;
        }
        if object.contains_key("else") {
            crate::json::require_object(
                object.get("else").expect("presence checked"),
                "json-schema-else",
            )?;
        }
    }
    Ok(())
}

fn node_valid(schema: &Json, instance: &Json) -> bool {
    validate_node(schema, instance, "$").is_ok()
}

fn type_matches(kind: &str, instance: &Json) -> bool {
    match kind {
        "object" => matches!(instance, Json::Object(_)),
        "array" => matches!(instance, Json::Array(_)),
        "string" => matches!(instance, Json::String(_)),
        "integer" => matches!(instance, Json::Int(_)),
        "boolean" => matches!(instance, Json::Bool(_)),
        "null" => matches!(instance, Json::Null),
        _ => false,
    }
}

const CANONICAL_TIMESTAMP_PATTERN: &str = r#"^(?:(?!0000)[0-9]{4}-(?:(?:01|03|05|07|08|10|12)-(?:0[1-9]|[12][0-9]|3[01])|(?:04|06|09|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))|(?:[0-9]{2}(?:0[48]|[13579][26]|[2468][048])|(?:0[48]|[13579][26]|[2468][048])00)-02-29)T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]\.[0-9]{3}Z$"#;

fn pattern_matches(pattern: &str, text: &str) -> bool {
    match pattern {
        "^[0-9a-f]{64}$" => is_sha256_hex(text),
        "^row-[0-9a-f]{32}$" => is_row_id(text),
        "^epoch-[0-9a-f]{24}$" => is_epoch_id(text),
        CANONICAL_TIMESTAMP_PATTERN => is_canonical_timestamp(text),
        // The v1 contracts use no other patterns. Unknown patterns fail closed.
        _ => false,
    }
}

fn schema_error(path: &str, class: &str) -> KernelError {
    KernelError::new(
        InvalidationReason::SchemaViolation,
        format!("schema:{class}"),
        format!("instance failed closed v1 schema validation at {path}"),
    )
}
