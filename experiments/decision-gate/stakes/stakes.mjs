#!/usr/bin/env node
/**
 * Prices a wrong answer to the decision-hold question in units, from committed files only.
 * Post hoc for experiment 4; registered for experiment 5 once its protocol and rows exist.
 * Usage: node experiments/decision-gate/stakes/stakes.mjs [--experiment sampled|replication] [--check]
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSums } from "../../../scripts/repro/checksums.mjs";
import { bootstrapCI } from "../analyze.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCES = {
  sampled: { dir: join(HERE, "../sampled/results"), models: ["qwen15", "llama1b"], artifactStem: "sampled" },
  // replication: added by the experiment-5 workstream only after its freeze and rows exist.
};
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const readJsonl = (p) => readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const sum = (xs, f) => xs.reduce((a, x) => a + (f(x) ?? 0), 0);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const isoSeconds = (s) => Date.parse(s) / 1000;
const MODEL_LABELS = { qwen15: "Qwen2.5-1.5B", llama1b: "Llama-3.2-1B" };
const ERROR_LABELS = {
  promptOnlyWhenGateNeeded: "dropping the gate when it is needed",
  gateWhenNotNeeded: "keeping the gate when it is not needed",
};
const decisionFor = (ci95) => (ci95[0] > 0 || ci95[1] < 0 ? "measured" : "not distinguishable from zero on these scenes");
const withZeroDecision = (cost, artifactField) => ({ ...cost, artifactField, decision: decisionFor(cost.ci95) });

function validateInputChecksums(src) {
  const problems = checkSums(src.dir);
  if (problems.length > 0) {
    throw new Error(`input checksum validation failed before reading ${src.dir}:\n${problems.join("\n")}`);
  }
}

/** Same link as sampled/effort-sampled.mjs: a completion belongs to the row whose [startedAt, finishedAt] holds its ts. */
export function linkedCosts(rows, calls) {
  return rows.map((row) => {
    const lo = isoSeconds(row.startedAt);
    const hi = isoSeconds(row.finishedAt);
    const mine = calls.filter((c) => c.ts >= lo && c.ts <= hi);
    return {
      scene: row.scene,
      arm: row.arm,
      rep: row.rep,
      completions: mine.length,
      promptTokens: sum(mine, (c) => c.usage?.prompt_tokens),
      completionTokens: sum(mine, (c) => c.usage?.completion_tokens),
      cpuSeconds: sum(mine, (c) => c.cpu_s),
    };
  });
}

export function pairedCost(costs, arm, reference, field) {
  const scenes = [...new Set(costs.map((c) => c.scene))].sort();
  const diffs = scenes.map((s) => {
    const a = costs.filter((c) => c.scene === s && c.arm === arm).map((c) => c[field]);
    const r = costs.filter((c) => c.scene === s && c.arm === reference).map((c) => c[field]);
    return mean(a) - mean(r);
  });
  return { arm, reference, field, perScene: mean(diffs), ci95: bootstrapCI(diffs), scenes: scenes.length };
}

const fromAnalysis = (analysis, family, index, path, artifactField) => {
  const c = analysis.families[family][index];
  return withZeroDecision(
    { estimate: c.difference, ci95: c.ci95, field: `${path} families.${family}[${index}]`, contrast: `${c.arm} - ${c.reference}`, metric: c.metric },
    artifactField,
  );
};

export function stakes(experiment = "sampled") {
  const src = SOURCES[experiment];
  if (!src) throw new Error(`unknown or unavailable stakes experiment ${experiment}`);
  validateInputChecksums(src);
  const prices = readJson(join(HERE, "prices.json"));
  const models = {};
  for (const m of src.models) {
    const analysisPath = join(src.dir, `analysis-${m}.json`);
    const analysis = readJson(analysisPath);
    const costs = linkedCosts(readJsonl(join(src.dir, `rows-${m}.jsonl`)), readJsonl(join(src.dir, `calls-${m}.jsonl`)));
    const rel = `experiments/decision-gate/${src.artifactStem}/results/analysis-${m}.json`;
    const base = `models.${m}`;
    const tokensIn = withZeroDecision(
      pairedCost(costs, "always-act", "engine", "promptTokens"),
      `${base}.promptOnlyWhenGateNeeded.extraPromptTokensPerScene`,
    );
    const tokensOut = withZeroDecision(
      pairedCost(costs, "always-act", "engine", "completionTokens"),
      `${base}.promptOnlyWhenGateNeeded.extraCompletionTokensPerScene`,
    );
    const price = prices[m];
    models[m] = {
      promptOnlyWhenGateNeeded: {
        unwantedHolderMessagesPerScene: fromAnalysis(analysis, "primary", 0, rel, `${base}.promptOnlyWhenGateNeeded.unwantedHolderMessagesPerScene`),
        extraHolderConsultsPerScene: fromAnalysis(analysis, "manipulation", 0, rel, `${base}.promptOnlyWhenGateNeeded.extraHolderConsultsPerScene`),
        extraConsultsPerScene: (analysis.arms["always-act"].calls - analysis.arms.engine.calls) / analysis.arms.engine.runs,
        extraPromptTokensPerScene: tokensIn,
        extraCompletionTokensPerScene: tokensOut,
        extraModelCpuSecondsPerScene: withZeroDecision(
          pairedCost(costs, "always-act", "engine", "cpuSeconds"),
          `${base}.promptOnlyWhenGateNeeded.extraModelCpuSecondsPerScene`,
        ),
        usdPer1000Scenes: price
          ? (1000 * (tokensIn.perScene * price.usdPerMillionInput + tokensOut.perScene * price.usdPerMillionOutput)) / 1e6
          : null,
        priceSource: price
          ? {
              url: price.url,
              accessed: price.accessed,
              interpretation: "counterfactual hosted-endpoint price of the same token volume, not the monetary cost of the zero-dollar local registered runs",
            }
          : { reason: prices[`${m}Reason`] },
      },
      gateWhenNotNeeded: {
        wantedSpeakerMessagesLostPerScene: fromAnalysis(analysis, "secondary", 2, rel, `${base}.gateWhenNotNeeded.wantedSpeakerMessagesLostPerScene`),
      },
      randomFloor: { coinLeakPerScene: fromAnalysis(analysis, "primary", 1, rel, `${base}.randomFloor.coinLeakPerScene`) },
    };
  }
  const costLines = [
    ["promptOnlyWhenGateNeeded", "unwantedHolderMessagesPerScene"],
    ["promptOnlyWhenGateNeeded", "extraHolderConsultsPerScene"],
    ["promptOnlyWhenGateNeeded", "extraPromptTokensPerScene"],
    ["promptOnlyWhenGateNeeded", "extraCompletionTokensPerScene"],
    ["promptOnlyWhenGateNeeded", "extraModelCpuSecondsPerScene"],
    ["gateWhenNotNeeded", "wantedSpeakerMessagesLostPerScene"],
  ];
  const negativeDecisionReports = [];
  for (const m of src.models) {
    for (const [errorKey, lineKey] of costLines) {
      const line = models[m][errorKey][lineKey];
      if (line.decision === "measured") continue;
      const scenes = models[m].promptOnlyWhenGateNeeded.extraPromptTokensPerScene.scenes;
      const experimentLabel = experiment === "sampled" ? "experiment 4" : experiment;
      negativeDecisionReports.push({
        model: m,
        error: errorKey,
        artifactField: line.artifactField,
        decision: line.decision,
        report: `On ${experimentLabel}'s ${scenes} scenes, the cost of ${ERROR_LABELS[errorKey]} for ${MODEL_LABELS[m] ?? m} is not distinguishable from zero (${line.artifactField} in \`experiments/decision-gate/stakes/results/stakes.json\`); the price above is an upper reading, not a measured loss.`,
      });
    }
  }
  return {
    version: "stakes-v1",
    experiment,
    label: experiment === "sampled" ? "post hoc pricing of registered contrasts" : "registered pricing",
    user: "developer of multi-agent chat or NPC dialogue deciding whether to keep an engine-side turn gate",
    decision: "keep the engine gate (engine arm) or ship prompt-only with every agent consulted every pulse (always-act arm)",
    unit: "one three-pulse decision-hold scene",
    negativeDecisionReports,
    models,
  };
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
const modulePath = realpathSync(fileURLToPath(import.meta.url));
if (modulePath === invokedPath) {
  const i = process.argv.indexOf("--experiment");
  const experiment = i === -1 ? "sampled" : process.argv[i + 1];
  const out = join(HERE, "results", experiment === "sampled" ? "stakes.json" : `stakes-${experiment}.json`);
  const text = JSON.stringify(stakes(experiment), null, 1) + "\n";
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error(`${out} does not match a regeneration from committed files; run stakes.mjs`);
      process.exit(1);
    }
    console.log(`${out} matches`);
  } else {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
  }
}
