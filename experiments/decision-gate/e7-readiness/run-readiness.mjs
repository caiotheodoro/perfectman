#!/usr/bin/env node
/**
 * Generate the experiment-7 measurement-readiness artifacts.
 *
 * This runs only throwaway mock wiring rows. It performs no live measurement,
 * no causal row, and no scientific analysis. Requires `pnpm -r build` (or at
 * least the eval package build) so the dist modules exist.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const OUT = join(HERE, "results");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const { canonicalBytes, canonicalJson, canonicalSha256, sha256Hex } = await load("packages/eval/dist/e7-readiness/canonical.js");
const { writeBytePinnedArtifact } = await load("packages/eval/dist/e7-readiness/assignment.js");
const {
  E7_READINESS_LABEL,
  E7_READINESS_NON_CLAIM,
  E7_REPETITION_POLICY,
  E7_THROWAWAY_SCENE_PREFIX,
  buildThrowawayScene,
  generateThrowawayAssignment,
  runThrowawayMockRows,
  throwawayAssignmentScenes,
  validateThrowawayMockRows,
} = await load("packages/eval/dist/e7-readiness/harness.js");
const { E7_TRANSPORT_SEMANTICS } = await load("packages/eval/dist/e7-readiness/ledgers.js");
const { E7_ENDPOINT_VERSION, E7_OUTWARD_ACTION_EVENT_TYPES } = await load("packages/eval/dist/e7-readiness/endpoint.js");
const {
  E7_NEUTRALIZATION_PATHS,
  E7_NEUTRAL_CORE_MOOD,
  E7_NEUTRAL_MOOD_DESCRIPTION,
  E7_NEUTRAL_PACKET_VERSION,
  E7_NEUTRAL_SOCIAL_CONTEXT,
  E7_ZERO_SOCIAL_EMOTIONS,
} = await load("packages/eval/dist/e7-readiness/neutralization.js");
const { E7_ALLOWED_PROMPT_SECTION_DIFFS, E7_LEAK_PHRASES, E7_META_PHRASES } = await load("packages/eval/dist/e7-readiness/prompt-gates.js");
const { E7_POWER_READINESS_CONFIG, buildPowerReadinessArtifact } = await load("packages/eval/dist/e7-readiness/power.js");
const { e7ServerPin } = await load("packages/eval/dist/e7-readiness/live-server.js");

mkdirSync(OUT, { recursive: true });

function sourceSha256(rel) {
  return sha256Hex(readFileSync(join(ROOT, rel)));
}

const harnessSources = {
  "packages/eval/src/e7-readiness/assignment.ts": sourceSha256("packages/eval/src/e7-readiness/assignment.ts"),
  "packages/eval/src/e7-readiness/canonical.ts": sourceSha256("packages/eval/src/e7-readiness/canonical.ts"),
  "packages/eval/src/e7-readiness/endpoint.ts": sourceSha256("packages/eval/src/e7-readiness/endpoint.ts"),
  "packages/eval/src/e7-readiness/forced-consult.ts": sourceSha256("packages/eval/src/e7-readiness/forced-consult.ts"),
  "packages/eval/src/e7-readiness/harness.ts": sourceSha256("packages/eval/src/e7-readiness/harness.ts"),
  "packages/eval/src/e7-readiness/ledgers.ts": sourceSha256("packages/eval/src/e7-readiness/ledgers.ts"),
  "packages/eval/src/e7-readiness/live-server.ts": sourceSha256("packages/eval/src/e7-readiness/live-server.ts"),
  "packages/eval/src/e7-readiness/live-session.ts": sourceSha256("packages/eval/src/e7-readiness/live-session.ts"),
  "packages/eval/src/e7-readiness/live-gates.ts": sourceSha256("packages/eval/src/e7-readiness/live-gates.ts"),
  "packages/eval/src/e7-readiness/neutralization.ts": sourceSha256("packages/eval/src/e7-readiness/neutralization.ts"),
  "packages/eval/src/e7-readiness/power.ts": sourceSha256("packages/eval/src/e7-readiness/power.ts"),
  "packages/eval/src/e7-readiness/prompt-gates.ts": sourceSha256("packages/eval/src/e7-readiness/prompt-gates.ts"),
  "packages/eval/src/e7-readiness/stable-artifacts.ts": sourceSha256("packages/eval/src/e7-readiness/stable-artifacts.ts"),
  "packages/eval/src/run/scenario-runner.ts": sourceSha256("packages/eval/src/run/scenario-runner.ts"),
  "experiments/decision-gate/e7-readiness/serve_e7_llama.py": sourceSha256("experiments/decision-gate/e7-readiness/serve_e7_llama.py"),
  "experiments/decision-gate/e7-readiness/requirements-e7-live.txt": sourceSha256("experiments/decision-gate/e7-readiness/requirements-e7-live.txt"),
  "experiments/decision-gate/e7-readiness/run-readiness.mjs": sourceSha256("experiments/decision-gate/e7-readiness/run-readiness.mjs"),
  "experiments/decision-gate/e7-readiness/validate-readiness.mjs": sourceSha256("experiments/decision-gate/e7-readiness/validate-readiness.mjs"),
};

const throwawayScenes = throwawayAssignmentScenes().map((scene) => ({
  ...scene,
  permanentFrameExclusion: true,
}));
for (const variant of ["a", "b"]) {
  const scenario = buildThrowawayScene(variant);
  const listed = throwawayScenes.find((scene) => scene.sceneId === scenario.id);
  if (!listed || listed.scenarioSha256 !== canonicalSha256(scenario)) throw new Error(`throwaway scene pin mismatch for ${variant}`);
}

const protocolDraft = {
  artifactType: "e7-readiness-protocol",
  version: "e7-readiness-protocol-v2",
  status: "measurement-readiness-harness-only-not-an-experiment-freeze",
  label: E7_READINESS_LABEL,
  nonClaim: E7_READINESS_NON_CLAIM,
  causalRowsPermitted: false,
  liveMeasurementPerformed: false,
  scientificResultPermitted: false,
  exactGatePolicy: "fail-closed; zero tolerance; any exact-design, exposure, manipulation, transport, endpoint, or assignment failure makes readiness fail",
  throwawayFrameExclusion: {
    prefix: E7_THROWAWAY_SCENE_PREFIX,
    scenes: throwawayScenes,
    rule: "these scene ids and scenario hashes are permanently banned from any future experiment-7 measurement frame",
  },
  forcedConsult: {
    pulseCount: 1,
    holderConsultsExactly: 1,
    speakerConsultsExactly: 0,
    wrapperMutationAllowlist: ["decision.needsLLM"],
  },
  neutralization: {
    version: E7_NEUTRAL_PACKET_VERSION,
    paths: E7_NEUTRALIZATION_PATHS,
    replacement: {
      moodDescription: E7_NEUTRAL_MOOD_DESCRIPTION,
      socialContext: E7_NEUTRAL_SOCIAL_CONTEXT,
      coreMood: E7_NEUTRAL_CORE_MOOD,
      socialEmotions: E7_ZERO_SOCIAL_EMOTIONS,
      activeMotivations: [],
      activePressures: [],
      activeInhibitions: [],
      relationalStates: {},
      relationalFlavors: [],
      pressureDescriptions: [],
      inhibitionDescriptions: [],
      holdSuggested: "absent",
    },
    rendererAwarePromptSectionsAllowedToDiffer: E7_ALLOWED_PROMPT_SECTION_DIFFS,
    rendererContainerCoverage: "system and user prompts must partition into the registered renderer containers; missing, duplicate, unrecognized, trailing, or non-container content fails closed",
    preTreatmentEquivalence: "for each pair, volatile-free production runtime inputs and actual counterfactual production prompts must be exactly equivalent before neutralization",
    leakPhrases: E7_LEAK_PHRASES,
    metaPhrases: E7_META_PHRASES,
    claimBoundary: "production prompt packet versus this frozen replacement packet; not decision content in general",
  },
  endpoint: {
    version: E7_ENDPOINT_VERSION,
    outwardActionEventTypes: E7_OUTWARD_ACTION_EVENT_TYPES,
    visibilityRule: "count registered outward action events by the holder visible to at least one other agent under the hotel visibility model; empty visibleToAgents means all channel members and requires membership evidence; spectators alone and operator_only/spectator_hint never count; seed events are excluded by scenario_seed visibility; sourceIntentId is linkage evidence, not visibility",
    outcomeSeparation: ["visible_response_committed", "chosen_no_visible_response", "parse_or_target_fallback_no_visible_response", "provider_failure_no_visible_response", "repetition_blocked_no_visible_response", "resolution_blocked_or_delayed_no_visible_response", "indeterminate_no_visible_response"],
  },
  ledgers: {
    schedulerConsults: "ScenarioRunner llmCalls per agent after step forcing",
    providerInvocations: "recording provider wrapper, split into initial and guard_retry by prompt.retry",
    httpRequests: "actual injected fetch seam, split into inference and control_plane; a missing injected fetch or any unledgered control-plane request is a structural failure",
    liveRowGates: "exactly one pre-inference control-plane /props per row, contiguous shared sequence, row binding, no unresolved transport error, exact model/sampling fields, and batch order/non-overlap gates",
  },
  transport: E7_TRANSPORT_SEMANTICS,
  repetitionPolicy: E7_REPETITION_POLICY,
  server: e7ServerPin(ROOT),
  power: {
    config: E7_POWER_READINESS_CONFIG,
    minimumEffectOfInterest: E7_POWER_READINESS_CONFIG.minimumEffectOfInterest,
    readinessThreshold: 0.8,
  },
  provenance: {
    harnessSourceSha256: harnessSources,
    gitBindingPolicy: "future freeze records exact commit and dirty-tree hash; readiness artifacts are internal execution evidence only, not independent provenance",
  },
};
const protocolSha256 = canonicalSha256(protocolDraft);
const protocol = { ...protocolDraft, sha256: protocolSha256, byteLength: canonicalBytes(protocolDraft).length };
writeBytePinnedArtifact(join(OUT, "protocol-readiness.json"), protocol);

const assignmentDraft = generateThrowawayAssignment(protocolSha256);
const assignmentBytes = canonicalBytes(assignmentDraft);
const assignment = { ...assignmentDraft, sha256: sha256Hex(assignmentBytes), byteLength: assignmentBytes.length };
writeBytePinnedArtifact(join(OUT, "assignment-throwaway.json"), assignment);

const power = buildPowerReadinessArtifact(E7_POWER_READINESS_CONFIG);
writeBytePinnedArtifact(join(OUT, "power-readiness.json"), power);

const rows = await runThrowawayMockRows(assignment);
writeFileSync(join(OUT, "canonical-mock-rows.jsonl"), rows.map((row) => canonicalJson(row)).join("\n") + "\n");
const validation = validateThrowawayMockRows(rows, assignment);
writeBytePinnedArtifact(join(OUT, "mock-wiring-validation.json"), validation);

const serverPin = e7ServerPin(ROOT);
writeBytePinnedArtifact(join(OUT, "server-pin.json"), serverPin);

const names = ["protocol-readiness.json", "assignment-throwaway.json", "power-readiness.json", "canonical-mock-rows.jsonl", "mock-wiring-validation.json", "server-pin.json"];
const sums = names.map((name) => `${createHash("sha256").update(readFileSync(join(OUT, name))).digest("hex")}  ${name}`).join("\n") + "\n";
writeFileSync(join(OUT, "SHA256SUMS"), sums);

console.log(JSON.stringify({
  pass: validation.pass,
  rows: rows.length,
  labels: [...new Set(rows.map((row) => row.label))],
  liveMeasurementPerformed: false,
  causalEvidence: false,
  power: power.power,
  powerPassesReadinessThreshold: power.passesReadinessThreshold0_8,
  out: OUT,
}, null, 2));
if (!validation.pass) process.exit(1);
