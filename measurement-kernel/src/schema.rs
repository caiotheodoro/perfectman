use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{is_canonical_timestamp, is_row_id, is_sha256_hex, parse_strict_json, Json};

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
        ) && !key.starts_with("x-")
        {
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
            if object.get("additionalProperties").and_then(Json::as_bool) == Some(false)
                && !object.contains_key("x-discriminatedObject")
            {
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
    // Versioned kernel extension for exact discriminated contracts. The
    // generic object validation above first closes the carrier object; these
    // rules then select the exact contract named by a machine-readable enum
    // discriminator. Unknown or missing discriminators fail closed rather
    // than falling back to a coarse payload/object type.
    if let Json::Object(instance_object) = instance {
        if let Some(spec) = object
            .get("x-discriminatedObject")
            .and_then(Json::as_object)
        {
            let discriminator = spec
                .get("discriminator")
                .and_then(Json::as_str)
                .unwrap_or("op");
            let contracts = spec.get("contracts").and_then(Json::as_object);
            let selected = instance_object
                .get(discriminator)
                .and_then(Json::as_str)
                .and_then(|kind| contracts?.get(kind));
            let contract =
                selected.ok_or_else(|| schema_error(path, "discriminator-contract-missing"))?;
            validate_node(contract, instance, path)?;
        }
        if let Some(spec) = object
            .get("x-discriminatedPayload")
            .and_then(Json::as_object)
        {
            let discriminator = spec
                .get("discriminator")
                .and_then(Json::as_str)
                .unwrap_or("kind");
            let payload_property = spec
                .get("payloadProperty")
                .and_then(Json::as_str)
                .unwrap_or("payload");
            let contracts = spec.get("contracts").and_then(Json::as_object);
            let selected = instance_object
                .get(discriminator)
                .and_then(Json::as_str)
                .and_then(|kind| contracts?.get(kind));
            let contract = selected
                .ok_or_else(|| schema_error(path, "payload-discriminator-contract-missing"))?;
            let payload = instance_object
                .get(payload_property)
                .ok_or_else(|| schema_error(path, "discriminated-payload-missing"))?;
            validate_node(contract, payload, &format!("{path}.{payload_property}"))?;
        }
    }
    Ok(())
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

fn pattern_matches(pattern: &str, text: &str) -> bool {
    match pattern {
        "^[0-9a-f]{64}$" => is_sha256_hex(text),
        "^row-[0-9a-f]{32}$" => is_row_id(text),
        "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$" => {
            is_canonical_timestamp(text)
        }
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
