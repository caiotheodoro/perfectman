use crate::error::{InvalidationReason, KernelError, KernelResult};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Json {
    Null,
    Bool(bool),
    Int(i64),
    String(String),
    Array(Vec<Json>),
    Object(BTreeMap<String, Json>),
}

impl Json {
    pub fn object(entries: impl IntoIterator<Item = (impl Into<String>, Json)>) -> Self {
        Self::Object(entries.into_iter().map(|(k, v)| (k.into(), v)).collect())
    }

    pub fn as_object(&self) -> Option<&BTreeMap<String, Json>> {
        match self {
            Self::Object(value) => Some(value),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[Json]> {
        match self {
            Self::Array(value) => Some(value),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(value) => Some(value),
            _ => None,
        }
    }

    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Int(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(value) => Some(*value),
            _ => None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&Json> {
        self.as_object()?.get(key)
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut Json> {
        match self {
            Self::Object(value) => value.get_mut(key),
            _ => None,
        }
    }
}

pub fn obj(entries: impl IntoIterator<Item = (impl Into<String>, Json)>) -> Json {
    Json::object(entries)
}

pub fn s(value: impl Into<String>) -> Json {
    Json::String(value.into())
}

pub fn i(value: i64) -> Json {
    Json::Int(value)
}

pub fn b(value: bool) -> Json {
    Json::Bool(value)
}

pub fn arr(values: impl IntoIterator<Item = Json>) -> Json {
    Json::Array(values.into_iter().collect())
}

pub fn canonical_json(value: &Json) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Json, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(false) => out.push_str("false"),
        Json::Bool(true) => out.push_str("true"),
        Json::Int(number) => out.push_str(&number.to_string()),
        Json::String(text) => write_json_string(text, out),
        Json::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index != 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Json::Object(entries) => {
            out.push('{');
            for (index, (key, item)) in entries.iter().enumerate() {
                if index != 0 {
                    out.push(',');
                }
                write_json_string(key, out);
                out.push(':');
                write_canonical(item, out);
            }
            out.push('}');
        }
    }
}

fn write_json_string(text: &str, out: &mut String) {
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if ch <= '\u{001f}' => {
                out.push_str(&format!("\\u{:04x}", u32::from(ch)));
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

pub fn parse_strict_json(bytes: &[u8]) -> KernelResult<Json> {
    let text = std::str::from_utf8(bytes).map_err(|_| {
        KernelError::new(
            InvalidationReason::SchemaViolation,
            "invalid-utf8",
            "input is not valid UTF-8",
        )
    })?;
    if text.trim().is_empty() {
        return Err(KernelError::new(
            InvalidationReason::SchemaViolation,
            "empty-json",
            "input is empty",
        ));
    }
    let mut parser = Parser {
        bytes: text.as_bytes(),
        pos: 0,
    };
    parser.skip_ws();
    let value = parser.parse_value_at(0)?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err(parse_error("trailing-bytes"));
    }
    Ok(value)
}

pub fn parse_strict_jsonl(bytes: &[u8]) -> KernelResult<Vec<Json>> {
    let text = std::str::from_utf8(bytes).map_err(|_| {
        KernelError::new(
            InvalidationReason::SchemaViolation,
            "invalid-utf8",
            "input is not valid UTF-8",
        )
    })?;
    if text.is_empty() {
        return Ok(Vec::new());
    }
    if !text.ends_with('\n') {
        return Err(KernelError::new(
            InvalidationReason::OutputTruncated,
            "partial-final-jsonl-line",
            "JSONL input lacks final newline",
        ));
    }
    let mut result = Vec::new();
    for line in text.split_terminator('\n') {
        if line.trim().is_empty() {
            return Err(KernelError::new(
                InvalidationReason::SchemaViolation,
                "blank-jsonl-record",
                "blank JSONL record",
            ));
        }
        result.push(parse_strict_json(line.as_bytes())?);
    }
    Ok(result)
}

fn parse_error(class: &'static str) -> KernelError {
    KernelError::new(
        InvalidationReason::SchemaViolation,
        class,
        "strict JSON parse failure",
    )
}

fn duplicate_key_error() -> KernelError {
    KernelError::new(
        InvalidationReason::DuplicateJsonKey,
        "duplicate-object-key",
        "strict JSON parser rejected a duplicate object key",
    )
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl Parser<'_> {
    fn skip_ws(&mut self) {
        while matches!(self.bytes.get(self.pos), Some(b' ' | b'\n' | b'\r' | b'\t')) {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn take(&mut self) -> Option<u8> {
        let value = self.peek()?;
        self.pos += 1;
        Some(value)
    }

    fn parse_value_at(&mut self, depth: usize) -> KernelResult<Json> {
        if depth > 64 {
            return Err(parse_error("maximum-json-depth-exceeded"));
        }
        match self.peek() {
            Some(b'n') => self.literal("null", Json::Null),
            Some(b't') => self.literal("true", Json::Bool(true)),
            Some(b'f') => self.literal("false", Json::Bool(false)),
            Some(b'"') => self.parse_string().map(Json::String),
            Some(b'-' | b'0'..=b'9') => self.parse_number().map(Json::Int),
            Some(b'[') => self.parse_array_at(depth),
            Some(b'{') => self.parse_object_at(depth),
            _ => Err(parse_error("unexpected-token")),
        }
    }

    fn literal(&mut self, literal: &str, value: Json) -> KernelResult<Json> {
        if self.bytes.len() >= self.pos + literal.len()
            && &self.bytes[self.pos..self.pos + literal.len()] == literal.as_bytes()
        {
            self.pos += literal.len();
            Ok(value)
        } else {
            Err(parse_error("bad-literal"))
        }
    }

    fn parse_array_at(&mut self, depth: usize) -> KernelResult<Json> {
        debug_assert_eq!(self.take(), Some(b'['));
        self.skip_ws();
        let mut values = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Json::Array(values));
        }
        loop {
            self.skip_ws();
            values.push(self.parse_value_at(depth + 1)?);
            self.skip_ws();
            match self.take() {
                Some(b',') => continue,
                Some(b']') => return Ok(Json::Array(values)),
                _ => return Err(parse_error("unterminated-array")),
            }
        }
    }

    fn parse_object_at(&mut self, depth: usize) -> KernelResult<Json> {
        debug_assert_eq!(self.take(), Some(b'{'));
        self.skip_ws();
        let mut values = BTreeMap::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Json::Object(values));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(parse_error("object-key-not-string"));
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.take() != Some(b':') {
                return Err(parse_error("missing-object-colon"));
            }
            self.skip_ws();
            let value = self.parse_value_at(depth + 1)?;
            if values.insert(key, value).is_some() {
                return Err(duplicate_key_error());
            }
            self.skip_ws();
            match self.take() {
                Some(b',') => continue,
                Some(b'}') => return Ok(Json::Object(values)),
                _ => return Err(parse_error("unterminated-object")),
            }
        }
    }

    fn parse_number(&mut self) -> KernelResult<i64> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err(parse_error("leading-zero"));
                }
            }
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(parse_error("bad-number")),
        }
        if matches!(self.peek(), Some(b'.' | b'e' | b'E')) {
            return Err(KernelError::new(
                InvalidationReason::TypeMismatch,
                "non-integer-number",
                "cross-language contracts admit integer numbers only",
            ));
        }
        let raw = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| parse_error("bad-number"))?;
        raw.parse::<i64>().map_err(|_| {
            KernelError::new(
                InvalidationReason::TypeMismatch,
                "integer-overflow",
                "integer is outside signed 64-bit range",
            )
        })
    }

    fn parse_string(&mut self) -> KernelResult<String> {
        if self.take() != Some(b'"') {
            return Err(parse_error("expected-string"));
        }
        let mut out = String::new();
        loop {
            let byte = self
                .take()
                .ok_or_else(|| parse_error("unterminated-string"))?;
            match byte {
                b'"' => return Ok(out),
                b'\\' => {
                    let escape = self
                        .take()
                        .ok_or_else(|| parse_error("unterminated-escape"))?;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let first = self.parse_hex4()?;
                            if (0xd800..=0xdbff).contains(&first) {
                                if self.take() != Some(b'\\') || self.take() != Some(b'u') {
                                    return Err(parse_error("unpaired-surrogate"));
                                }
                                let second = self.parse_hex4()?;
                                if !(0xdc00..=0xdfff).contains(&second) {
                                    return Err(parse_error("unpaired-surrogate"));
                                }
                                let scalar = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
                                out.push(
                                    char::from_u32(scalar)
                                        .ok_or_else(|| parse_error("bad-scalar"))?,
                                );
                            } else if (0xdc00..=0xdfff).contains(&first) {
                                return Err(parse_error("unpaired-surrogate"));
                            } else {
                                out.push(
                                    char::from_u32(first)
                                        .ok_or_else(|| parse_error("bad-scalar"))?,
                                );
                            }
                        }
                        _ => return Err(parse_error("bad-escape")),
                    }
                }
                0x00..=0x1f => return Err(parse_error("unescaped-control")),
                byte if byte < 0x80 => out.push(char::from(byte)),
                _ => {
                    let start = self.pos - 1;
                    let len = utf8_len(byte).ok_or_else(|| parse_error("invalid-utf8"))?;
                    if self.pos - 1 + len > self.bytes.len() {
                        return Err(parse_error("invalid-utf8"));
                    }
                    self.pos += len - 1;
                    let slice = &self.bytes[start..start + len];
                    let text =
                        std::str::from_utf8(slice).map_err(|_| parse_error("invalid-utf8"))?;
                    out.push_str(text);
                }
            }
        }
    }

    fn parse_hex4(&mut self) -> KernelResult<u32> {
        if self.pos + 4 > self.bytes.len() {
            return Err(parse_error("bad-unicode-escape"));
        }
        let mut value = 0u32;
        for _ in 0..4 {
            let byte = self
                .take()
                .ok_or_else(|| parse_error("bad-unicode-escape"))?;
            let digit = match byte {
                b'0'..=b'9' => u32::from(byte - b'0'),
                b'a'..=b'f' => u32::from(byte - b'a' + 10),
                b'A'..=b'F' => u32::from(byte - b'A' + 10),
                _ => return Err(parse_error("bad-unicode-escape")),
            };
            value = (value << 4) | digit;
        }
        Ok(value)
    }
}

fn utf8_len(first: u8) -> Option<usize> {
    match first {
        0xc2..=0xdf => Some(2),
        0xe0..=0xef => Some(3),
        0xf0..=0xf4 => Some(4),
        _ => None,
    }
}

pub fn require_object<'a>(value: &'a Json, what: &str) -> KernelResult<&'a BTreeMap<String, Json>> {
    value.as_object().ok_or_else(|| {
        KernelError::new(
            InvalidationReason::TypeMismatch,
            format!("{what}-not-object"),
            format!("{what} must be an object"),
        )
    })
}

pub fn exact_keys(
    object: &BTreeMap<String, Json>,
    expected: &[&str],
    what: &str,
) -> KernelResult<()> {
    for key in expected {
        if !object.contains_key(*key) {
            return Err(KernelError::new(
                InvalidationReason::MissingField,
                format!("{what}-missing-field"),
                format!("{what} is missing required field {key}"),
            ));
        }
    }
    for key in object.keys() {
        if !expected.contains(&key.as_str()) {
            return Err(KernelError::new(
                InvalidationReason::ForeignField,
                format!("{what}-foreign-field"),
                format!("{what} contains foreign field {key}"),
            ));
        }
    }
    Ok(())
}

pub fn required_string<'a>(
    object: &'a BTreeMap<String, Json>,
    key: &str,
    what: &str,
) -> KernelResult<&'a str> {
    object
        .get(key)
        .and_then(Json::as_str)
        .ok_or_else(|| KernelError::new(InvalidationReason::TypeMismatch, what, "expected string"))
}

pub const MAX_EXACT_CROSS_LANGUAGE_INTEGER: i64 = 9_007_199_254_740_991;

pub fn required_i64(object: &BTreeMap<String, Json>, key: &str, what: &str) -> KernelResult<i64> {
    let value = object.get(key).and_then(Json::as_i64).ok_or_else(|| {
        KernelError::new(InvalidationReason::TypeMismatch, what, "expected integer")
    })?;
    if value > MAX_EXACT_CROSS_LANGUAGE_INTEGER {
        return Err(KernelError::new(
            InvalidationReason::TypeMismatch,
            format!("{what}-{key}-cross-language-integer-range"),
            "integer exceeds the exact JavaScript safe-integer contract boundary",
        ));
    }
    Ok(value)
}

pub fn required_bool(object: &BTreeMap<String, Json>, key: &str, what: &str) -> KernelResult<bool> {
    object
        .get(key)
        .and_then(Json::as_bool)
        .ok_or_else(|| KernelError::new(InvalidationReason::TypeMismatch, what, "expected boolean"))
}

pub fn is_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

pub fn is_sha256_hex(value: &str) -> bool {
    is_hex(value, 64)
}

pub fn is_row_id(value: &str) -> bool {
    value.len() == 36 && value.starts_with("row-") && is_hex(&value[4..], 32)
}

pub fn is_epoch_id(value: &str) -> bool {
    value.len() == 30 && value.starts_with("epoch-") && is_hex(&value[6..], 24)
}

pub fn is_canonical_timestamp(value: &str) -> bool {
    // Exact shape YYYY-MM-DDTHH:MM:SS.sssZ plus Gregorian calendar/range validation. Leap-second notation is outside the v1 canonical transport profile.
    let bytes = value.as_bytes();
    if bytes.len() != 24
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'.'
        || bytes[23] != b'Z'
    {
        return false;
    }
    if !bytes.iter().enumerate().all(|(index, byte)| {
        matches!(index, 4 | 7 | 10 | 13 | 16 | 19 | 23) || byte.is_ascii_digit()
    }) {
        return false;
    }
    let parse = |range: std::ops::Range<usize>| value[range].parse::<u32>().unwrap_or(u32::MAX);
    let year = parse(0..4);
    let month = parse(5..7);
    let day = parse(8..10);
    let hour = parse(11..13);
    let minute = parse(14..16);
    let second = parse(17..19);
    if year == 0 || !(1..=12).contains(&month) || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    day >= 1 && day <= days[(month - 1) as usize]
}
