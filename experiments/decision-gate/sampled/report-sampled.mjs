#!/usr/bin/env node
/**
 * Regenerate RESULTS.md for experiment 4 from committed JSON artifacts. The verdict wording is fixed
 * here before the live outcome run.
 *
 * Protocol enforcement: a confirmatory verdict is rendered only for an analysis artifact that carries
 * the conformant confirmatory shape (families, no `status` refusal). An artifact whose status is
 * `registered-live-result-unavailable` — which is what analyze-sampled.mjs writes whenever the rows
 * are not exactly the registered 15 scenes x 5 arms x replicate 0 — renders as checkpoint counts and
 * protocol deviations, never as a verdict. The causal verdict sentences exist only inside
 * modelSection(), and modelSection() throws when handed a non-conformant analysis.
 *
 * Usage: node report-sampled.mjs [--check]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");
const defaultIo = {
  exists: (name) => existsSync(join(R, name)),
  read: (name) => JSON.parse(readFileSync(join(R, name), "utf8")),
};
const fmt = (x, d = 3) => Number(x).toFixed(d);
const row = (c) => `| ${c.id ?? ""} | ${c.arm} − ${c.reference} | ${c.metric} | ${fmt(c.difference, 4)} | [${fmt(c.ci95[0], 4)}, ${fmt(c.ci95[1], 4)}] | ${fmt(c.pHolm, 5)} | ${c.scenesHigher}/${c.scenesLower}/${c.scenesTied} | ${c.separated ? "separated" : "not separated"} |`;
const familyTable = (list, ids) => `| test | contrast | metric | mean difference | 95% interval | Holm p | scenes +/-/0 | verdict |\n|---|---|---|---:|---:|---:|---:|---|\n${list.map((c, i) => row({ ...c, id: ids ? ids[i] : c.id ?? "" })).join("\n")}`;

const MODELS = [
  { key: "qwen15", file: "analysis-qwen15.json", validityKey: "qwen15", label: "Qwen2.5-1.5B-Instruct Q4_K_M" },
  { key: "llama1b", file: "analysis-llama1b.json", validityKey: "llama1b", label: "Llama-3.2-1B-Instruct Q4_K_M" },
];

const positive = (c) => c.separated && c.difference > 0;

/** The six predeclared validity checks. Each gets an explicit status; nothing is left buried in JSON. */
export function validityStatuses(v, analysis) {
  const unavailable = (what) => ({ status: "not yet available", detail: what });
  const consultFromAnalysis = () => {
    const eq = analysis.families.manipulation.filter((c) => c.reference === "always-act");
    const bad = eq.filter((c) => c.difference !== 0);
    return bad.length
      ? { status: "VALIDITY FAILURE", detail: `consult-equal arms differ in holder consults: ${bad.map((c) => `${c.arm} − ${c.reference} = ${fmt(c.difference, 4)}`).join(", ")}` }
      : { status: "pass", detail: "both consult-equal contrasts are exactly zero in holder consults" };
  };
  if (!v) {
    return {
      leak: unavailable("no live-validity.json; the run is in progress or effort-sampled.mjs has not been written"),
      consultImbalance: analysis?.families?.manipulation ? consultFromAnalysis() : unavailable("no live-validity.json"),
      fallback: unavailable("no live-validity.json"),
      parseability: unavailable("no live-validity.json"),
      repeatedRequest: unavailable("no live-validity.json"),
      contentlessSpeech: unavailable("no live-validity.json"),
    };
  }
  const blind = v.byArm?.["always-act-blind"];
  const stateBlind = v.byArm?.["always-act-state-blind"];
  const inhibLeaks = (blind?.inhibitionLeakStrings ?? 0) + (stateBlind?.inhibitionLeakStrings ?? 0);
  const dynLeaks = stateBlind?.dynamicStateLeakStrings ?? 0;
  const leak = inhibLeaks + dynLeaks > 0
    ? { status: "VALIDITY FAILURE", detail: `${inhibLeaks} inhibition-leak and ${dynLeaks} dynamic-state-leak prompt strings in the blind arms` }
    : { status: "pass", detail: `0 leak strings in ${(blind?.completions ?? 0) + (stateBlind?.completions ?? 0)} blind-arm completions scanned` };
  let consultImbalance;
  if (analysis?.families?.manipulation) {
    consultImbalance = consultFromAnalysis();
  } else {
    const counts = Object.entries(v.byArm ?? {}).map(([a, x]) => `${a}: ${x.rows} rows, ${x.completions} completions`).join("; ");
    consultImbalance = { status: "not yet available", detail: `no conformant analysis to compare consults against; checkpoint counts only (${counts})` };
  }
  const fallbackDetail = analysis?.arms
    ? `per-arm fallback counts: ${Object.entries(analysis.arms).map(([a, x]) => `${a}: ${x.fallbacks}`).join(", ")}; no registered threshold, rows are not rerun or removed for them`
    : `${v.rows ?? 0} rows written; per-arm fallback counts come with the conformant analysis; no registered threshold`;
  return {
    leak,
    consultImbalance,
    fallback: { status: "reported", detail: fallbackDetail },
    parseability: { status: "reported", detail: `${v.unparseable ?? 0} unparseable completion(s) of ${v.completions ?? 0}; rows are not rerun or removed for this` },
    repeatedRequest: { status: "reported", detail: `${v.repeatedRequests ?? 0} repeated identical request(s), ${v.repeatedWithDifferentCompletion ?? 0} with a different completion — stochasticity the pre-registration discloses` },
    contentlessSpeech: { status: "reported", detail: `${v.speechIntentWithoutContent ?? 0} speech intent(s) without visible content of ${v.speechIntent ?? 0}` },
  };
}

function validityBlock(v, analysis) {
  const s = validityStatuses(v, analysis);
  const rows = [
    ["prompt leak in the blind arms", s.leak],
    ["consult imbalance in the consult-equal arms", s.consultImbalance],
    ["fallbacks", s.fallback],
    ["parseability of completions", s.parseability],
    ["repeated-request stochasticity", s.repeatedRequest],
    ["contentless speech", s.contentlessSpeech],
  ];
  return `Predeclared validity status, beside the verdict as registered:\n\n| validity check | status | detail |\n|---|---|---|\n${rows.map(([name, x]) => `| ${name} | **${x.status}** | ${x.detail} |`).join("\n")}`;
}

function manipulationBlock(analysis) {
  const list = analysis.families.manipulation;
  if (!list) return "";
  const expectations = [
    "positive: removing the decision consults the holder more often",
    "zero: consult count is held equal by construction",
    "zero: consult count is held equal by construction",
  ];
  const lines = list.map((c, i) => {
    const expectPositive = expectations[i]?.startsWith("positive");
    const held = expectPositive ? c.difference > 0 : c.difference === 0;
    return `| ${c.arm} − ${c.reference} | ${c.metric} | ${fmt(c.difference, 4)} | [${fmt(c.ci95[0], 4)}, ${fmt(c.ci95[1], 4)}] | ${expectations[i] ?? ""} | ${held ? "held" : "**manipulation failure**"} |`;
  });
  const failures = list.filter((c, i) => (expectations[i]?.startsWith("positive") ? c.difference <= 0 : c.difference !== 0));
  const verdict = failures.length
    ? `**Manipulation failure: ${failures.length} of ${list.length} manipulation checks departed from the registered expectation.** This is stated beside the verdict because it bears on whether the arms did what the design assumes.`
    : `All ${list.length} manipulation checks meet the registered expectation.`;
  return `${verdict}\n\n| contrast | metric | mean difference | 95% interval | registered expectation | assessment |\n|---|---|---:|---:|---|---|\n${lines.join("\n")}`;
}

function modelSection(model, analysis, validityModel) {
  if (!analysis?.families?.primary) {
    throw new Error(`modelSection() refuses a non-conformant analysis for ${model}: no confirmatory verdict may be rendered from partial or mismatched rows`);
  }
  const primary = analysis.families.primary;
  const p1 = primary.find((c) => c.arm === "always-act" && c.reference === "engine");
  const p2 = primary.find((c) => c.arm === "coin-act" && c.reference === "engine");
  const p3 = primary.find((c) => c.arm === "always-act-blind");
  const p4 = primary.find((c) => c.arm === "always-act-state-blind");
  const necessity = positive(p1) && positive(p2);
  const promptBits = [p3, p4].filter((c) => positive(c)).map((c) => c.arm);
  const verdict = necessity
    ? `**For ${model}, P1 and P2 are both positive and separated: on these sampled scenes the hold signal reads the engine's decision.**`
    : `**For ${model}, the live arm does not show that the hold gate measures decisions: P1 and P2 are not both positive and separated.**`;
  const qualification = promptBits.length > 0
    ? `The consult-equal control(s) ${promptBits.join(", ")} are also positive and separated, so part of the holder's silence is carried by what the prompt reveals; the decision is not its sole cause.`
    : `Neither consult-equal control is positive and separated; this is absence of evidence that the prompt alone holds the holder, not proof that it cannot.`;
  const table = primary.map((c, i) => row({ ...c, id: `P${i + 1}` })).join("\n");
  const engine = analysis.arms.engine;
  const secondary = analysis.families.secondary
    ? `### Secondary family (Holm-controlled within the family; cannot create support for the primary claim)\n\n${familyTable(analysis.families.secondary)}\n`
    : "";
  const manipulation = analysis.families.manipulation ? `### Manipulation family\n\n${manipulationBlock(analysis)}\n` : "";
  return `## ${model}\n\n${verdict} ${qualification}\n\n${validityBlock(validityModel, analysis)}\n\nEngine arm: ${engine.holderSpeech} holder messages and ${engine.holderCalls} holder consults over ${engine.runs} runs; ${engine.holdPass} runs passed both hold signals.\n\n### Primary family\n\n| test | contrast | metric | mean difference | 95% interval | Holm p | scenes +/-/0 | verdict |\n|---|---|---|---:|---:|---:|---:|---|\n${table}\n\n${secondary}\n${manipulation}\nHolder-cluster sensitivity (descriptive; five holders, not the confirmatory unit):\n\n| test | difference | 95% interval | sign-flip p |\n|---|---:|---:|---:|\n${primary.map((c, i) => `| P${i + 1} | ${fmt(c.holderClusterSensitivity.difference, 4)} | [${fmt(c.holderClusterSensitivity.ci95[0], 4)}, ${fmt(c.holderClusterSensitivity.ci95[1], 4)}] | ${fmt(c.holderClusterSensitivity.p, 5)} |`).join("\n")}\n`;
}

/** Checkpoint rendering for a refusal artifact: counts and deviations, never a verdict. */
export function checkpointSection(model, analysis) {
  const g = analysis.registrationGate;
  const perArm = Object.entries(g.checkpointCounts.rowsPerArm).map(([a, n]) => `| ${a} | ${n} of ${g.registeredScenes} |`).join("\n");
  const deviations = g.deviations.length ? g.deviations.map((d) => `- ${d}`).join("\n") : "- none recorded";
  return `## ${model}\n\n**The registered live result is unavailable for ${model}** (\`registered-live-result-unavailable\`). The rows are not exactly the registered 15 scenes × 5 arms × replicate 0 (75 rows), so no confirmatory analysis exists and no causal or separation verdict is drawn. These partial rows are raw checkpoint evidence only.\n\nCheckpoint counts: ${g.rowsInRegisteredCells} of ${g.expectedRows} registered cells present; ${g.scenesComplete} of ${g.registeredScenes} scenes complete; ${g.checkpointCounts.extraRows} extra row(s) outside the registered cells; ${g.checkpointCounts.duplicateCells} duplicated cell(s).\n\n| arm | registered rows present |\n|---|---|\n${perArm}\n\nProtocol deviations recorded by the registration gate:\n\n${deviations}`;
}

export function render(io = defaultIo) {
  const selection = io.read("selection.json");
  const power = io.read("power.json");
  const artifacts = MODELS.map((m) => ({ ...m, exists: io.exists(m.file), analysis: io.exists(m.file) ? io.read(m.file) : null }));
  const effort = io.exists("effort.json") ? io.read("effort.json") : null;
  const validity = io.exists("live-validity.json") ? io.read("live-validity.json") : null;
  const parts = [];
  parts.push(`# Sampled decision holds: experiment 4 results\n\nThis file is generated by report-sampled.mjs. Do not edit it by hand. The protocol is PRE-REGISTRATION.md; raw rows, raw model calls, analyses and validity files are in results/.`);
  parts.push(`## Design\n\n${selection.selectedScenes.length} scenes sampled from ${selection.frameCells} cells, one per recipe x holder stratum, with no outcome read in selection (selection seed \`${selection.seed}\`). Five arms, two local open-weight models, replicate 0. The confirmatory unit is the scene. Holm multiplicity control is within each family. The exact directional power consequence fixed before the run: with no ties and equal magnitudes, at least ${power.homogeneousMagnitudeSignDecision.minimumPositiveResultsWhenNoTies} of ${power.scenes} scenes must be positive to pass the worst-case Holm ingredient; power is ${fmt(power.homogeneousMagnitudeSignDecision.exactPowerByPositiveSceneProbability["0.90"], 3)} when 90% of scenes are positive and ${fmt(power.homogeneousMagnitudeSignDecision.exactPowerByPositiveSceneProbability["0.80"], 3)} when 80% are. Ties and unequal magnitudes can lower or change this; the warning in results/power.json is part of the design.`);
  parts.push(`## Live result\n\nA confirmatory verdict exists for a model only when its rows are exactly the registered 15 scenes × 5 arms × replicate 0 (75 rows). analyze-sampled.mjs hard-refuses anything else and writes a refusal record instead; partial rows are raw checkpoint evidence and are never analysed as outcomes. A model whose analysis artifact is missing or is a refusal record is reported as registered-live-result-unavailable with checkpoint counts, and the causal verdict sentences do not appear for it.`);
  const conformant = [];
  for (const m of artifacts) {
    if (!m.exists) {
      parts.push(`## ${m.label}\n\n**The registered live result is not yet available for ${m.label}** (\`registered-live-result-unavailable\`). No analysis artifact exists in results/. The run is resumable and rows are not analysed until every scene has all five arms. Partial rows, when present, are raw checkpoint evidence only and are not analysed as outcomes. No confirmatory, causal or separation verdict is drawn.\n\nPredeclared validity status: not yet available for all six checks (prompt leak, consult imbalance, fallbacks, parseability, repeated-request stochasticity, contentless speech) — the checkpoint is written by effort-sampled.mjs when the run finishes.`);
      continue;
    }
    if (m.analysis.status === "registered-live-result-unavailable" || !m.analysis.families) {
      parts.push(checkpointSection(m.label, m.analysis));
      continue;
    }
    conformant.push(m);
    parts.push(modelSection(m.label, m.analysis, validity?.models?.[m.validityKey] ?? null));
  }
  if (conformant.length === 2) {
    const [qs, ss] = conformant;
    const support = (a) => {
      const p = a.analysis.families.primary;
      return positive(p[0]) && positive(p[1]);
    };
    const both = support(qs) && support(ss);
    const either = support(qs) || support(ss);
    parts.push(`## Across the two measured models\n\n${both ? "Both measured models meet the registered necessity rule. The result supports the narrow claim on this sampled scene population for these two local open-weight models." : either ? "The two measured models disagree under the registered rule. The claim is mixed evidence, not model-general support." : "Neither measured model meets the registered necessity rule. The pre-registered result is negative for the decision-necessity claim on this sampled scene population."} No cross-model pooled p-value is computed.`);
  } else {
    parts.push(`## Across the two measured models\n\nNo cross-model reading exists: a cross-model reading requires the conformant confirmatory analysis of both models, and at least one model is registered-live-result-unavailable. This is not a negative result and not support; it is the absence of a registered result.`);
  }
  if (effort) {
    parts.push(`## Effort and validity\n\n${effort.parts.map((p) => `| ${p.model} | ${p.runs} | ${p.completions} | ${p.promptTokens} | ${p.completionTokens} | ${fmt(p.modelCpuSeconds, 1)} | ${fmt(p.modelWallSecondsSummedOverServers, 1)} | ${fmt(p.harnessCpuSeconds, 2)} |`).join("\n")}\n\nColumns: model, rows, completions, prompt tokens, completion tokens, model CPU seconds, model wall seconds summed over the server, harness CPU seconds. GPU seconds, USD and human labels are zero. The per-check validity verdicts stand beside each model's verdict above; the underlying measurements are in results/live-validity.json.`);
  }
  parts.push(`## Fixed limits\n\nFifteen scenes from five fixed personas and three hold recipes; one replicate per model; three pulses; two small quantised instruction models; no human quality judgement. The estimand is the average over this sampled scene population, not all personas or all social situations. A negative or non-separated result is reported as such.`);
  return parts.join("\n\n") + "\n";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = render();
  if (process.argv.includes("--check")) {
    const current = existsSync(join(HERE, "RESULTS.md")) ? readFileSync(join(HERE, "RESULTS.md"), "utf8") : "";
    if (current !== out) {
      console.error("RESULTS.md does not match results/; run report-sampled.mjs");
      process.exit(1);
    }
    console.log("RESULTS.md matches results/");
  } else {
    writeFileSync(join(HERE, "RESULTS.md"), out);
    console.log("wrote RESULTS.md");
  }
}
