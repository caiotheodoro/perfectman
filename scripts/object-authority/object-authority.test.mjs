import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalEntriesText,
  comparePublication,
  deriveManifest,
  materializeCommit,
  validateConvenienceManifest,
  validateConvenienceManifestBytes,
  verifyMaterialization,
} from "./object-authority.mjs";

const TEST_FILE = fileURLToPath(import.meta.url);
const AUTHORITY_MODULE = join(dirname(TEST_FILE), "object-authority.mjs");
const ZERO = "0".repeat(40);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function git(repo, args, input = undefined) {
  const result = spawnSync("git", ["-C", repo, ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function initRepo() {
  const repo = mkdtempSync(join(tmpdir(), "pm-object-authority-repo-"));
  const init = spawnSync("git", ["init", "-q", repo], { encoding: "utf8" });
  if (init.status !== 0) throw new Error(init.stderr);
  git(repo, ["config", "user.name", "Fixture"]);
  git(repo, ["config", "user.email", "fixture@example.invalid"]);
  return repo;
}

function put(repo, rel, content, mode = undefined) {
  const target = join(repo, ...rel.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  if (mode !== undefined) chmodSync(target, mode);
}

function commitAll(repo, message) {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

function freshRoot() {
  return join(mkdtempSync(join(tmpdir(), "pm-object-authority-root-")), "materialized");
}

function hashObject(repo, content) {
  return git(repo, ["hash-object", "-w", "--stdin"], Buffer.from(content));
}

function writeRawObject(repo, type, bytes) {
  return git(repo, ["hash-object", "--literally", "-t", type, "-w", "--stdin"], bytes);
}

function rawTree(entries) {
  return Buffer.concat(entries.map((entry) => Buffer.concat([
    Buffer.from(`${entry.mode} ${entry.name}\0`, "utf8"),
    Buffer.from(entry.object, "hex"),
  ])));
}

function rawCommit(repo, tree, message = "raw fixture") {
  const text = `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1735689600 +0000\ncommitter Fixture <fixture@example.invalid> 1735689600 +0000\n\n${message}\n`;
  return writeRawObject(repo, "commit", Buffer.from(text, "utf8"));
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error && error.code === code, `expected ${code}`);
}

function createValidFixture() {
  const repo = initRepo();
  put(repo, "controlled.txt", "alpha\n");
  put(repo, "sub/run.sh", "#!/bin/sh\nexit 0\n", 0o755);
  const base = commitAll(repo, "base without convenience manifest");
  const baseManifest = deriveManifest(repo, base);
  put(repo, "FROZEN.sha256", canonicalEntriesText(baseManifest.entries));
  const commit = commitAll(repo, "add self-excluded convenience manifest");
  return { repo, commit };
}

test("valid exact commit derives, materializes, verifies, and validates a self-excluded convenience manifest", () => {
  const { repo, commit } = createValidFixture();
  const manifest = deriveManifest(repo, commit);
  assert.equal(manifest.commit, commit);
  assert.deepEqual(manifest.entries.map((entry) => entry.path), ["FROZEN.sha256", "controlled.txt", "sub/run.sh"]);
  assert.equal(manifest.claimBoundary, "machine-checkable-byte-consistency-only-no-measurement-evidence");

  const root = freshRoot();
  const materialized = materializeCommit(repo, commit, root);
  assert.equal(materialized.verification.ok, true);
  assert.equal(readFileSync(join(root, "controlled.txt"), "utf8"), "alpha\n");
  assert.equal((readFileSync(join(root, "sub/run.sh")).length), Buffer.byteLength("#!/bin/sh\nexit 0\n"));
  assert.equal(validateConvenienceManifest(repo, commit).ok, true);

  const cli = spawnSync(process.execPath, [AUTHORITY_MODULE, "derive", "--repo", repo, "--commit", commit], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).format, "perfectman-object-authority-manifest-v1");
});

test("explicit closure completeness fails closed while an existing zero-byte file remains valid authority", () => {
  const repo = initRepo();
  put(repo, "controlled.txt", "alpha\n");
  put(repo, "dir/nested.txt", "nested\n");
  put(repo, "empty.bin", Buffer.alloc(0));
  const commit = commitAll(repo, "closure completeness fixture");

  expectCode(() => deriveManifest(repo, commit, { closurePaths: ["missing.txt"] }), "missing-closure-entry");
  expectCode(() => deriveManifest(repo, commit, { closurePaths: ["missing-dir"] }), "missing-closure-entry");
  expectCode(() => deriveManifest(repo, commit, { closurePaths: ["controlled.txt", "missing-dir/nested.txt"] }), "missing-closure-entry");
  expectCode(() => deriveManifest(repo, commit, { closurePaths: ["controled.txt"] }), "missing-closure-entry");
  expectCode(() => materializeCommit(repo, commit, freshRoot(), { closurePaths: ["controled.txt"] }), "missing-closure-entry");

  const empty = deriveManifest(repo, commit, { closurePaths: ["empty.bin"] });
  assert.equal(empty.entries.length, 1);
  assert.equal(empty.entries[0].path, "empty.bin");
  assert.equal(empty.entries[0].bytes, 0);
  const directory = deriveManifest(repo, commit, { closurePaths: ["dir"] });
  assert.deepEqual(directory.entries.map((entry) => entry.path), ["dir/nested.txt"]);
});

test("legitimate NFC, binary, empty, and executable immutable bytes materialize without false-positive rejection", () => {
  const repo = initRepo();
  const binary = Buffer.from([0, 1, 127, 128, 255, 10]);
  put(repo, "café.txt", "canonical NFC filename\n");
  put(repo, "binary.bin", binary);
  put(repo, "empty.txt", "");
  put(repo, "run.sh", "#!/bin/sh\nexit 0\n", 0o755);
  const commit = commitAll(repo, "legitimate byte fixture");
  const root = freshRoot();
  const materialized = materializeCommit(repo, commit, root);
  assert.equal(materialized.verification.ok, true);
  assert.deepEqual(readFileSync(join(root, "binary.bin")), binary);
  assert.equal(readFileSync(join(root, "empty.txt")).length, 0);
});

test("wrong object types and branch, HEAD, short, uppercase, and zero object-id substitution fail closed", () => {
  const { repo, commit } = createValidFixture();
  for (const bad of [commit.slice(0, 39), "HEAD", "main", ZERO, commit.toUpperCase(), `${commit}extra`]) {
    expectCode(() => deriveManifest(repo, bad), "invalid-exact-object-id");
  }
  const blob = hashObject(repo, "blob fixture\n");
  const manifest = deriveManifest(repo, commit);
  expectCode(() => deriveManifest(repo, blob), "wrong-object-type");
  expectCode(() => deriveManifest(repo, manifest.tree), "wrong-object-type");
  git(repo, ["tag", "-a", "-m", "annotated fixture", "fixture-tag", commit]);
  const tag = git(repo, ["rev-parse", "fixture-tag"]);
  expectCode(() => deriveManifest(repo, tag), "wrong-object-type");
});

test("any replacement ref presence rejects object authority rather than resolving through it", () => {
  const { repo, commit } = createValidFixture();
  put(repo, "controlled.txt", "replacement candidate\n");
  const replacement = commitAll(repo, "replacement candidate");
  git(repo, ["replace", commit, replacement]);
  expectCode(() => deriveManifest(repo, commit), "replacement-refs-present");
});

test("symlink, gitlink, malformed nonregular mode, traversal, and duplicate canonical closure entries fail", () => {
  const symlinkRepo = initRepo();
  put(symlinkRepo, "target.txt", "target\n");
  symlinkSync("target.txt", join(symlinkRepo, "link.txt"));
  const symlinkCommit = commitAll(symlinkRepo, "symlink fixture");
  expectCode(() => deriveManifest(symlinkRepo, symlinkCommit), "symlink-in-closure");
  const closureOnly = deriveManifest(symlinkRepo, symlinkCommit, { closurePaths: ["target.txt"] });
  assert.deepEqual(closureOnly.entries.map((entry) => entry.path), ["target.txt"]);

  const gitlinkRepo = initRepo();
  put(gitlinkRepo, "base.txt", "base\n");
  const baseCommit = commitAll(gitlinkRepo, "base for gitlink object");
  const fileBlob = hashObject(gitlinkRepo, "file\n");
  const gitlinkTree = git(gitlinkRepo, ["mktree"], `100644 blob ${fileBlob}\tfile.txt\n160000 commit ${baseCommit}\tsubmodule\n`);
  const gitlinkCommit = git(gitlinkRepo, ["commit-tree", gitlinkTree, "-m", "gitlink fixture"]);
  expectCode(() => deriveManifest(gitlinkRepo, gitlinkCommit), "gitlink-in-closure");

  const rawRepo = initRepo();
  const blob = hashObject(rawRepo, "raw\n");
  const weirdTree = writeRawObject(rawRepo, "tree", rawTree([{ mode: "100600", name: "weird.txt", object: blob }]));
  const weirdCommit = rawCommit(rawRepo, weirdTree);
  expectCode(() => deriveManifest(rawRepo, weirdCommit), "nonregular-closure-entry");

  const traversalTree = writeRawObject(rawRepo, "tree", rawTree([{ mode: "100644", name: "..", object: blob }]));
  const traversalCommit = rawCommit(rawRepo, traversalTree);
  expectCode(() => deriveManifest(rawRepo, traversalCommit), "path-traversal");

  const duplicateTree = writeRawObject(rawRepo, "tree", rawTree([
    { mode: "100644", name: "dup.txt", object: blob },
    { mode: "100644", name: "dup.txt", object: blob },
  ]));
  const duplicateCommit = rawCommit(rawRepo, duplicateTree);
  expectCode(() => deriveManifest(rawRepo, duplicateCommit), "duplicate-canonical-path");
});

test("materialized closure rejects missing files, extras, wrong modes, and transformed bytes", () => {
  const repo = initRepo();
  put(repo, "a.txt", "a\n");
  put(repo, "dir/b.txt", "b\n");
  const commit = commitAll(repo, "materialization fixture");
  const manifest = deriveManifest(repo, commit);

  const occupiedRoot = freshRoot();
  mkdirSync(occupiedRoot, { mode: 0o700 });
  expectCode(() => materializeCommit(repo, commit, occupiedRoot), "root-not-exclusive");

  const missingRoot = freshRoot();
  mkdirSync(missingRoot, { mode: 0o700 });
  writeFileSync(join(missingRoot, "a.txt"), "a\n");
  expectCode(() => verifyMaterialization(missingRoot, manifest), "missing-materialized-entry");

  const extraRoot = freshRoot();
  materializeCommit(repo, commit, extraRoot);
  writeFileSync(join(extraRoot, "extra.txt"), "extra\n");
  expectCode(() => verifyMaterialization(extraRoot, manifest), "unexpected-materialized-entry");

  const modeRoot = freshRoot();
  materializeCommit(repo, commit, modeRoot);
  chmodSync(join(modeRoot, "a.txt"), 0o755);
  expectCode(() => verifyMaterialization(modeRoot, manifest), "wrong-mode");

  const byteRoot = freshRoot();
  materializeCommit(repo, commit, byteRoot);
  writeFileSync(join(byteRoot, "a.txt"), "export-transformed\n");
  expectCode(() => verifyMaterialization(byteRoot, manifest), "byte-mismatch");
});

test("export-ignore and export-subst attributes never transform direct object bytes", () => {
  const repo = initRepo();
  put(repo, ".gitattributes", "secret.txt export-ignore\nsubst.txt export-subst\n");
  put(repo, "secret.txt", "present despite export-ignore\n");
  put(repo, "subst.txt", "$Format:%H$\n");
  const commit = commitAll(repo, "attribute transformation fixture");
  const root = freshRoot();
  materializeCommit(repo, commit, root);
  assert.equal(readFileSync(join(root, "secret.txt"), "utf8"), "present despite export-ignore\n");
  assert.equal(readFileSync(join(root, "subst.txt"), "utf8"), "$Format:%H$\n");
});

test("terminal correction-2 mutation class: regenerated mutable manifest/proof/envelope cannot substitute mutable bytes for immutable commit authority", () => {
  const repo = initRepo();
  put(repo, "controlled.txt", "frozen bytes\n");
  const frozen = commitAll(repo, "frozen commit fixture");
  const authority = deriveManifest(repo, frozen);

  const mutated = Buffer.from("mutated after freeze\n");
  writeFileSync(join(repo, "controlled.txt"), mutated);
  const mutatedObject = hashObject(repo, mutated);
  const mutableEntries = authority.entries.map((entry) => entry.path === "controlled.txt"
    ? { ...entry, bytes: mutated.length, sha256: sha256(mutated), object: mutatedObject }
    : entry);
  const mutableManifestText = canonicalEntriesText(mutableEntries);
  put(repo, "FROZEN.sha256", mutableManifestText);
  const mutableProof = JSON.stringify({ commit: frozen, manifestSha256: sha256(Buffer.from(mutableManifestText)) });
  const mutableEnvelope = JSON.stringify({ commit: frozen, proofSha256: sha256(Buffer.from(mutableProof)) });
  assert.equal(JSON.parse(mutableEnvelope).proofSha256, sha256(Buffer.from(mutableProof)));
  assert.equal(JSON.parse(mutableProof).manifestSha256, sha256(Buffer.from(mutableManifestText)));

  expectCode(() => validateConvenienceManifestBytes(Buffer.from(mutableManifestText), authority, "FROZEN.sha256"), "convenience-manifest-byte-mismatch");
  const root = freshRoot();
  const materialized = materializeCommit(repo, frozen, root);
  assert.equal(materialized.verification.ok, true);
  assert.equal(readFileSync(join(root, "controlled.txt"), "utf8"), "frozen bytes\n");
});

test("circular self-inclusion is rejected before convenience-manifest byte comparison", () => {
  const { repo, commit } = createValidFixture();
  const manifest = deriveManifest(repo, commit);
  const parsed = JSON.parse(canonicalEntriesText(manifest.entries.filter((entry) => entry.path !== "FROZEN.sha256")));
  parsed.entries.push({ path: "FROZEN.sha256", mode: "100644", bytes: 1, sha256: "0".repeat(64), object: "1".repeat(40) });
  const circular = Buffer.from(`${JSON.stringify(parsed, null, 1)}\n`);
  expectCode(() => validateConvenienceManifestBytes(circular, manifest, "FROZEN.sha256"), "circular-self-inclusion");
});

test("publication comparator validates local ancestry and byte equality without external chronology claims", () => {
  const repo = initRepo();
  put(repo, "frozen/input.txt", "same bytes\n");
  put(repo, "frozen/closure-spec.json", "{\"paths\":[\"frozen/input.txt\"]}\n");
  const freeze = commitAll(repo, "freeze fixture");
  expectCode(() => comparePublication(repo, freeze, freeze, ["frozen/input.txt"]), "publication-commit-equality");
  put(repo, "publication/report.json", "{\"copied\":true}\n");
  const publication = commitAll(repo, "publication fixture");
  const compared = comparePublication(repo, freeze, publication, ["frozen/input.txt", "frozen/closure-spec.json"]);
  assert.equal(compared.ok, true);
  assert.equal(compared.claimBoundary, "local-ancestry-and-byte-consistency-only-no-external-chronology-authenticity-or-execution-truth");

  put(repo, "frozen/input.txt", "different bytes\n");
  const mutatedPublication = commitAll(repo, "byte mismatch fixture");
  expectCode(() => comparePublication(repo, freeze, mutatedPublication, ["frozen/input.txt"]), "publication-byte-mismatch");

  const currentTree = git(repo, ["write-tree"]);
  const orphan = git(repo, ["commit-tree", currentTree, "-m", "unrelated publication fixture"]);
  expectCode(() => comparePublication(repo, freeze, orphan, ["frozen/input.txt"]), "publication-ancestry-mismatch");
});
