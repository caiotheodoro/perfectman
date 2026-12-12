#!/usr/bin/env node
/**
 * Experiment-agnostic immutable git object authority machinery (Stage 0).
 *
 * This module derives and materializes byte manifests only from exact commit
 * objects. It deliberately performs no checkout, index, hook, filter,
 * attribute, branch, HEAD, or mutable-worktree authority reads. Passing checks
 * are machine-checkable byte consistency only, conditional on correct validator
 * execution and honest local object storage; they are not measurement evidence.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const MANIFEST_FORMAT = "perfectman-object-authority-manifest-v1";
export const ENTRIES_FORMAT = "perfectman-object-authority-entries-v1";
export const CLAIM_BOUNDARY = "machine-checkable-byte-consistency-only-no-measurement-evidence";

const ZERO_OBJECT_ID = "0".repeat(40);
const decoder = new TextDecoder("utf-8", { fatal: true });
const noFollow = fsConstants.O_NOFOLLOW ?? 0;

export class ObjectAuthorityError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "ObjectAuthorityError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details = undefined) {
  throw new ObjectAuthorityError(code, message, details);
}

function gitEnv() {
  return {
    PATH: process.env.PATH ?? "",
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
}

function gitRaw(repo, args, options = {}) {
  const result = spawnSync("git", ["--no-replace-objects", "-C", repo, ...args], {
    input: options.input,
    encoding: "buffer",
    env: gitEnv(),
    maxBuffer: options.maxBuffer ?? 1024 * 1024 * 512,
    windowsHide: true,
  });
  if (result.error) {
    fail("git-command-unavailable", `git command could not execute: ${result.error.message}`);
  }
  return result;
}

function git(repo, args, options = {}) {
  const result = gitRaw(repo, args, options);
  if (result.status !== 0) {
    const stderr = decoderText(result.stderr).trim();
    fail("git-command-failed", `git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`);
  }
  return result.stdout;
}

function decoderText(bytes) {
  try {
    return decoder.decode(bytes);
  } catch {
    return "<invalid utf-8>";
  }
}

function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function validateExactObjectId(value, label = "object id") {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value) || value === ZERO_OBJECT_ID) {
    fail("invalid-exact-object-id", `${label} must be a nonzero lowercase full 40-hex object id; refs, HEAD, branch names, and short ids are rejected`);
  }
  return value;
}

export function validateCanonicalPath(path, label = "path") {
  if (typeof path !== "string" || path.length === 0) fail("invalid-path", `${label} is empty or not a string`);
  if (path !== path.normalize("NFC")) fail("invalid-path", `${label} is not canonical NFC UTF-8: ${path}`);
  if (path.startsWith("/") || path.endsWith("/") || path.includes("\\") || path.includes("\0")) {
    fail("invalid-path", `${label} is absolute, empty-terminated, or uses a forbidden separator: ${path}`);
  }
  const parts = path.split("/");
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..") fail("path-traversal", `${label} contains an empty, dot, or dot-dot segment: ${path}`);
    if (part.toLowerCase() === ".git") fail("invalid-path", `${label} contains a forbidden .git segment: ${path}`);
    for (const ch of part) {
      const cp = ch.codePointAt(0);
      if (cp < 0x20 || cp === 0x7f) fail("invalid-path", `${label} contains a control character: ${path}`);
    }
  }
  return path;
}

function comparePathBytes(a, b) {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function normalizeClosure(closurePaths) {
  if (closurePaths === undefined || closurePaths === null) return null;
  if (!Array.isArray(closurePaths)) fail("invalid-closure", "closurePaths must be an array when supplied");
  const out = [];
  const seen = new Set();
  for (const path of closurePaths) {
    validateCanonicalPath(path, "closure path");
    if (!seen.has(path)) {
      seen.add(path);
      out.push(path);
    }
  }
  return out.sort(comparePathBytes);
}

function inClosure(path, closure) {
  if (closure === null) return true;
  return closure.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function assertNoReplacementRefs(repo) {
  const out = git(repo, ["replace", "-l"], { maxBuffer: 1024 * 1024 });
  if (out.length > 0 && decoderText(out).trim().length > 0) {
    fail("replacement-refs-present", "replacement refs exist in the object database; immutable object authority is rejected rather than resolved");
  }
}

function objectType(repo, objectId) {
  validateExactObjectId(objectId);
  return decoderText(git(repo, ["cat-file", "-t", objectId])).trim();
}

function readObjectBytes(repo, objectId, expectedType) {
  validateExactObjectId(objectId);
  const actualType = objectType(repo, objectId);
  if (actualType !== expectedType) {
    fail("wrong-object-type", `${objectId} has object type ${actualType}, expected ${expectedType}`, { actualType, expectedType });
  }
  return git(repo, ["cat-file", expectedType, objectId]);
}

function parseCommitObject(repo, commit) {
  const bytes = readObjectBytes(repo, commit, "commit");
  const headerEnd = bytes.indexOf("\n\n");
  if (headerEnd < 0) fail("malformed-commit", "commit object lacks a header/message separator");
  let header;
  try {
    header = decoder.decode(bytes.subarray(0, headerEnd));
  } catch {
    fail("malformed-commit", "commit object header is not valid UTF-8");
  }
  const lines = header.split("\n");
  const treeLines = lines.filter((line) => line.startsWith("tree "));
  if (treeLines.length !== 1 || !/^tree [0-9a-f]{40}$/.test(treeLines[0])) {
    fail("malformed-commit", "commit object does not contain exactly one full tree object id header");
  }
  const parents = [];
  for (const line of lines.filter((item) => item.startsWith("parent "))) {
    if (!/^parent [0-9a-f]{40}$/.test(line)) fail("malformed-commit", "commit object contains a malformed parent object id");
    parents.push(line.slice(7));
  }
  return { tree: treeLines[0].slice(5), parents };
}

function commitTreeId(repo, commit) {
  return parseCommitObject(repo, commit).tree;
}

function immutableCommitAncestor(repo, ancestor, descendant) {
  const seen = new Set();
  const stack = [descendant];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === ancestor) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    const parsed = parseCommitObject(repo, current);
    stack.push(...parsed.parents);
  }
  return false;
}

function parseTreeEntries(bytes) {
  const records = [];
  let position = 0;
  while (position < bytes.length) {
    const space = bytes.indexOf(0x20, position);
    if (space < 0) fail("malformed-tree-object", "tree object entry lacks a mode/name separator");
    const mode = bytes.subarray(position, space).toString("ascii");
    if (!/^[0-7]+$/.test(mode)) fail("malformed-tree-object", `tree object entry has malformed mode ${mode}`);
    const nul = bytes.indexOf(0, space + 1);
    if (nul < 0) fail("malformed-tree-object", "tree object entry lacks a NUL name terminator");
    if (nul + 21 > bytes.length) fail("malformed-tree-object", "tree object entry has a truncated object id");
    let name;
    try {
      name = decoder.decode(bytes.subarray(space + 1, nul));
    } catch {
      fail("invalid-path", "tree entry path is not valid UTF-8");
    }
    if (name.length === 0 || name.includes("/")) fail("invalid-path", `tree entry name is empty or contains a slash: ${name}`);
    const object = bytes.subarray(nul + 1, nul + 21).toString("hex");
    records.push({ rawMode: mode, name, object });
    position = nul + 21;
  }
  return records;
}

function treeMayContainClosure(treePath, closure) {
  if (closure === null) return true;
  return closure.some((prefix) => prefix === treePath || prefix.startsWith(`${treePath}/`) || treePath.startsWith(`${prefix}/`));
}

function scanTreeObject(repo, tree, prefix, closure, out, depth, directories) {
  if (depth > 256) fail("malformed-tree-object", "tree recursion exceeds the fixed depth limit");
  if (prefix) directories.add(prefix);
  const bytes = readObjectBytes(repo, tree, "tree");
  const names = new Set();
  for (const raw of parseTreeEntries(bytes)) {
    if (names.has(raw.name)) fail("duplicate-canonical-path", `duplicate tree entry name in one namespace: ${raw.name}`);
    names.add(raw.name);
    const path = prefix ? `${prefix}/${raw.name}` : raw.name;
    if (raw.rawMode === "40000") {
      if (treeMayContainClosure(path, closure)) {
        validateCanonicalPath(path, "closure tree path");
        scanTreeObject(repo, raw.object, path, closure, out, depth + 1, directories);
      }
      continue;
    }
    let type = "unknown";
    let mode = raw.rawMode;
    if (raw.rawMode === "100644" || raw.rawMode === "100755" || raw.rawMode === "120000") type = "blob";
    else if (raw.rawMode === "160000") type = "commit";
    else if (raw.rawMode === "040000") mode = "40000";
    out.push({ mode, type, object: raw.object, path });
  }
}

function scanFlatTree(repo, tree, closure = null) {
  validateExactObjectId(tree, "tree object id");
  const out = [];
  const directories = new Set();
  scanTreeObject(repo, tree, "", closure, out, 0, directories);
  return { records: out, directories };
}

function assertClosureComplete(closure, flat, directories) {
  if (closure === null) return;
  for (const prefix of closure) {
    const matchedEntry = flat.some((record) => record.path === prefix || record.path.startsWith(`${prefix}/`));
    if (!matchedEntry && !directories.has(prefix)) {
      fail("missing-closure-entry", `explicit closure file or directory prefix is absent from the immutable commit tree: ${prefix}`, { path: prefix });
    }
  }
}

function entryClone(entry) {
  return {
    path: entry.path,
    mode: entry.mode,
    bytes: entry.bytes,
    sha256: entry.sha256,
    object: entry.object,
  };
}

export function canonicalEntriesText(entries) {
  const normalized = {
    format: ENTRIES_FORMAT,
    entries: entries.map(entryClone).sort((a, b) => comparePathBytes(a.path, b.path)),
  };
  return `${JSON.stringify(normalized, null, 1)}\n`;
}

export function canonicalManifestText(manifest) {
  const normalized = {
    format: MANIFEST_FORMAT,
    commit: manifest.commit,
    tree: manifest.tree,
    entries: manifest.entries.map(entryClone).sort((a, b) => comparePathBytes(a.path, b.path)),
  };
  return `${JSON.stringify(normalized, null, 1)}\n`;
}

/**
 * Derive the canonical closure manifest from immutable objects at an exact
 * commit. The optional closure is a set of exact file paths or directory
 * prefixes; omitted closure means the whole commit tree. Nonregular entries
 * outside the closure are ignored because they are not materialized authority.
 */
export function deriveManifest(repo, commit, options = {}) {
  validateExactObjectId(commit, "commit");
  assertNoReplacementRefs(repo);
  const closure = normalizeClosure(options.closurePaths);
  const tree = commitTreeId(repo, commit);
  const scanned = scanFlatTree(repo, tree, closure);
  const flat = scanned.records;
  assertClosureComplete(closure, flat, scanned.directories);
  const selected = [];

  for (const record of flat) {
    if (record.type === "tree") {
      if (record.mode !== "040000") fail("nonregular-closure-entry", `tree entry ${record.path} has unsupported mode ${record.mode}`);
      continue;
    }
    if (!inClosure(record.path, closure)) continue;
    validateCanonicalPath(record.path, "closure path");
    if (record.mode === "120000") fail("symlink-in-closure", `closure entry is a symlink: ${record.path}`);
    if (record.mode === "160000" || record.type === "commit") fail("gitlink-in-closure", `closure entry is a submodule/gitlink: ${record.path}`);
    if (record.type !== "blob" || (record.mode !== "100644" && record.mode !== "100755")) {
      fail("nonregular-closure-entry", `closure entry ${record.path} has type ${record.type} and mode ${record.mode}; only regular blobs 100644/100755 are valid`);
    }
    selected.push(record);
  }

  const paths = selected.map((entry) => entry.path);
  const seen = new Set();
  for (const path of paths) {
    if (seen.has(path)) fail("duplicate-canonical-path", `duplicate canonical closure path: ${path}`);
    seen.add(path);
  }
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      if (seen.has(prefix)) fail("duplicate-canonical-path", `path/file namespace collision at ${prefix} for ${path}`);
    }
  }
  paths.sort(comparePathBytes);

  const entries = [];
  for (const record of selected.slice().sort((a, b) => comparePathBytes(a.path, b.path))) {
    const bytes = readObjectBytes(repo, record.object, "blob");
    entries.push({
      path: record.path,
      mode: record.mode,
      bytes: bytes.length,
      sha256: sha256Bytes(bytes),
      object: record.object,
    });
  }

  return {
    format: MANIFEST_FORMAT,
    commit,
    tree,
    entries,
    claimBoundary: CLAIM_BOUNDARY,
  };
}

function fileModeFromGitMode(mode) {
  if (mode === "100755") return 0o755;
  if (mode === "100644") return 0o644;
  fail("wrong-mode", `unsupported regular file mode ${mode}`);
}

function ensureDirectory(path) {
  try {
    mkdirSync(path, { mode: 0o700 });
    return;
  } catch (error) {
    if (!error || error.code !== "EEXIST") throw error;
  }
  const st = lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink()) fail("path-type-conflict", `directory path is not a real directory: ${path}`);
}

function writeExclusiveNoFollow(path, bytes, mode) {
  let fd;
  try {
    fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow, 0o600);
  } catch (error) {
    fail("materialization-write-failed", `could not exclusively create regular file without following symlinks: ${path}`, { cause: error.message });
  }
  try {
    writeFileSync(fd, bytes);
    fchmodSync(fd, mode);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function expectedDirectories(entries) {
  const dirs = new Set();
  for (const entry of entries) {
    const parts = entry.path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return dirs;
}

function scanMaterialized(root) {
  const files = [];
  const dirs = [];
  const walk = (abs, rel) => {
    let names;
    try {
      names = readdirSync(abs);
    } catch (error) {
      fail("materialization-scan-failed", `could not scan materialized directory ${abs}: ${error.message}`);
    }
    names.sort(comparePathBytes);
    for (const name of names) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      validateCanonicalPath(childRel, "materialized path");
      const st = lstatSync(childAbs);
      if (st.isSymbolicLink()) fail("symlink-in-materialization", `materialized path is a symlink: ${childRel}`);
      if (st.isDirectory()) {
        dirs.push(childRel);
        walk(childAbs, childRel);
      } else if (st.isFile()) {
        if (st.nlink !== 1) fail("hardlink-in-materialization", `materialized regular file has multiple directory links: ${childRel}`);
        files.push({ path: childRel, stat: st, abs: childAbs });
      } else {
        fail("nonregular-materialized-entry", `materialized path is not a regular file or directory: ${childRel}`);
      }
    }
  };
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail("invalid-materialization-root", "materialization root is not a real directory");
  if ((rootStat.mode & 0o777) !== 0o700) fail("invalid-materialization-root", "materialization root is not private mode 0700");
  walk(root, "");
  return { files, dirs };
}

function readRegularNoFollow(path) {
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | noFollow);
  } catch (error) {
    fail("materialization-read-failed", `could not open materialized regular file without following symlinks: ${path}`, { cause: error.message });
  }
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Verify exact path, type, byte, size, and mode closure of a materialized root. */
export function verifyMaterialization(root, manifest) {
  const expected = new Map(manifest.entries.map((entry) => [entry.path, entry]));
  const actual = scanMaterialized(root);
  const actualPaths = new Set(actual.files.map((entry) => entry.path));
  for (const path of expected.keys()) {
    if (!actualPaths.has(path)) fail("missing-materialized-entry", `materialized root is missing required path: ${path}`);
  }
  for (const path of actualPaths) {
    if (!expected.has(path)) fail("unexpected-materialized-entry", `materialized root contains an extra path: ${path}`);
  }
  const expectedDirs = expectedDirectories(manifest.entries);
  for (const dir of actual.dirs) {
    if (!expectedDirs.has(dir)) fail("unexpected-materialized-entry", `materialized root contains an extra directory: ${dir}`);
  }
  for (const dir of expectedDirs) {
    if (!actual.dirs.includes(dir)) fail("missing-materialized-entry", `materialized root is missing required parent directory: ${dir}`);
  }
  for (const file of actual.files) {
    const want = expected.get(file.path);
    const bytes = readRegularNoFollow(file.abs);
    const actualMode = file.stat.mode & 0o7777;
    const wantMode = fileModeFromGitMode(want.mode);
    if (actualMode !== wantMode) {
      fail("wrong-mode", `materialized mode mismatch for ${file.path}: actual ${actualMode.toString(8)}, expected ${wantMode.toString(8)}`);
    }
    if (bytes.length !== want.bytes || sha256Bytes(bytes) !== want.sha256) {
      fail("byte-mismatch", `materialized bytes differ from immutable object authority at ${file.path}`);
    }
  }
  return { ok: true, files: actual.files.length, claimBoundary: CLAIM_BOUNDARY };
}

/**
 * Materialize selected immutable blobs into an exclusively created empty
 * private root. No git checkout/index/hooks/filters/attributes/archive are used.
 */
export function materializeCommit(repo, commit, root, options = {}) {
  const manifest = deriveManifest(repo, commit, options);
  if (existsSync(root)) fail("root-not-exclusive", `materialization root already exists: ${root}`);
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (error) {
    fail("root-not-exclusive", `materialization root could not be exclusively created: ${root}`, { cause: error.message });
  }
  if (readdirSync(root).length !== 0) fail("root-not-empty", `new materialization root is not empty: ${root}`);

  const byPath = new Map(manifest.entries.map((entry) => [entry.path, entry]));
  for (const entry of manifest.entries) {
    const parts = entry.path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part);
      ensureDirectory(dir);
    }
    const target = join(dir, parts.at(-1));
    const bytes = readObjectBytes(repo, byPath.get(entry.path).object, "blob");
    writeExclusiveNoFollow(target, bytes, fileModeFromGitMode(entry.mode));
  }
  const verification = verifyMaterialization(root, manifest);
  return { root, manifest, verification };
}

function strictUtf8(bytes, label) {
  try {
    return decoder.decode(bytes);
  } catch {
    fail("invalid-utf8", `${label} is not valid UTF-8`);
  }
}

/**
 * Validate convenience-manifest bytes against object-derived authority. The
 * authority is always the manifest argument, normally deriveManifest(...). The
 * convenience file is never a trust root and must not include its own path.
 */
export function validateConvenienceManifestBytes(bytes, authorityManifest, manifestPath = "FROZEN.sha256") {
  validateCanonicalPath(manifestPath, "convenience manifest path");
  const text = strictUtf8(bytes, "convenience manifest");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("malformed-convenience-manifest", "convenience manifest is not parseable JSON");
  }
  if (parsed?.format !== ENTRIES_FORMAT || !Array.isArray(parsed.entries)) {
    fail("malformed-convenience-manifest", "convenience manifest does not use the canonical entries format");
  }
  for (const entry of parsed.entries) {
    if (entry?.path === manifestPath) {
      fail("circular-self-inclusion", `convenience manifest ${manifestPath} includes itself and is circular`);
    }
  }
  const expectedText = canonicalEntriesText(authorityManifest.entries.filter((entry) => entry.path !== manifestPath));
  if (text !== expectedText) {
    fail("convenience-manifest-byte-mismatch", "convenience manifest bytes do not byte-match the object-derived manifest after explicit self-exclusion");
  }
  return { ok: true, manifestPath, claimBoundary: CLAIM_BOUNDARY };
}

/** Validate a FROZEN.sha256-style convenience manifest stored as an immutable blob. */
export function validateConvenienceManifest(repo, commit, options = {}) {
  const manifestPath = options.manifestPath ?? "FROZEN.sha256";
  validateCanonicalPath(manifestPath, "convenience manifest path");
  const manifest = deriveManifest(repo, commit, options);
  const entry = manifest.entries.find((item) => item.path === manifestPath);
  if (!entry) fail("convenience-manifest-missing", `immutable closure does not contain convenience manifest ${manifestPath}`);
  const bytes = readObjectBytes(repo, entry.object, "blob");
  const validation = validateConvenienceManifestBytes(bytes, manifest, manifestPath);
  return { ok: true, validation, manifest };
}

function assertCommit(repo, objectId, label) {
  validateExactObjectId(objectId, label);
  assertNoReplacementRefs(repo);
  const type = objectType(repo, objectId);
  if (type !== "commit") fail("wrong-object-type", `${label} has object type ${type}, expected commit`);
}

/**
 * Compare publication machinery: exact commit-object identities, replacement-
 * ref-free local ancestry, and byte/mode equality for explicitly supplied
 * paths. This is not external chronology, publication authenticity, or
 * execution truth.
 */
export function comparePublication(repo, freezeCommit, publicationCommit, paths) {
  assertCommit(repo, freezeCommit, "freeze commit");
  assertCommit(repo, publicationCommit, "publication commit");
  if (freezeCommit === publicationCommit) {
    fail("publication-commit-equality", "Stage 0 publication comparison requires a distinct first publication commit descending from the outcome-free freeze commit; equality is rejected rather than treated as publication ancestry");
  }
  if (!Array.isArray(paths) || paths.length === 0) fail("invalid-publication-paths", "publication comparison requires at least one explicit path");
  const comparePaths = [...new Set(paths.map((path) => validateCanonicalPath(path, "publication comparison path")))].sort(comparePathBytes);

  if (!immutableCommitAncestor(repo, freezeCommit, publicationCommit)) {
    fail("publication-ancestry-mismatch", "publication commit is not a descendant of the freeze commit in the immutable local commit-object graph");
  }

  const freeze = deriveManifest(repo, freezeCommit, { closurePaths: comparePaths });
  const publication = deriveManifest(repo, publicationCommit, { closurePaths: comparePaths });
  const freezeMap = new Map(freeze.entries.map((entry) => [entry.path, entry]));
  const publicationMap = new Map(publication.entries.map((entry) => [entry.path, entry]));
  const compared = [];
  for (const path of comparePaths) {
    const before = freezeMap.get(path);
    const after = publicationMap.get(path);
    if (!before || !after) fail("publication-path-missing", `publication comparison path is absent from one or both commits: ${path}`);
    if (before.sha256 !== after.sha256 || before.bytes !== after.bytes || before.mode !== after.mode) {
      fail("publication-byte-mismatch", `publication bytes/mode differ from freeze authority at ${path}`);
    }
    compared.push({ path, sha256: before.sha256, bytes: before.bytes, mode: before.mode });
  }
  return {
    ok: true,
    ancestry: "freeze-commit-is-local-ancestor-of-publication-commit",
    byteEquality: true,
    compared,
    claimBoundary: "local-ancestry-and-byte-consistency-only-no-external-chronology-authenticity-or-execution-truth",
  };
}

function usage() {
  return [
    "usage:",
    "  object-authority.mjs derive --repo REPO --commit COMMIT [--closure PATH]...",
    "  object-authority.mjs materialize --repo REPO --commit COMMIT --root ROOT [--closure PATH]...",
    "  object-authority.mjs verify-convenience --repo REPO --commit COMMIT [--manifest-path PATH] [--closure PATH]...",
    "  object-authority.mjs compare-publication --repo REPO --freeze COMMIT --publication COMMIT --path PATH...",
  ].join("\n");
}

function parseCli(argv) {
  const [command, ...rest] = argv;
  const opts = { closure: [], path: [] };
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (!key.startsWith("--") || i + 1 >= rest.length) fail("invalid-cli", usage());
    const value = rest[++i];
    if (key === "--closure" || key === "--path") opts[key.slice(2)].push(value);
    else opts[key.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = value;
  }
  return { command, opts };
}

function cliResult(value) {
  process.stdout.write(`${JSON.stringify(value, null, 1)}\n`);
}

function main(argv) {
  const { command, opts } = parseCli(argv);
  const closurePaths = opts.closure.length ? opts.closure : undefined;
  if (command === "derive") {
    cliResult(deriveManifest(opts.repo, opts.commit, { closurePaths }));
  } else if (command === "materialize") {
    cliResult(materializeCommit(opts.repo, opts.commit, opts.root, { closurePaths }));
  } else if (command === "verify-convenience") {
    cliResult(validateConvenienceManifest(opts.repo, opts.commit, { closurePaths, manifestPath: opts.manifestPath }));
  } else if (command === "compare-publication") {
    cliResult(comparePublication(opts.repo, opts.freeze, opts.publication, opts.path));
  } else {
    fail("invalid-cli", usage());
  }
}

const invokedAs = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === invokedAs) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const code = error instanceof ObjectAuthorityError ? error.code : "unexpected-error";
    process.stderr.write(`${code}: ${error.message}\n`);
    process.exit(1);
  }
}
