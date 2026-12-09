#!/usr/bin/env node
/**
 * Prices a wrong answer to the decision-hold question in units, from committed files only.
 * Post hoc for experiment 4; registered for experiment 5 once its protocol and rows exist.
 * Usage: node experiments/decision-gate/stakes/stakes.mjs [--experiment sampled|replication] [--check]
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

const fromAnalysis = (analysis, family, index, path) => {
  const c = analysis.families[family][index];
  return { estimate: c.difference, ci95: c.ci95, field: `${path} families.${family}[${index}]`, contrast: `${c.arm} - ${c.reference}`, metric: c.metric };
};

export function stakes(experiment = "sampled") {
  const src = SOURCES[experiment];
  if (!src) throw new Error(`unknown or unavailable stakes experiment ${experiment}`);
  const prices = readJson(join(HERE, "prices.json"));
  const models = {};
  for (const m of src.models) {
    const analysisPath = join(src.dir, `analysis-${m}.json`);
    const analysis = readJson(analysisPath);
    const costs = linkedCosts(readJsonl(join(src.dir, `rows-${m}.jsonl`)), readJsonl(join(src.dir, `calls-${m}.jsonl`)));
    const rel = `experiments/decision-gate/${src.artifactStem}/results/analysis-${m}.json`;
    const tokensIn = pairedCost(costs, "always-act", "engine", "promptTokens");
    const tokensOut = pairedCost(costs, "always-act", "engine", "completionTokens");
    const price = prices[m];
    models[m] = {
      promptOnlyWhenGateNeeded: {
        unwantedHolderMessagesPerScene: fromAnalysis(analysis, "primary", 0, rel),
        extraHolderConsultsPerScene: fromAnalysis(analysis, "manipulation", 0, rel),
        extraConsultsPerScene: (analysis.arms["always-act"].calls - analysis.arms.engine.calls) / analysis.arms.engine.runs,
        extraPromptTokensPerScene: tokensIn,
        extraCompletionTokensPerScene: tokensOut,
        extraModelCpuSecondsPerScene: pairedCost(costs, "always-act", "engine", "cpuSeconds"),
        usdPer1000Scenes: price
          ? (1000 * (tokensIn.perScene * price.usdPerMillionInput + tokensOut.perScene * price.usdPerMillionOutput)) / 1e6
          : null,
        priceSource: price ? { url: price.url, accessed: price.accessed } : { reason: prices[`${m}Reason`] },
      },
      gateWhenNotNeeded: {
        wantedSpeakerMessagesLostPerScene: fromAnalysis(analysis, "secondary", 2, rel),
      },
      randomFloor: { coinLeakPerScene: fromAnalysis(analysis, "primary", 1, rel) },
    };
  }
  return {
    version: "stakes-v1",
    experiment,
    label: experiment === "sampled" ? "post hoc pricing of registered contrasts" : "registered pricing",
    user: "developer of multi-agent chat or NPC dialogue deciding whether to keep an engine-side turn gate",
    decision: "keep the engine gate (engine arm) or ship prompt-only with every agent consulted every pulse (always-act arm)",
    unit: "one three-pulse decision-hold scene",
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
