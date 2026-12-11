/**
 * Typed evidence-filesystem kernel for experiment-5 prefreeze machinery.
 *
 * This module is machinery only. It authenticates bytes present locally at
 * validation time; it does not prove sanctioned execution, owner authorization,
 * an external freeze commit/tag/comment, or the truth of any measurement.
 * Validation errors intentionally carry paths, types, counts, and mismatch
 * classes only — never file content, prompts, completions, speech, motives, or
 * outcome values.
 */
import { constants, closeSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";

export const ENTRY_TYPES = Object.freeze([
  "regular-file",
  "directory",
  "symlink",
  "fifo",
  "socket",
  "block-device",
  "character-device",
  "other-nonregular",
  "absent",
]);

export function compareUtf8Bytes(a, b) {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function sortUtf8(values) {
  return [...values].sort(compareUtf8Bytes);
}

/** Validate and normalize a repository-relative POSIX path. */
export function normalizeRepoRelativePath(rel) {
  if (typeof rel !== "string" || rel.length === 0 || rel.includes("\0")) throw new Error("controlled path is empty or contains NUL");
  if (isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel)) throw new Error(`controlled path is absolute or drive-qualified: ${rel}`);
  const parts = rel.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) {
    throw new Error(`controlled path has an empty, dot, parent, or non-POSIX component: ${rel}`);
  }
  return parts.join("/");
}

export function entryType(stats) {
  if (!stats) return "absent";
  if (stats.isFile()) return "regular-file";
  if (stats.isDirectory()) return "directory";
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isFIFO()) return "fifo";
  if (stats.isSocket()) return "socket";
  if (stats.isBlockDevice()) return "block-device";
  if (stats.isCharacterDevice()) return "character-device";
  return "other-nonregular";
}

export function classifyPath(path) {
  try {
    return entryType(lstatSync(path));
  } catch (error) {
    if (error && error.code === "ENOENT") return "absent";
    return "other-nonregular";
  }
}

function safeLstat(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}


/** Validate a controlled repository-relative directory through every parent component. */
export function validateControlledDirectoryPath(root, rel = ".") {
  const rootAbsolute = resolve(root);
  const rootStats = safeLstat(rootAbsolute);
  if (!rootStats || !rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw Object.assign(new Error("boundary violation: controlled root is absent, non-directory, or a symlink"), { code: "EVIDENCE_BOUNDARY" });
  }
  if (rel === ".") return rootAbsolute;
  const normalized = normalizeRepoRelativePath(rel);
  let cursor = rootAbsolute;
  const parts = normalized.split("/");
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part);
    const stats = safeLstat(cursor);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
      throw Object.assign(new Error(`boundary violation: directory component is not a real directory: ${parts.slice(0, index + 1).join("/")}`), { code: "EVIDENCE_BOUNDARY" });
    }
  }
  return cursor;
}

/**
 * Open a controlled regular file only after exact parent/final type checks.
 * The returned object owns an already-open descriptor. Callers must close it.
 */
export function openControlledRegularFile(root, rel, { rejectHardLinks = false } = {}) {
  const normalized = normalizeRepoRelativePath(rel);
  const rootAbsolute = resolve(root);
  const rootStats = safeLstat(rootAbsolute);
  if (!rootStats || !rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw Object.assign(new Error("boundary violation: controlled root is absent, non-directory, or a symlink"), { code: "EVIDENCE_BOUNDARY" });
  }
  const parts = normalized.split("/");
  let cursor = rootAbsolute;
  for (const [index, part] of parts.slice(0, -1).entries()) {
    cursor = join(cursor, part);
    const stats = safeLstat(cursor);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
      throw Object.assign(new Error(`boundary violation: parent component is not a real directory: ${parts.slice(0, index + 1).join("/")}`), { code: "EVIDENCE_BOUNDARY" });
    }
  }
  const target = join(rootAbsolute, ...parts);
  const before = safeLstat(target);
  if (!before || !before.isFile()) {
    throw Object.assign(new Error(`boundary violation: required artifact is not a regular file: ${normalized} (${entryType(before)})`), { code: "EVIDENCE_BOUNDARY" });
  }
  if (rejectHardLinks && before.nlink !== 1) {
    throw Object.assign(new Error(`boundary violation: evidence artifact has ambiguous hard-link custody: ${normalized}`), { code: "EVIDENCE_BOUNDARY" });
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = openSync(target, flags);
  } catch {
    throw Object.assign(new Error(`boundary violation: artifact cannot be opened without following links: ${normalized}`), { code: "EVIDENCE_BOUNDARY" });
  }
  try {
    const after = fstatSync(fd);
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) {
      throw Object.assign(new Error(`boundary violation: opened artifact identity changed: ${normalized}`), { code: "EVIDENCE_BOUNDARY" });
    }
    if (rejectHardLinks && after.nlink !== 1) {
      throw Object.assign(new Error(`boundary violation: evidence artifact has ambiguous hard-link custody: ${normalized}`), { code: "EVIDENCE_BOUNDARY" });
    }
    return { fd, path: target, rel: normalized, dev: after.dev, ino: after.ino };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function readControlledRegularFile(root, rel, options = {}) {
  const opened = openControlledRegularFile(root, rel, options);
  try {
    return readFileSync(opened.fd);
  } finally {
    closeSync(opened.fd);
  }
}

export function readControlledUtf8(root, rel, options = {}) {
  return readControlledRegularFile(root, rel, options).toString("utf8");
}

/** Hash bytes through one controlled descriptor read. */
export function sha256ControlledRegularFile(root, rel, options = {}) {
  return createHash("sha256").update(readControlledRegularFile(root, rel, options)).digest("hex");
}

/**
 * The single shared type-aware walker. It never follows symlinks, never hides
 * non-regular entries, and returns deterministic UTF-8-byte inventories.
 */
export function walkEvidenceTree(root, { rootRel = ".", excludeNames = [] } = {}) {
  const absoluteRoot = resolve(root);
  const files = [];
  const directories = [];
  const violations = [];
  const violation = (path, type, violationClass) => violations.push({ path, type, violationClass });
  const rootStats = safeLstat(absoluteRoot);
  if (!rootStats) {
    violation(rootRel, "absent", "root-absent");
    return finish();
  }
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    violation(rootRel, entryType(rootStats), "root-not-real-directory");
    return finish();
  }

  const walk = (absolute, rel) => {
    let entries;
    try {
      entries = readdirSync(absolute, { withFileTypes: false }).sort(compareUtf8Bytes);
    } catch {
      violation(rel, "directory", "directory-unreadable");
      return;
    }
    for (const name of entries) {
      if (excludeNames.includes(name)) continue;
      if (name.includes("\0")) {
        violation(rel ? `${rel}/${name}` : name, "other-nonregular", "malformed-name");
        continue;
      }
      const childRel = rel && rel !== "." ? `${rel}/${name}` : name;
      const childAbs = join(absolute, name);
      const stats = safeLstat(childAbs);
      const type = entryType(stats);
      if (type === "regular-file") {
        files.push(childRel);
      } else if (type === "directory") {
        directories.push(childRel);
        walk(childAbs, childRel);
      } else {
        violation(childRel, type, "nonregular-or-link-entry");
      }
    }
  };
  walk(absoluteRoot, rootRel === "." ? "" : rootRel);

  function finish() {
    return {
      files: sortUtf8(files),
      directories: sortUtf8(directories),
      violations: violations.sort((a, b) => compareUtf8Bytes(a.path, b.path) || compareUtf8Bytes(a.violationClass, b.violationClass)),
    };
  }
  return finish();
}

function keySet(values) {
  return new Set(values);
}

/**
 * Validate an exact controlled namespace. `files`/`directories` are exact
 * complete inventories below root; omit a field only for a non-exact recursive
 * namespace. Empty unexpected directories are therefore violations.
 */
export function validateExactNamespace(root, { files = [], directories = [], rejectHardLinks = true, label = "namespace" } = {}) {
  const inventory = walkEvidenceTree(root);
  const problems = [];
  for (const item of inventory.violations) problems.push(`${label}: ${item.path} is ${item.type} (${item.violationClass})`);
  const expectedFiles = keySet(files);
  const expectedDirectories = keySet(directories);
  const actualFiles = keySet(inventory.files);
  const actualDirectories = keySet(inventory.directories);
  for (const rel of sortUtf8([...actualFiles].filter((x) => !expectedFiles.has(x)))) problems.push(`${label}: unexpected regular file ${rel}`);
  for (const rel of sortUtf8([...expectedFiles].filter((x) => !actualFiles.has(x)))) problems.push(`${label}: required regular file absent ${rel}`);
  for (const rel of sortUtf8([...actualDirectories].filter((x) => !expectedDirectories.has(x)))) problems.push(`${label}: unexpected directory ${rel}`);
  for (const rel of sortUtf8([...expectedDirectories].filter((x) => !actualDirectories.has(x)))) problems.push(`${label}: required directory absent ${rel}`);
  if (rejectHardLinks) {
    for (const rel of inventory.files) {
      try {
        const opened = openControlledRegularFile(root, rel, { rejectHardLinks: true });
        closeSync(opened.fd);
      } catch (error) {
        problems.push(`${label}: ${rel} ${error.message.replace(/^boundary violation: /, "")}`);
      }
    }
  }
  return { ok: problems.length === 0, problems, inventory };
}

/** Atomically create exactly one controlled output once; overwrite is impossible. */
export function writeExclusiveControlledFile(root, rel, bytes, { validateBeforeWrite = null } = {}) {
  const normalized = normalizeRepoRelativePath(rel);
  if (typeof validateBeforeWrite === "function") validateBeforeWrite();
  const target = join(resolve(root), ...normalized.split("/"));
  const parentType = classifyPath(dirname(target));
  if (parentType !== "directory") throw new Error(`boundary violation: output parent is not a real directory: ${normalized}`);
  try {
    writeFileSync(target, bytes, { flag: "wx" });
  } catch (error) {
    if (error && error.code === "EEXIST") throw new Error(`refusing to overwrite an existing canonical output: ${normalized}`);
    throw new Error(`canonical output creation failed for ${normalized}: ${error?.code ?? "write-error"}`);
  }
  const actual = readControlledRegularFile(root, normalized, { rejectHardLinks: true });
  const expected = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes));
  if (!actual.equals(expected)) throw new Error(`canonical output verification mismatch after creation: ${normalized}; overwrite/repair is forbidden`);
  return normalized;
}

export { resolve as resolveEvidenceRoot, join as joinEvidencePath, sep as evidencePathSeparator, normalize as normalizeEvidencePath };
