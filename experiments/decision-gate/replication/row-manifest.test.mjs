import test from "node:test";
import assert from "node:assert/strict";
import { sha256Text } from "../../measurement-runtime/envelope.mjs";
import { compileHostExecutionPlan, MANIFEST_FILE, ROWS_FILE, PILOT_EXPERIMENT_ID } from "./plan-compiler/compile-row-manifest.mjs";
import { validateRowManifestArtifacts } from "./plan-compiler/check-row-manifest.mjs";

const VALID = compileHostExecutionPlan();
const parseManifest = (text = VALID.manifestText) => JSON.parse(text);
const parseRows = (text = VALID.rowsText) => text.trimEnd().split("\n").map((line) => JSON.parse(line));
const rowsText = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const manifestText = (manifest) => JSON.stringify(manifest, null, 1) + "\n";
function checksumsFor(mText, rText) {
  return `${sha256Text(mText)}  ${MANIFEST_FILE}\n${sha256Text(rText)}  ${ROWS_FILE}\n`;
}
function validateParts(manifest, rows) {
  const mText = manifestText(manifest);
  const rText = rowsText(rows);
  return validateRowManifestArtifacts({ manifestText: mText, rowsText: rText, checksumsText: checksumsFor(mText, rText), expected: VALID });
}
function problemsFor(mutate) {
  const manifest = parseManifest();
  const rows = parseRows();
  mutate(manifest, rows);
  return validateParts(manifest, rows).problems;
}
function assertProblem(problems, needle) {
  assert.ok(problems.some((problem) => problem.includes(needle)), `expected problem containing ${JSON.stringify(needle)}; got first problems: ${problems.slice(0, 8).join(" | ")}`);
}

test("valid host execution plan is machinery-only and passes closed validation", () => {
  const result = validateRowManifestArtifacts({ manifestText: VALID.manifestText, rowsText: VALID.rowsText, checksumsText: VALID.checksumsText, expected: VALID });
  assert.equal(result.ok, true, result.problems.join("\n"));
  assert.equal(VALID.rows.length, 2006);
  assert.equal(VALID.manifest.design.confirmatoryCells, 59);
  assert.equal(VALID.manifest.design.replicateWeightedArmInstancesPerScene, 17);
  assert.equal(VALID.manifest.caps.structuralRowsPerModel, 1003);
  assert.equal(VALID.manifest.caps.structuralRowsAcrossModels, 2006);
  assert.equal(VALID.manifest.caps.maxAcceptedConfirmatoryCalls, 12036);
  assert.equal(VALID.manifest.consistencyAndExternalPinStatus.externallyPinned, false);
  assert.equal(VALID.manifest.consistencyAndExternalPinStatus.externalTruthAsserted, false);
  assert.equal(VALID.manifest.nonceCustody.precomputed, false);
  assert.ok(VALID.rows.every((row) => row.maxAcceptedProviderCalls === 6));
  assert.ok(VALID.rows.slice(0, 1003).every((row) => row.modelKey === "qwen15"));
  assert.ok(VALID.rows.slice(1003).every((row) => row.modelKey === "llama1b"));
});

test("positive ordering binds every yoked row after its paired engine row", () => {
  for (const modelId of new Set(VALID.rows.map((row) => row.modelId))) {
    const modelRows = VALID.rows.filter((row) => row.modelId === modelId);
    const positions = new Map(modelRows.map((row, index) => [row.rowId, index]));
    for (const row of modelRows.filter((candidate) => candidate.arm === "yoked-random")) {
      assert.equal(row.runtimeDependency.type, "paired-engine-consult-counts");
      assert.deepEqual(row.runtimeDependency.deferredFields, ["holderCalls", "speakerCalls"]);
      assert.ok(positions.get(row.runtimeDependency.pairedEngineRowId) < positions.get(row.rowId));
    }
  }
});

test("negative: missing and duplicate rows fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    rows[10] = rows[0];
  });
  assertProblem(problems, "duplicate rows");
  assertProblem(problems, "missing rows");
});

test("negative: input digest mismatch fails closed", () => {
  const problems = problemsFor((manifest) => {
    manifest.inputs[0].sha256 = manifest.inputs[0].sha256.replace(/^./, manifest.inputs[0].sha256.startsWith("0") ? "1" : "0");
  });
  assertProblem(problems, "input digest mismatch");
});

test("negative: model digest mismatch fails closed", () => {
  const problems = problemsFor((manifest) => {
    manifest.models[0].artifactSha256 = manifest.models[0].artifactSha256.replace(/^./, manifest.models[0].artifactSha256.startsWith("0") ? "1" : "0");
  });
  assertProblem(problems, "model digest mismatch");
});

test("negative: foreign fields fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    manifest.unexpectedForeignField = true;
    rows[0].unexpectedForeignField = true;
  });
  assertProblem(problems, "foreign fields");
});

test("negative: mixed schema versions fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    manifest.schemaVersion = 2;
    rows[0].schemaVersion = 2;
  });
  assertProblem(problems, "mixed schema versions");
});

test("negative: cap violations fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    manifest.caps.maxAcceptedProviderCallsPerRow = 7;
    rows[0].maxAcceptedProviderCalls = 7;
  });
  assertProblem(problems, "cap violation");
});

test("negative: ordering violations fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    [rows[0], rows[1]] = [rows[1], rows[0]];
  });
  assertProblem(problems, "ordering violation");
});

test("negative: arm-order metadata violations fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    rows[0].armOrder = [...rows[0].armOrder].reverse();
  });
  assertProblem(problems, "ordering violation");
});

test("negative: pilot identity is prohibited in confirmatory mode", () => {
  const problems = problemsFor((manifest, rows) => {
    manifest.experimentId = PILOT_EXPERIMENT_ID;
    rows[0].rowKey.experimentId = PILOT_EXPERIMENT_ID;
  });
  assertProblem(problems, "pilot identity used in confirmatory mode");
});

test("negative: precomputed nonce or capability-like fields fail closed", () => {
  const problems = problemsFor((manifest, rows) => {
    rows[0].rowNonce = "0".repeat(64);
  });
  assertProblem(problems, "nonce custody violation");
});
