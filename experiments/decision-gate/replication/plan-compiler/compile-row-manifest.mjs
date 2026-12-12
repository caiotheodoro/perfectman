#!/usr/bin/env node
/**
 * Experiment-5 confirmatory host-execution plan compiler.
 *
 * Machinery only. This compiler reads only committed deterministic design and
 * plumbing inputs, never a mock/pilot/live outcome row. It emits a byte-
 * deterministic, versioned execution plan for a future host kernel. The plan
 * is not authorization, freeze proof, external timestamping, measurement
 * evidence, or permission to execute inference.
 */
import { existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectExecution } from "../direct-entry.mjs";
import { hashedSeed } from "../../hold/arms-hold.mjs";
import { replicationOrder } from "../arms-replication.mjs";
import { readControlledRegularFile, readControlledUtf8, writeExclusiveControlledFile } from "../evidence-kernel.mjs";
import { measurementRowId, sha256Text } from "../../../measurement-runtime/envelope.mjs";
import { parseStrictJson } from "../../../measurement-runtime/strict-json.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPLICATION_DIR = join(HERE, "..");
export const REPO_ROOT = join(HERE, "../../../..");
export const PLAN_DIR_REL = "experiments/decision-gate/replication/host-execution/plan";
export const MANIFEST_FILE = "manifest.v1.json";
export const ROWS_FILE = "rows.v1.jsonl";
export const CHECKSUMS_FILE = "SHA256SUMS";

export const ROW_MANIFEST_SCHEMA_VERSION = 1;
export const ROW_MANIFEST_KIND = "perfectman-exp5-confirmatory-host-execution-plan-manifest-v1";
export const ROW_PLAN_SCHEMA_VERSION = 1;
export const ROW_PLAN_KIND = "perfectman-exp5-confirmatory-row-plan-v1";
export const CONFIRMATORY_EXPERIMENT_ID = "exp5-replication-confirmatory-v1";
export const PILOT_EXPERIMENT_ID = "exp5-replication-prefreeze-operational-pilot-v1";
export const CONFIRMATORY_MODEL_ORDER = Object.freeze(["qwen15", "llama1b"]);
export const MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW = 6;
export const EXPECTED_CONFIRMATORY_CELLS = 59;
export const EXPECTED_ROWS_PER_SCENE = 17;
export const EXPECTED_ROWS_PER_MODEL = 1003;
export const EXPECTED_ROWS_ACROSS_MODELS = 2006;
export const EXPECTED_MAX_ACCEPTED_CALLS = 12036;

export const INPUT_SPECS = Object.freeze([
  { path: "experiments/decision-gate/replication/results/frame.json", role: "confirmatory-frame" },
  { path: "experiments/decision-gate/replication/plan-replication.json", role: "confirmatory-design" },
  { path: "provenance/persona-scenario-manifest.json", role: "persona-provenance-registry-metadata" },
  { path: "scripts/repro/models.json", role: "registered-model-artifact-metadata" },
]);

const sha256Bytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const jsonText = (value) => JSON.stringify(value, null, 1) + "\n";

function exactKeys(value, keys, label) {
  const actual = Object.keys(value ?? {}).sort();
  const expected = [...keys].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label} keys are not the exact closed compiler input schema`);
}

export function readCompilerInputs(repoRoot = REPO_ROOT) {
  const bytesByPath = new Map();
  const pins = INPUT_SPECS.map((spec) => {
    const content = readControlledRegularFile(repoRoot, spec.path, { rejectHardLinks: true });
    bytesByPath.set(spec.path, content);
    return { ...spec, sha256: sha256Bytes(content) };
  });
  const parseInput = (path) => parseStrictJson(bytesByPath.get(path).toString("utf8"), { label: path });
  const frame = parseInput(INPUT_SPECS[0].path);
  const plan = parseInput(INPUT_SPECS[1].path);
  const personaRegistry = parseInput(INPUT_SPECS[2].path);
  const models = parseInput(INPUT_SPECS[3].path);
  return { pins, frame, plan, personaRegistry, models };
}

function validateCompilerInputs({ frame, plan, personaRegistry, models }) {
  if (frame.schemaVersion !== 1 || frame.artifactStatus !== "prefreeze-frame-plumbing-non-evidence" || frame.outcomeDataRead !== false) {
    throw new Error("frame input is not the exact prefreeze non-evidence frame artifact");
  }
  if (plan.schemaVersion !== 1 || plan.artifactStatus !== "prefreeze-design-plumbing-non-evidence" || plan.outcomeDataRead !== false) {
    throw new Error("plan input is not the exact prefreeze non-evidence design artifact");
  }
  const requiredArms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
  if (JSON.stringify(plan.arms) !== JSON.stringify(requiredArms)) throw new Error("plan arms differ from the registered confirmatory arm list");
  const rowsPerScene = requiredArms.reduce((sum, arm) => sum + (plan.replicates?.[arm]?.length ?? 0), 0);
  if (rowsPerScene !== EXPECTED_ROWS_PER_SCENE) throw new Error(`registered replicate-weighted arm instances per scene are ${rowsPerScene}, expected ${EXPECTED_ROWS_PER_SCENE}`);
  if (!Array.isArray(frame.cells) || frame.frameCells !== EXPECTED_CONFIRMATORY_CELLS || frame.cells.length !== EXPECTED_CONFIRMATORY_CELLS) {
    throw new Error(`frame does not contain exactly ${EXPECTED_CONFIRMATORY_CELLS} confirmatory cells`);
  }
  if (rowsPerScene * frame.frameCells !== EXPECTED_ROWS_PER_MODEL) throw new Error("confirmatory arithmetic does not produce exactly 1003 rows per model");
  if (JSON.stringify(Object.keys(models)) !== JSON.stringify(CONFIRMATORY_MODEL_ORDER)) throw new Error("registered model metadata does not exactly match the fixed one-model-at-a-time order");
  const entry = personaRegistry.entries?.find((candidate) => candidate.path === "packages/shared/src/persona-packs/replication/index.ts");
  if (!entry) throw new Error("persona registry lacks the clean-room replication persona source entry");
  if (entry.provenanceClass !== "registered_clean_room_synthetic" || entry.provenance?.cleanRoom !== true || entry.useBoundary?.researchLocal !== true || entry.useBoundary?.providerEgress !== false) {
    throw new Error("persona registry metadata does not pin the required clean-room research-local/no-egress boundary");
  }
  for (const persona of frame.personas ?? []) {
    if (!entry.notes?.includes(persona)) throw new Error(`persona registry metadata does not name registered persona ${persona}`);
  }
  return entry;
}

function arithmeticChecks(values) {
  const entries = [
    ["confirmatoryCells", EXPECTED_CONFIRMATORY_CELLS, values.confirmatoryCells],
    ["replicateWeightedArmInstancesPerScene", EXPECTED_ROWS_PER_SCENE, values.replicateWeightedArmInstancesPerScene],
    ["rowsPerModel", EXPECTED_ROWS_PER_MODEL, values.rowsPerModel],
    ["rowsAcrossModels", EXPECTED_ROWS_ACROSS_MODELS, values.rowsAcrossModels],
    ["maxAcceptedConfirmatoryCalls", EXPECTED_MAX_ACCEPTED_CALLS, values.maxAcceptedConfirmatoryCalls],
  ];
  return entries.map(([name, expected, actual]) => ({ name, expected, actual, pass: expected === actual, status: "planning-arithmetic-only-not-measurement" }));
}

export function compileHostExecutionPlan(inputs = readCompilerInputs()) {
  const { frame, plan, models, pins } = inputs;
  const personaEntry = validateCompilerInputs(inputs);
  const rowsPerScene = plan.arms.reduce((sum, arm) => sum + plan.replicates[arm].length, 0);
  const rowsPerModel = rowsPerScene * frame.frameCells;
  const rowsAcrossModels = rowsPerModel * CONFIRMATORY_MODEL_ORDER.length;
  const maxAcceptedConfirmatoryCalls = rowsAcrossModels * MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW;
  const arithmetic = {
    confirmatoryCells: frame.frameCells,
    replicateWeightedArmInstancesPerScene: rowsPerScene,
    rowsPerModel,
    rowsAcrossModels,
    maxAcceptedConfirmatoryCalls,
  };
  const checks = arithmeticChecks(arithmetic);
  if (!checks.every((check) => check.pass)) throw new Error("confirmatory planning arithmetic failed closed");

  const modelDescriptors = CONFIRMATORY_MODEL_ORDER.map((key) => {
    const model = models[key];
    exactKeys(model, ["repo", "revision", "file", "bytes", "sha256", "modelId", "licence"], `models.${key}`);
    return {
      key,
      modelId: model.modelId,
      artifactSha256: model.sha256,
      bytes: model.bytes,
      revision: model.revision,
      file: model.file,
      repository: model.repo,
      licence: model.licence,
    };
  });

  const maxRep = Math.max(...Object.values(plan.replicates).flat());
  const rows = [];
  let rowOrdinal = 1;
  for (const [modelIndex, modelKey] of CONFIRMATORY_MODEL_ORDER.entries()) {
    const model = models[modelKey];
    let rowOrdinalWithinModel = 1;
    for (const cell of frame.cells) {
      for (let replicate = 0; replicate <= maxRep; replicate++) {
        const activeArms = plan.arms.filter((arm) => plan.replicates[arm]?.includes(replicate));
        if (activeArms.length === 0) continue;
        const armOrder = replicationOrder(activeArms, cell.id, replicate);
        const seed = hashedSeed(cell.id, replicate);
        const rowIdByArm = new Map();
        for (const [armPosition, arm] of armOrder.entries()) {
          const rowKey = {
            experimentId: CONFIRMATORY_EXPERIMENT_ID,
            arm,
            sceneId: cell.id,
            replicate,
            modelId: model.modelId,
            seed,
          };
          const rowId = measurementRowId(rowKey);
          rowIdByArm.set(arm, rowId);
          const isYoked = arm === "yoked-random";
          rows.push({
            schemaVersion: ROW_PLAN_SCHEMA_VERSION,
            kind: ROW_PLAN_KIND,
            rowOrdinal,
            modelOrdinal: modelIndex + 1,
            rowOrdinalWithinModel,
            modelKey,
            modelId: model.modelId,
            sceneId: cell.id,
            recipe: cell.recipe,
            holder: cell.holder,
            speaker: cell.speaker,
            replicate,
            arm,
            armPosition,
            armOrder,
            seed,
            rowKey,
            rowId,
            runtimeDependency: {
              type: isYoked ? "paired-engine-consult-counts" : "none",
              pairedEngineRowId: isYoked ? rowIdByArm.get("engine") : null,
              deferredFields: isYoked ? ["holderCalls", "speakerCalls"] : [],
              resolution: isYoked
                ? "host kernel reads consult counts only from the paired committed engine row before opening this yoked row; seeded pulse order is fixed but counts are runtime-dependent plumbing, never outcome data"
                : "no runtime dependency",
            },
            maxAcceptedProviderCalls: MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW,
            nonceCustody: {
              status: "not-precomputed",
              issuer: "host-kernel-at-row-open",
              noncePresent: false,
              prohibition: "row nonce and capability values are minted inside the host kernel for one row attempt and must never be derived from or stored in this precomputed plan",
            },
            executionGate: "plan-only-not-authorization; hard gates and owner authorization are external prerequisites",
          });
          rowOrdinal++;
          rowOrdinalWithinModel++;
        }
      }
    }
  }
  if (rows.length !== rowsAcrossModels) throw new Error(`compiler emitted ${rows.length} rows, expected ${rowsAcrossModels}`);

  const rowsText = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const rowsSha256 = sha256Text(rowsText);
  const manifest = {
    schemaVersion: ROW_MANIFEST_SCHEMA_VERSION,
    kind: ROW_MANIFEST_KIND,
    artifactStatus: "prefreeze-host-execution-plan-machinery-non-evidence",
    artifactClass: "planning_machinery_only_not_measurement_evidence",
    outcomeDataRead: false,
    wallClockUsed: false,
    experimentId: CONFIRMATORY_EXPERIMENT_ID,
    pilotIdentity: PILOT_EXPERIMENT_ID,
    pilotIdentityStatus: "prohibited-in-confirmatory-mode",
    inputs: pins,
    personaRegistry: {
      path: INPUT_SPECS[2].path,
      sha256: pins.find((pin) => pin.path === INPUT_SPECS[2].path).sha256,
      registeredSourcePath: personaEntry.path,
      registeredSourceSha256: personaEntry.sha256,
      provenanceClass: personaEntry.provenanceClass,
      researchLocal: true,
      providerEgress: false,
      personas: [...frame.personas],
      status: "self-declared-registry-metadata-not-independent-authorship-proof",
    },
    models: modelDescriptors,
    design: {
      framePath: INPUT_SPECS[0].path,
      frameSha256: pins.find((pin) => pin.path === INPUT_SPECS[0].path).sha256,
      frameInternalSha256: frame.frameSha256,
      planPath: INPUT_SPECS[1].path,
      planSha256: pins.find((pin) => pin.path === INPUT_SPECS[1].path).sha256,
      pilotCellExcluded: frame.pilotCellExcluded,
      confirmatoryCells: frame.frameCells,
      arms: [...plan.arms],
      replicateSets: structuredClone(plan.replicates),
      replicateWeightedArmInstancesPerScene: rowsPerScene,
      rowsPerScenePerModel: rowsPerScene,
      cellIds: frame.cells.map((cell) => cell.id),
    },
    ordering: {
      modelOrder: [...CONFIRMATORY_MODEL_ORDER],
      oneModelAtATime: true,
      concurrentModels: false,
      withinModel: "committed frame cell order, then replicate 0 through the maximum registered replicate, then deterministic replicationOrder(active arms, sceneId, replicate)",
      yokedRandomImmediatelyAfterEngine: true,
      crossModelInterleaving: "prohibited",
    },
    caps: {
      maxAcceptedProviderCallsPerRow: MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW,
      structuralRowsPerModel: rowsPerModel,
      structuralRowsAcrossModels: rowsAcrossModels,
      maxAcceptedConfirmatoryCalls,
      rowStartScientificThresholdCpuSeconds: "derived-after-sealed-operational-pilot-absent-here",
      hardHostCpuCapSeconds: "derived-after-sealed-operational-pilot-absent-here",
      capViolationSemantics: "invalidate the affected row or model attempt; never truncate a row, silently rerun it, resume it mid-row, or convert partial output into evidence",
      invalidationSemantics: "terminal typed invalidation; failed or invalidated rows cannot be resumed or silently rerun",
    },
    nonceCustody: {
      precomputed: false,
      issuer: "host-kernel-at-row-open",
      rowsCarryNoNonce: true,
      prohibition: "no nonce or capability value is present in, derived from, or reconstructable from this plan",
    },
    consistencyAndExternalPinStatus: {
      selfConsistency: "deterministic internal byte/digest consistency of committed planning inputs only",
      externallyPinned: false,
      externalTruthAsserted: false,
      timestampAuthority: "no-timestamp-in-plan; no external or self-asserted execution time is used for identity or linkage",
      status: "not-frozen-not-authorized-not-externally-pinned",
      requiredBeforeAnyExecution: [
        "dedicated measurement host",
        "exact frozen inputs",
        "M1-M3 machinery gates",
        "dated owner authorization",
        "pushed annotated prereg-exp5 tag",
        "issue-282 comment URL containing the freeze commit hash",
        "schema-explicit external freeze proof custody input",
      ],
    },
    artifactRefs: {
      rowsJsonl: {
        path: `${PLAN_DIR_REL}/${ROWS_FILE}`,
        sha256: rowsSha256,
        schemaVersion: ROW_PLAN_SCHEMA_VERSION,
        kind: ROW_PLAN_KIND,
        records: rows.length,
      },
      checksums: {
        path: `${PLAN_DIR_REL}/${CHECKSUMS_FILE}`,
        format: "lowercase-sha256/two-space/plan-relative-path; excludes itself; UTF-8-byte sorted",
      },
    },
    arithmeticChecks: checks,
    prohibitions: [
      "not measurement evidence",
      "not execution authorization",
      "not freeze proof",
      "not external timestamping",
      "no inference performed by compilation",
      "no outcome-like rows created",
      "pilot experiment identity prohibited in confirmatory mode",
      "direct JavaScript orchestrator prohibited as the scientific measurement path",
    ],
    note: "Versioned host execution planning arithmetic only. It binds exact inputs, row keys, ordering, caps, dependencies, and nonce custody without executing or authorizing any row.",
  };
  const manifestText = jsonText(manifest);
  const manifestSha256 = sha256Text(manifestText);
  const checksumsText = [
    `${manifestSha256}  ${MANIFEST_FILE}`,
    `${rowsSha256}  ${ROWS_FILE}`,
  ].sort((a, b) => Buffer.compare(Buffer.from(a.split("  ")[1], "utf8"), Buffer.from(b.split("  ")[1], "utf8"))).join("\n") + "\n";
  return { manifest, rows, manifestText, rowsText, checksumsText, rowsSha256, manifestSha256 };
}

export function writeCompiledPlan(planDir = join(REPO_ROOT, PLAN_DIR_REL), compiled = compileHostExecutionPlan()) {
  mkdirSync(planDir, { recursive: true });
  const outputs = [
    [MANIFEST_FILE, compiled.manifestText],
    [ROWS_FILE, compiled.rowsText],
    [CHECKSUMS_FILE, compiled.checksumsText],
  ];
  for (const [name, text] of outputs) {
    const target = join(planDir, name);
    if (existsSync(target)) {
      const actual = readControlledUtf8(planDir, name, { rejectHardLinks: true });
      if (actual !== text) throw new Error(`refusing to overwrite divergent canonical host-plan output ${name}; regenerate through a reviewed change`);
      continue;
    }
    writeExclusiveControlledFile(planDir, name, text);
  }
  return outputs.map(([name]) => join(PLAN_DIR_REL, name));
}

if (isDirectExecution(import.meta.url)) {
  try {
    const written = writeCompiledPlan();
    console.error(`[host-plan-compiler] PASS — deterministic machinery-only plan is byte-current: ${written.join(", ")}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
