/**
 * Strict evidence JSON utilities.
 *
 * Ordinary JSON.parse is lossy in the presence of duplicate object keys: the
 * last key wins and earlier bytes disappear from the parsed representation.
 * Evidence validation must reject that ambiguity at every nesting level. This
 * parser implements the JSON grammar directly; errors identify positions and
 * object-key paths without echoing full input lines or values. It is a
 * parser/boundary utility only, not evidence of execution.
 */

function syntaxError(message) {
  return Object.assign(new Error(message), { code: "ESTRICT_JSON" });
}

function keyPath(path) {
  return path.length === 0 ? "$" : `$${path.map((part) => typeof part === "number" ? `[${part}]` : `.${part}`).join("")}`;
}

/** Parse one JSON text while rejecting duplicate object keys recursively. */
export function parseStrictJson(text, { label = "JSON" } = {}) {
  if (typeof text !== "string") throw syntaxError(`${label}: input is not text`);
  let pos = 0;

  const atEnd = () => pos >= text.length;
  const peek = () => text[pos];
  const skipWhitespace = () => {
    while (pos < text.length && (text[pos] === " " || text[pos] === "\t" || text[pos] === "\n" || text[pos] === "\r")) pos++;
  };
  const fail = (message) => {
    throw syntaxError(`${label}: ${message} at character ${pos}`);
  };

  function parseStringRaw() {
    if (peek() !== "\"") fail("expected a string");
    const start = pos;
    pos++;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\"") {
        pos++;
        const raw = text.slice(start, pos);
        try {
          return JSON.parse(raw);
        } catch {
          throw syntaxError(`${label}: malformed string at character ${start}`);
        }
      }
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch < " ") throw syntaxError(`${label}: unescaped control character in string at character ${pos}`);
      pos++;
    }
    throw syntaxError(`${label}: unterminated string at character ${start}`);
  }

  function parseNumber() {
    const start = pos;
    if (peek() === "-") pos++;
    if (peek() === "0") pos++;
    else if (peek() >= "1" && peek() <= "9") {
      while (peek() >= "0" && peek() <= "9") pos++;
    } else fail("malformed number");
    if (peek() === ".") {
      pos++;
      if (!(peek() >= "0" && peek() <= "9")) fail("malformed number fraction");
      while (peek() >= "0" && peek() <= "9") pos++;
    }
    if (peek() === "e" || peek() === "E") {
      pos++;
      if (peek() === "+" || peek() === "-") pos++;
      if (!(peek() >= "0" && peek() <= "9")) fail("malformed number exponent");
      while (peek() >= "0" && peek() <= "9") pos++;
    }
    return JSON.parse(text.slice(start, pos));
  }

  function parseLiteral(literal, value) {
    if (text.slice(pos, pos + literal.length) !== literal) fail("malformed JSON value");
    pos += literal.length;
    return value;
  }

  function parseArray(path) {
    const out = [];
    pos++;
    skipWhitespace();
    if (peek() === "]") {
      pos++;
      return out;
    }
    for (;;) {
      skipWhitespace();
      out.push(parseValue([...path, out.length]));
      skipWhitespace();
      if (peek() === ",") {
        pos++;
        continue;
      }
      if (peek() === "]") {
        pos++;
        return out;
      }
      fail("expected comma or closing bracket in array");
    }
  }

  function parseObject(path) {
    const out = {};
    pos++;
    skipWhitespace();
    if (peek() === "}") {
      pos++;
      return out;
    }
    for (;;) {
      skipWhitespace();
      if (peek() !== "\"") fail("expected object key string");
      const key = parseStringRaw();
      if (Object.hasOwn(out, key)) {
        throw syntaxError(`${label}: duplicate object key at ${keyPath([...path, key])}`);
      }
      skipWhitespace();
      if (peek() !== ":") fail("expected colon after object key");
      pos++;
      skipWhitespace();
      Object.defineProperty(out, key, { value: parseValue([...path, key]), writable: true, enumerable: true, configurable: true });
      skipWhitespace();
      if (peek() === ",") {
        pos++;
        continue;
      }
      if (peek() === "}") {
        pos++;
        return out;
      }
      fail("expected comma or closing brace in object");
    }
  }

  function parseValue(path) {
    skipWhitespace();
    if (atEnd()) fail("unexpected end of JSON input");
    const ch = peek();
    if (ch === "{") return parseObject(path);
    if (ch === "[") return parseArray(path);
    if (ch === "\"") return parseStringRaw();
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    if (ch === "t") return parseLiteral("true", true);
    if (ch === "f") return parseLiteral("false", false);
    if (ch === "n") return parseLiteral("null", null);
    fail("malformed JSON value");
  }

  const value = parseValue([]);
  skipWhitespace();
  if (!atEnd()) fail("trailing non-whitespace input");
  return value;
}

/** Parse strict JSONL records. Blank lines are malformed by default. */
export function parseStrictJsonl(text, label, problems, { rejectBlankLines = true } = {}) {
  const records = [];
  const lines = text.split("\n");
  if (lines.length > 0 && lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    if (line.length === 0 || !line.trim()) {
      if (rejectBlankLines) problems.push(`${label}:${index + 1}: blank JSONL record`);
      continue;
    }
    try {
      records.push(parseStrictJson(line, { label: `${label}:${index + 1}` }));
    } catch {
      problems.push(`${label}:${index + 1}: malformed or duplicate-key JSONL record`);
    }
  }
  return records;
}

/**
 * Exact canonical UTC ISO-8601 instant shape used by replication evidence:
 * YYYY-MM-DDTHH:MM:SS.sssZ, with a real calendar date/time. This is exactly
 * the shape emitted by Date.prototype.toISOString(); host Date.parse fallback
 * formats are not accepted.
 */
export function isCanonicalIsoTimestamp(value) {
  if (typeof value !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

export function canonicalIsoChronologyValid(startedAt, finishedAt) {
  return isCanonicalIsoTimestamp(startedAt) && isCanonicalIsoTimestamp(finishedAt) && Date.parse(finishedAt) >= Date.parse(startedAt);
}
