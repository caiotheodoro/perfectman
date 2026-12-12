import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  POWER_JSON_SIGNIFICANT_DIGITS,
  canonicalizePowerPlanningNumber,
  canonicalizePowerPlanningValue,
  powerDocument,
  serializePowerDocument,
} from "./power-replication.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function doubleBits(value) {
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setFloat64(0, value);
  return new DataView(buffer).getBigUint64(0);
}
function doubleFromBits(bits) {
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setBigUint64(0, bits);
  return new DataView(buffer).getFloat64(0);
}

test("canonical power serialization uses governed decimal precision without mutating inputs", () => {
  assert.equal(POWER_JSON_SIGNIFICANT_DIGITS, 10);
  const input = {
    exactCount: 59,
    rate: 0.9999924326742095,
    nested: [{ z: 3.034362625564202, negativeZero: -0 }],
  };
  const before = JSON.stringify(input);
  const out = canonicalizePowerPlanningValue(input);
  assert.equal(out.exactCount, 59);
  assert.equal(out.rate, 0.9999924327);
  assert.equal(out.nested[0].z, 3.034362626);
  assert.equal(out.nested[0].negativeZero, 0);
  assert.equal(Object.is(out.nested[0].negativeZero, -0), false);
  assert.equal(JSON.stringify(input), before);
});

test("canonical power serialization rejects nonfinite and unsafe numeric output", () => {
  for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => canonicalizePowerPlanningValue({ value }), /non-finite/);
  assert.throws(() => canonicalizePowerPlanningValue({ value: Number.MAX_SAFE_INTEGER + 1 }), /non-safe integer/);
  assert.throws(() => canonicalizePowerPlanningValue({ value: undefined }), /refuses undefined/);
});

test("synthetic next-bit cases at a decimal rounding boundary are deterministic", () => {
  const boundary = 1.2345678905;
  const below = doubleFromBits(doubleBits(boundary) - 1n);
  const above = doubleFromBits(doubleBits(boundary) + 1n);
  assert.equal(canonicalizePowerPlanningNumber(below), 1.23456789);
  assert.equal(canonicalizePowerPlanningNumber(boundary), 1.23456789);
  assert.equal(canonicalizePowerPlanningNumber(above), 1.234567891);
  assert.equal(serializePowerDocument({ boundary, below, above }), serializePowerDocument({ boundary, below, above }));
});

test("power document serialization declares scope and is stable in memory", () => {
  const document = powerDocument();
  assert.equal(document.outcomeDataRead, false);
  assert.equal(document.canonicalSerialization.significantDigits, POWER_JSON_SIGNIFICANT_DIGITS);
  assert.match(document.canonicalSerialization.scope, /never-outcome-rows-or-analyses/);
  assert.equal(document.canonicalSerialization.comparison, "strict-byte-equality-no-numeric-tolerance");
  const first = serializePowerDocument(document);
  const second = serializePowerDocument(powerDocument());
  assert.equal(first, second);
  assert.match(first, /"powerN59": 0\.9999924327/);
  assert.match(first, /"power": 0\.8586701658/);
});

test("separate power generator processes emit byte-identical output", () => {
  const dir = mkdtempSync(join(tmpdir(), "pm-power-processes-"));
  const one = join(dir, "one.json");
  const two = join(dir, "two.json");
  const script = join(HERE, "power-replication.mjs");
  for (const out of [one, two]) execFileSync(process.execPath, [script, "--out", out], { stdio: "pipe" });
  assert.equal(readFileSync(one, "utf8"), readFileSync(two, "utf8"));
});

function copyPrefreezeInputTree() {
  const sandbox = mkdtempSync(join(tmpdir(), "pm-power-inputs-"));
  const repoRoot = join(sandbox, "repo");
  const decisionGate = join(repoRoot, "experiments/decision-gate");
  mkdirSync(join(decisionGate, "replication"), { recursive: true });
  mkdirSync(join(decisionGate, "sampled/results"), { recursive: true });
  mkdirSync(join(decisionGate, "hold"), { recursive: true });
  mkdirSync(join(repoRoot, "packages/shared"), { recursive: true });
  mkdirSync(join(repoRoot, "experiments/measurement-runtime"), { recursive: true });
  mkdirSync(join(repoRoot, "provenance"), { recursive: true });
  mkdirSync(join(repoRoot, "scripts/repro"), { recursive: true });
  cpSync(HERE, join(decisionGate, "replication"), { recursive: true });
  cpSync(join(HERE, "../../../provenance/persona-scenario-manifest.json"), join(repoRoot, "provenance/persona-scenario-manifest.json"));
  cpSync(join(HERE, "../../../scripts/repro/models.json"), join(repoRoot, "scripts/repro/models.json"));
  cpSync(join(HERE, "../arms.mjs"), join(decisionGate, "arms.mjs"));
  cpSync(join(HERE, "../hold/arms-hold.mjs"), join(decisionGate, "hold/arms-hold.mjs"));
  cpSync(join(HERE, "../sampled/arms-sampled.mjs"), join(decisionGate, "sampled/arms-sampled.mjs"));
  cpSync(join(HERE, "../../../packages/shared/dist"), join(repoRoot, "packages/shared/dist"), { recursive: true });
  cpSync(join(HERE, "../../measurement-runtime/envelope.mjs"), join(repoRoot, "experiments/measurement-runtime/envelope.mjs"));
  cpSync(join(HERE, "../../measurement-runtime/strict-json.mjs"), join(repoRoot, "experiments/measurement-runtime/strict-json.mjs"));
  symlinkSync(join(HERE, "../../../node_modules"), join(repoRoot, "node_modules"), { type: "dir" });
  symlinkSync(join(HERE, "../../../packages/shared/node_modules"), join(repoRoot, "packages/shared/node_modules"), { type: "dir" });
  for (const name of ["analysis-qwen15.json", "analysis-llama1b.json"]) {
    cpSync(join(HERE, "../sampled/results", name), join(decisionGate, "sampled/results", name));
  }
  return join(decisionGate, "replication");
}

test("mutation of either pinned experiment-4 input artifact fails closed", () => {
  for (const name of ["analysis-qwen15.json", "analysis-llama1b.json"]) {
    const replicationRoot = copyPrefreezeInputTree();
    assert.doesNotThrow(() => powerDocument(replicationRoot));
    const artifact = join(replicationRoot, "../sampled/results", name);
    writeFileSync(artifact, readFileSync(artifact, "utf8") + " ");
    assert.throws(() => powerDocument(replicationRoot), /does not match its pinned committed artifact sha256/);
    const probe = spawnSync(process.execPath, [join(replicationRoot, "check-prefreeze.mjs")], { encoding: "utf8" });
    assert.notEqual(probe.status, 0, probe.stdout + probe.stderr);
  }
});

test("a small copied power-artifact mutation fails the exact byte checker", () => {
  const replicationRoot = copyPrefreezeInputTree();
  const pristine = spawnSync(process.execPath, [join(replicationRoot, "check-prefreeze.mjs")], { encoding: "utf8" });
  assert.equal(pristine.status, 0, pristine.stdout + pristine.stderr);
  const powerPath = join(replicationRoot, "results/power.json");
  const before = readFileSync(powerPath, "utf8");
  assert.ok(before.includes("0.8586701658"));
  writeFileSync(powerPath, before.replace("0.8586701658", "0.8586701659"));
  const mutated = spawnSync(process.execPath, [join(replicationRoot, "check-prefreeze.mjs")], { encoding: "utf8" });
  assert.notEqual(mutated.status, 0, mutated.stdout + mutated.stderr);
  assert.match(mutated.stderr, /power\.json does not byte-match/);
});

test("prefreeze power byte gate remains exact and carries no tolerance escape hatch", () => {
  for (const name of ["check-prefreeze.mjs", "check-replication.mjs"]) {
    const source = readFileSync(join(HERE, name), "utf8");
    assert.ok(source.includes("serializePowerDocument(powerDocument())"), `${name} lost exact power byte comparison`);
    assert.doesNotMatch(source, /epsilon|Number\.EPSILON|Math\.abs\([^)]*power/i, `${name} contains a hidden numeric-tolerance comparison`);
  }
});
