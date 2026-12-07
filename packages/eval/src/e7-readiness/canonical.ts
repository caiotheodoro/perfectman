import { createHash } from "node:crypto";

/**
 * Byte-stable canonical JSON for measurement artifacts. Object keys are sorted,
 * Maps become sorted objects, and undefined object fields are omitted exactly as
 * JSON.stringify would omit them. This is artifact machinery only; it does not
 * alter the runtime objects being measured.
 */
export function canonicalize(value: unknown): unknown {
  if (value instanceof Map) {
    const entries = [...value.entries()]
      .map(([key, entryValue]) => [String(key), canonicalize(entryValue)] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries);
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entryValue = canonicalize((value as Record<string, unknown>)[key]);
      if (entryValue !== undefined) out[key] = entryValue;
    }
    return out;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function canonicalBytes(value: unknown): Buffer {
  return Buffer.concat([Buffer.from(canonicalJson(value), "utf8"), Buffer.from("\n", "utf8")]);
}

export function sha256Hex(bytes: string | Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalBytes(value));
}

type Diff = { path: string; before: unknown; after: unknown };
const MISSING = Symbol("missing");

function missingOrValue(value: unknown): unknown {
  return value === MISSING ? "<missing>" : value;
}

function compareValues(before: unknown, after: unknown, path: string, out: Diff[]): void {
  const a = before instanceof Map ? canonicalize(before) : before;
  const b = after instanceof Map ? canonicalize(after) : after;
  if (a === MISSING || b === MISSING) {
    out.push({ path: path || "$", before: missingOrValue(a), after: missingOrValue(b) });
    return;
  }
  if (Object.is(a, b)) return;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      out.push({ path: path || "$", before: a, after: b });
      return;
    }
    if (a.length !== b.length) {
      out.push({ path: `${path}.length`, before: a.length, after: b.length });
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      compareValues(i < a.length ? a[i] : MISSING, i < b.length ? b[i] : MISSING, `${path}[${i}]`, out);
    }
    return;
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    for (const key of [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort()) {
      const childPath = path ? `${path}.${key}` : key;
      compareValues(
        Object.prototype.hasOwnProperty.call(ao, key) ? ao[key] : MISSING,
        Object.prototype.hasOwnProperty.call(bo, key) ? bo[key] : MISSING,
        childPath,
        out,
      );
    }
    return;
  }
  out.push({ path: path || "$", before: a, after: b });
}

/** Structural leaf-ish differences between two runtime/artifact values. */
export function diffValues(before: unknown, after: unknown): Diff[] {
  const out: Diff[] = [];
  compareValues(canonicalize(before), canonicalize(after), "", out);
  return out;
}

/** True when `path` is exactly a registered path or inside it. */
export function pathWithin(path: string, registeredPrefix: string): boolean {
  return path === registeredPrefix || path.startsWith(`${registeredPrefix}.`) || path.startsWith(`${registeredPrefix}[`);
}

/** Differences after removing every path under the ignored prefixes. */
export function diffOutsidePaths(before: unknown, after: unknown, ignoredPrefixes: readonly string[]): Diff[] {
  return diffValues(before, after).filter((diff) => !ignoredPrefixes.some((prefix) => pathWithin(diff.path, prefix)));
}
