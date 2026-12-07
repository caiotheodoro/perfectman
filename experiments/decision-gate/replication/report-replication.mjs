#!/usr/bin/env node
/** Regenerate RESULTS.md for experiment 5 from committed artifacts. Mock rows never render causal verdicts. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseRowsJsonl } from "../sampled/analyze-sampled.mjs";
import { analyzeReplication, rawRowProblems, REGISTERED_MODEL_ID } from "./analyze-replication.mjs";
import { REGISTERED_INPUT_PROVENANCE } from "./registered-inputs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");
const fmt = (x, d = 4) => typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—";
const pct = (x) => x === null ? "—" : `${(100 * x).toFixed(1)}%`;

export function readRowsText(text, label) {
  const parsed = parseRowsJsonl(text);
  return parsed.errors.length ? { rows: null, errors: parsed.errors.map((e) => `${label}: ${e}`) } : { rows: parsed.rows, errors: [] };
}

/** Independent report-side binding: the artifact must exactly regenerate from the committed rows. */
export function validateAnalysisArtifact(analysis, rows, expectedMode, expectedModel = null) {
  const errors = [];
  if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) return { conformant: false, errors: ["analysis artifact is not an object"] };
  if (analysis.status !== undefined) errors.push(`artifact carries refusal status ${analysis.status}`);
  if (!Array.isArray(rows)) errors.push("raw rows were not supplied");
  else {
    const rowProblems = rawRowProblems(rows);
    errors.push(...rowProblems.slice(0, 8).map((e) => `raw rows malformed: ${e}`));
    if (rowProblems.length > 8) errors.push(`raw rows malformed: … ${rowProblems.length - 8} further problem(s)`);
    if (rowProblems.length === 0) {
      const regenerated = analyzeReplication(rows);
      if (regenerated.status) errors.push(`rows do not regenerate a conformant analysis: ${regenerated.reason}`);
      else if (!isDeepStrictEqual(analysis, regenerated)) errors.push("analysis artifact does not exactly equal the analysis regenerated from the committed rows");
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
  return "| arm | runs | holdPass | holder speech/consults | accepted speech/consult | parse fallbacks/consult | provider/retry/consult |\n|---|---:|---:|---:|---:|---:|---:|\n" + Object.entries(arms).map(([arm, a]) =>
    `| ${arm} | ${a.runs} | ${a.holdPass} | ${a.holderSpeech}/${a.holderCalls} | ${pct(a.holderAcceptedSpeechPerConsult)} | ${pct(a.holderParseFallbacksPerConsult)} | ${pct(a.holderProviderOrRetryFailuresPerConsult)} |`,
  ).join("\n");
}

function liveSection(analysis) {
  const [p1, p2] = analysis.families.primary;
  const p1Positive = p1.separated && p1.difference > 0;
  const p2Positive = p2.separated && p2.difference > 0;
  const consultPass = analysis.consultMargins.holderConsultMatch.pass;
  let verdict;
  if (!consultPass) {
    verdict = "**The holder consult-match validity gate failed, so P1 is not confirmatory evidence for decision content.** The numerical contrasts are bounded evidence about exposure and timing only.";
  } else if (p1Positive) {
    verdict = "**P1 is positive and separated and the holder consult-match gate passes: on these sampled moderate-inhibition scenes, the adaptive hold decision shows an effect beyond marginally matched random consult exposure.**";
    if (p2Positive) verdict += " P2 is also positive and separated, so writer-visible pressure/inhibition information carries part of the total hold effect; the P1 result is not evidence that the decision acts alone.";
    else verdict += " P2 is not positive and separated; that is absence of evidence for the writer-information channel here, not proof that it cannot act.";
  } else {
    verdict = "**The live arm does not show decision necessity under the registered rule: P1 is not positive and separated.** This is a negative or indeterminate registered result, not a hidden positive.";
  }
  const margins = analysis.consultMargins.margins.filter((m) => m.role === "holder").map((m) =>
    `| holder pulse ${m.pulse} | ${fmt(m.engine.rate)} | ${fmt(m["matched-random-input-knockout"].rate)} | ${fmt(Math.abs(m.engine.rate - m["matched-random-input-knockout"].rate))} |`,
  ).join("\n");
  return `## Live result\n\n${verdict}\n\nContrast scope, as frozen: P1 can show adaptive decision content/timing beyond marginal role × pulse consult exposure with writer input held constant; it cannot isolate inhibition semantics from other adaptive timing or within-scene order effects. P2 can show the writer-information channel while the decision mechanism is unchanged; it cannot show decision necessity because both sides use engine decisions.\n\n### Primary family\n\n${contrastRows(analysis.families.primary, true)}\n\n### Secondary family (cannot create support for the primary claim)\n\n${contrastRows(analysis.families.secondary, true)}\n\n### Manipulation family\n\n${contrastRows(analysis.families.manipulation, false)}\n\n### Holder consult-match gate\n\nOverall absolute difference ${fmt(analysis.consultMargins.holderOverallAbsoluteDifference, 5)} against tolerance ${fmt(analysis.consultMargins.holderConsultMatch.overallTolerance, 5)}; per-pulse tolerance ${fmt(analysis.consultMargins.holderConsultMatch.perPulseTolerance, 5)}. Gate: **${consultPass ? "pass" : "fail"}**.\n\n| margin | engine rate | matched random rate | absolute difference |\n|---|---:|---:|---:|\n${margins}\n\n### Primary-contrast consult divergence (descriptive)

The P1 arms themselves have overall holder-rate difference ${fmt(analysis.consultMargins.primaryContrastHolderConsultDifference.overallAbsoluteDifference, 5)}. Because the knockout is after each pulse\'s decision but separate live trajectories can diverge afterward, this is reported separately and is not hidden by the frozen engine-versus-random gate.

### Per-consult intent accounting\n\n${armTable(analysis.arms)}\n\nAccepted speech intents are non-engine-authored model intents. Parse fallbacks, provider/retry failures and other engine-authored guard/fallback intents are reported separately, so a parser or provider no_op is not mistaken for the model choosing silence. The ratios are descriptive because consult exposure is post-assignment.\n\n### Holder-cluster sensitivity (descriptive only)\n\n| test | difference | 95% interval | sign-flip p |\n|---|---:|---:|---:|\n${analysis.families.primary.map((c, i) => `| P${i + 1} | ${fmt(c.holderClusterSensitivity.difference)} | [${fmt(c.holderClusterSensitivity.ci95[0])}, ${fmt(c.holderClusterSensitivity.ci95[1])}] | ${fmt(c.holderClusterSensitivity.p, 5)} |`).join("\n")}\n`;
}

function mockSection(mockAnalysis) {
  if (!mockAnalysis) return "## Mock regression pin\n\nNo committed mock analysis artifact exists.\n";
  return `## Mock regression pin (not live evidence and no causal verdict)\n\nThe full mock design executed ${mockAnalysis.rowsUsed} rows. These rows test determinism, arm wiring, row accounting and consult-assignment mechanics under the scripted provider. They cannot be evidence for the live claim because the mock implements the inhibition rules being varied. Arm summaries:\n\n${armTable(mockAnalysis.arms)}\n`;
}

export function render(io = null) {
  const local = io ?? {
    exists: (name) => existsSync(join(R, name)),
    readText: (name) => readFileSync(join(R, name), "utf8"),
    readJson: (name) => JSON.parse(readFileSync(join(R, name), "utf8")),
  };
  const liveRowsMissing = !local.exists("rows-qwen15.jsonl") || !local.exists("analysis-qwen15.json");
  let live = "## Live result\n\n**Registered live result unavailable.** The complete registered 216-row live artifact is not committed. No live outcome is claimed here.\n";
  if (!liveRowsMissing) {
    try {
      const rowsParsed = readRowsText(local.readText("rows-qwen15.jsonl"), "rows-qwen15.jsonl");
      const analysis = local.readJson("analysis-qwen15.json");
      const validation = rowsParsed.rows ? validateAnalysisArtifact(analysis, rowsParsed.rows, "live", REGISTERED_MODEL_ID) : { conformant: false, errors: rowsParsed.errors };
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
      const validation = rowsParsed.rows ? validateAnalysisArtifact(candidate, rowsParsed.rows, "mock") : { conformant: false, errors: rowsParsed.errors };
      mockAnalysis = validation.conformant ? candidate : { rowsUsed: 0, arms: {}, invalid: validation.errors };
    } catch {
      mockAnalysis = { rowsUsed: 0, arms: {}, invalid: ["mock artifact unreadable"] };
    }
  }
  return `# Moderate-inhibition decision holds: experiment 5 results\n\nThis file is generated by report-replication.mjs. Do not edit it by hand. The protocol is PRE-REGISTRATION.md; raw rows, analyses and assignment artifacts are in results/.\n\n## Governance status\n\n**Experiment 5 is withdrawn as a measurement design.** The 2026-12-07 entry in ../DECISIONS.md records critical causal-design and protocol-enforcement defects found before any live outcome row existed. The frozen pre-registration, implementation and mock artifacts remain public history; withdrawal does not erase or rewrite that record. Nothing on this page is confirmatory behavioral evidence.\n\n## Design\n\n24 outcome-blind moderate-inhibition scenes, 3 replicates, 3 arms, one registered local CPU model. The primary endpoint is binary holdPass; scene values are replicate means and the scene is the confirmatory unit. The primary family is Holm-controlled over P1 and P2. The exact frozen power consequence is in results/power.json: at least 18 of 24 positive scenes under the homogeneous directional model; power 0.811 at q=0.80 and 0.906 at q=0.83216, with ties and heterogeneity outside that exact model.\n\n## Artifact authenticity boundary\n\nAuthenticated here means structural artifact binding: strict JSONL rows, canonical row hashing, exact 24 scene × 3 arm × 3 replicate coverage, byte-pinned selection/plan/assignment inputs, deterministic consult assignment and decision traces, and exact regeneration of analysis from committed rows before a verdict can render. It does not prove that future live rows were genuinely produced by the named GGUF model or server, that call logs correspond to rows, or that timestamps are truthful. Mock artifacts are regression pins and assignment inputs only; causal verdict prose is never rendered from them.\n\n${live}\n\n${mockSection(mockAnalysis)}\n\n## Fixed limits\n\nTwenty-four sampled scenes from five fixed personas and three moderate anxiety doses; three pulses; three replicates; one small quantised instruction model; no human quality judgement; no external replication. Marginal consult matching cannot remove within-scene timing differences. A non-separated or failed-gate result is reported as such.\n`;
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const text = render();
  const out = join(HERE, "RESULTS.md");
  if (process.argv.includes("--check")) {
    const current = existsSync(out) ? readFileSync(out, "utf8") : null;
    if (current !== text) {
      console.error("RESULTS.md is stale; run node experiments/decision-gate/replication/report-replication.mjs");
      process.exit(1);
    }
    console.log("experiment-5 report is current");
  } else {
    writeFileSync(out, text);
    console.log("wrote experiment-5 RESULTS.md");
  }
}
