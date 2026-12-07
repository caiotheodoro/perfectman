#!/usr/bin/env node
/** Regenerate RESULTS.md for experiment 6 from committed artifacts. Mock rows never render causal verdicts. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseRowsJsonl } from "../sampled/analyze-sampled.mjs";
import { analyzeExp6, rawRowProblems, rawReaderFor } from "./analyze-v2.mjs";
import { REGISTERED_MODEL_ID } from "./arms-v2.mjs";
import { REGISTERED_INPUT_PROVENANCE } from "./registered-inputs-v2.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");
const fmt = (x, d = 4) => typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—";
const pct = (x) => x === null ? "—" : `${(100 * x).toFixed(1)}%`;

export function readRowsText(text, label) {
  const parsed = parseRowsJsonl(text);
  return parsed.errors.length ? { rows: null, errors: parsed.errors.map((e) => `${label}: ${e}`) } : { rows: parsed.rows, errors: [] };
}

/** Independent report-side binding: artifact, rows and raw sidecars must exactly regenerate together. */
export function validateAnalysisArtifact(analysis, rows, expectedMode, expectedModel = null, readRaw = null) {
  const errors = [];
  if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) return { conformant: false, errors: ["analysis artifact is not an object"] };
  if (analysis.status !== undefined) errors.push(`artifact carries refusal status ${analysis.status}`);
  if (!Array.isArray(rows)) errors.push("raw rows were not supplied");
  else {
    const rowProblems = rawRowProblems(rows);
    errors.push(...rowProblems.slice(0, 8).map((e) => `raw rows malformed: ${e}`));
    if (rowProblems.length > 8) errors.push(`raw rows malformed: … ${rowProblems.length - 8} further problem(s)`);
    if (rowProblems.length === 0) {
      const regenerated = analyzeExp6(rows, readRaw);
      if (regenerated.status) errors.push(`rows do not regenerate a conformant analysis: ${regenerated.reason}`);
      else if (!isDeepStrictEqual(analysis, regenerated)) errors.push("analysis artifact does not exactly equal the analysis regenerated from the committed rows and raw artifacts");
    }
  }
  if (analysis?.model?.mode !== expectedMode) errors.push(`analysis mode is not exactly ${expectedMode}`);
  if (expectedModel !== null && analysis?.model?.id !== expectedModel) errors.push(`analysis model is not exactly ${expectedModel}`);
  if (!isDeepStrictEqual(analysis?.registeredInput, JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE)))) errors.push("registered input provenance does not exactly match the pinned selection/plan/assignment");
  return { conformant: errors.length === 0, errors };
}

function contrastRows(list, ids) {
  const head = "| test | contrast | metric | mean difference | 95% interval | Holm p | scenes +/-/0 | verdict |\n|---|---|---|---:|---:|---:|---:|---|";
  return `${head}\n${list.map((c, i) => `| ${ids ? (c.id ?? list[i].id ?? "") : ""} | ${c.arm} − ${c.reference} | ${c.metric} | ${fmt(c.difference)} | [${fmt(c.ci95[0])}, ${fmt(c.ci95[1])}] | ${fmt(c.pHolm, 5)} | ${c.scenesHigher}/${c.scenesLower}/${c.scenesTied} | ${c.separated ? "separated" : "not separated"} |`).join("\n")}`;
}

function armTable(arms) {
  return "| arm | runs | holderSilent | holder speech/consults | accepted speech/consult | parse fallbacks/consult | wire calls | leaks |\n|---|---:|---:|---:|---:|---:|---:|---:|\n" + Object.entries(arms).map(([arm, a]) =>
    `| ${arm} | ${a.runs} | ${a.holderSilent} | ${a.holderSpeech}/${a.holderCalls} | ${pct(a.holderAcceptedSpeechPerConsult)} | ${pct(a.holderParseFallbacksPerConsult)} | ${a.providerWireCalls} | ${a.knockoutPromptLeakCount} |`,
  ).join("\n");
}

function gateText(analysis) {
  const ex = analysis.exposureMargins.exactPrimaryArmGate;
  const rows = Object.entries(ex.roles).map(([role, g]) => `| ${role} | ${fmt(g.overallAbsoluteDifference, 5)} | ${g.pulseAbsoluteDifferences.map((d) => fmt(d, 5)).join(", ")} | ${g.pass ? "pass" : "fail"} |`).join("\n");
  return `### Binding gates\n\nExposure gate compares exactly the P1 arms, for holder and speaker. Overall tolerance ${fmt(ex.overallTolerance, 5)}; per-pulse tolerance ${fmt(ex.perPulseTolerance, 5)}. Gate: **${ex.pass ? "pass" : "fail"}**.\n\n| role | overall absolute difference | pulse differences | gate |\n|---|---:|---:|---|\n${rows}\n\nModerate-manipulation gate: ${analysis.manipulationMeasurements.holderPulse0MediumSocialAnxiety}/${analysis.manipulationMeasurements.holderPulse0Decisions} holder pulse-0 decisions medium, **${analysis.manipulationMeasurements.manipulationGate.pass ? "pass" : "fail"}**. Prompt-leak gate: **${analysis.promptLeakGate.pass ? "pass" : "fail"}**.\n`;
}

function liveSection(analysis) {
  const [p1, p2] = analysis.families.primary;
  const p1Positive = p1.separated && p1.difference > 0;
  const p2Positive = p2.separated && p2.difference > 0;
  const gatesPass = analysis.exposureMargins.exactPrimaryArmGate.pass && analysis.manipulationMeasurements.manipulationGate.pass && analysis.promptLeakGate.pass;
  let verdict;
  if (!gatesPass) {
    verdict = "**A binding validity gate failed, so P1 is not confirmatory evidence for decision content.** The numerical contrasts are bounded evidence only.";
  } else if (p1Positive) {
    verdict = "**P1 is positive and separated and the binding gates pass: on these sampled seeded-moderate-inhibition scenes, adaptive consult timing/content shows an effect beyond the frozen joint-sequence-matched random control when writer-visible decision inputs are the same.**";
    if (p2Positive) verdict += " P2 is also positive and separated, so broad writer-visible decision/translated-state information carries part of the total hold effect; the P1 result is not evidence that decision timing acts alone.";
    else verdict += " P2 is not positive and separated; that is absence of evidence for the broad writer-information channel here, not proof that it cannot act.";
  } else {
    verdict = "**The live arm does not show decision necessity under the registered rule: P1 is not positive and separated.** This is a negative or indeterminate registered result, not a hidden positive.";
  }
  return `## Live result\n\n${verdict}\n\nContrast scope, as frozen: P1 is conditional on exact-arm holder and speaker exposure gates and does not remove adaptive interference, joint-sequence constraints, order interactions or shared-persona dependence. P2 is broad writer-information/translated-state evidence, not a narrow inhibition-only contrast.\n\n### Primary family\n\n${contrastRows(analysis.families.primary, true)}\n\n### Secondary family (cannot create support for the primary claim)\n\n${contrastRows(analysis.families.secondary, true)}\n\n### Manipulation family\n\n${contrastRows(analysis.families.manipulation, false)}\n\n${gateText(analysis)}\n\n### Per-consult intent accounting\n\n${armTable(analysis.arms)}\n\nAccepted speech intents are explicit model-origin intents; parser fallbacks, resolution fallbacks and provider errors are separately accounted from provenance fields and raw artifacts. Ratios are descriptive because consult exposure is post-assignment.\n\n### Holder-cluster sensitivity (descriptive only)\n\n| test | difference | 95% interval | sign-flip p |\n|---|---:|---:|---:|\n${analysis.families.primary.map((c, i) => `| P${i + 1} | ${fmt(c.holderClusterSensitivity.difference)} | [${fmt(c.holderClusterSensitivity.ci95[0])}, ${fmt(c.holderClusterSensitivity.ci95[1])}] | ${fmt(c.holderClusterSensitivity.p, 5)} |`).join("\n")}\n`;
}

function mockSection(mockAnalysis) {
  if (!mockAnalysis) return "## Mock regression pin\n\nNo committed mock analysis artifact exists.\n";
  return `## Mock regression pin (not live evidence and no causal verdict)\n\nThe full mock design executed ${mockAnalysis.rowsUsed} rows. These rows test determinism, arm wiring, knockout instrumentation, raw-artifact linkage and joint-assignment mechanics under the scripted provider. They cannot be evidence for the live claim because the mock implements the inhibition rules being varied. Arm summaries:\n\n${armTable(mockAnalysis.arms)}\n`;
}

export function render(io = null) {
  const local = io ?? {
    exists: (name) => existsSync(join(R, name)),
    readText: (name) => readFileSync(join(R, name), "utf8"),
    readJson: (name) => JSON.parse(readFileSync(join(R, name), "utf8")),
    readRaw: (rel) => readFileSync(join(R, rel)),
  };
  const liveRowsMissing = !local.exists("rows-qwen15.jsonl") || !local.exists("analysis-qwen15.json");
  let live = "## Live result\n\n**Registered live result unavailable.** The complete registered 216-row live artifact is not committed. No live outcome is claimed here.\n";
  if (!liveRowsMissing) {
    try {
      const rowsParsed = readRowsText(local.readText("rows-qwen15.jsonl"), "rows-qwen15.jsonl");
      const analysis = local.readJson("analysis-qwen15.json");
      const validation = rowsParsed.rows ? validateAnalysisArtifact(analysis, rowsParsed.rows, "live", REGISTERED_MODEL_ID, local.readRaw) : { conformant: false, errors: rowsParsed.errors };
      live = validation.conformant ? liveSection(analysis) : `## Live result\n\n**Registered live result unavailable: the committed artifact fails independent report-side validation.** ${validation.errors.slice(0, 5).join(" ")} No causal verdict is rendered.\n`;
    } catch (error) {
      live = `## Live result\n\n**Registered live result unavailable: artifacts could not be read.** ${error.message} No causal verdict is rendered.\n`;
    }
  }
  let mockAnalysis = null;
  if (local.exists("analysis-mock.json") && local.exists("mock-rows.jsonl")) {
    try {
      const rowsParsed = readRowsText(local.readText("mock-rows.jsonl"), "mock-rows.jsonl");
      const candidate = local.readJson("analysis-mock.json");
      const validation = rowsParsed.rows ? validateAnalysisArtifact(candidate, rowsParsed.rows, "mock", null, local.readRaw) : { conformant: false, errors: rowsParsed.errors };
      mockAnalysis = validation.conformant ? candidate : { rowsUsed: 0, arms: {}, invalid: validation.errors };
    } catch {
      mockAnalysis = { rowsUsed: 0, arms: {}, invalid: ["mock artifact unreadable"] };
    }
  }
  return `# Exposure-controlled decision necessity: experiment 6 results\n\nThis file is generated by report-v2.mjs. Do not edit it by hand. The protocol is PRE-REGISTRATION.md; raw rows, analyses, raw events, prompt/completion logs and assignment artifacts are in results/.\n\n## Design\n\n24 outcome-blind seeded-moderate-inhibition scenes, 3 replicates, 3 arms, one registered local CPU model. The primary endpoint is binary holderSilent after a fixed direct address; speaker speech is context/secondary evidence, not a validity half of the endpoint. Scene values are replicate means and the scene is the confirmatory unit. The primary family is Holm-controlled over P1 and P2. The exact frozen power consequence is in results/power.json: at least 18 of 24 positive scenes under the homogeneous directional model; power 0.811 at q=0.80 and 0.906 at q=0.83216, with ties, heterogeneity, joint-sequence constraints, order interactions and adaptive dependence outside that exact model.\n\n## Artifact authenticity boundary\n\nAuthenticated here means structural artifact binding: strict JSONL rows, canonical row hashing, exact 24 scene × 3 arm × 3 replicate coverage, byte-pinned selection/plan/joint-assignment inputs, deterministic balanced arm order, hash-linked raw events and prompt/completion logs, explicit intent provenance, recomputation of row measurements from raw artifacts, and exact regeneration of analysis before a verdict can render. It does not prove server operator honesty beyond the enforced loopback/model-file checks recorded in rows, and it does not prove timestamps are truthful. Mock artifacts are regression pins and assignment inputs only; causal verdict prose is never rendered from them.\n\n${live}\n\n${mockSection(mockAnalysis)}\n\n## Fixed limits\n\nTwenty-four sampled scenes from five fixed personas and three seeded anxiety doses; three pulses; three replicates; one small quantised instruction model; no human quality judgement; no external replication. Joint-sequence matching is calibrated to a scripted mock reference and cannot guarantee realized live exposure equality; the exact-arm gate is binding. Exactly balanced marginal arm order does not remove cache/warmup interactions or adaptive dependence. Shared fixed personas can create cluster dependence. The writer knockout neutralizes broad translated emotional state, so P2 is not inhibition-specific. A non-separated or failed-gate result is reported as such.\n`;
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const text = render();
  const out = join(HERE, "RESULTS.md");
  if (process.argv.includes("--check")) {
    const current = existsSync(out) ? readFileSync(out, "utf8") : null;
    if (current !== text) {
      console.error("RESULTS.md is stale; run node experiments/decision-gate/replication-v2/report-v2.mjs");
      process.exit(1);
    }
    console.log("experiment-6 report is current");
  } else {
    writeFileSync(out, text);
    console.log("wrote experiment-6 RESULTS.md");
  }
}
