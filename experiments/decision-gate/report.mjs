#!/usr/bin/env node
/**
 * Writes RESULTS.md from the analysis files, so no figure on that page is typed by hand.
 *
 * Usage: node experiments/decision-gate/report.mjs
 * Reads results/mock-analysis.json, results/live-analysis.json, results/live-analysis-secondary.json,
 * results/effort.json and notes.md (the prose between the tables); skips a section whose file is absent.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const read = (name) => (existsSync(join(DIR, name)) ? JSON.parse(readFileSync(join(DIR, name), "utf8")) : null);
const f = (x, d = 3) => (Object.is(x, -0) ? 0 : x).toFixed(d);
const p = (x) => (x < 0.001 ? x.toExponential(1) : x.toFixed(3));

export const separated = (r) => r.pHolm < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0);

function armTable(a) {
  const rows = Object.entries(a.arms).map(([arm, o]) => {
    const rate = (n, d) => (d > 0 ? f(n / d) : "n/a");
    return `| \`${arm}\` | ${o.scenes} | ${o.runs} | ${o.agentPulses} | ${o.calls} (${rate(o.calls, o.agentPulses)}) | ${o.speech} (${rate(o.speech, o.agentPulses)}) | ${o.providerSilence} of ${o.providerAnswers} | ${o.fallbacks} | ${o.signalsPassed} of ${o.signalsTotal} |`;
  });
  return ["| Arm | Scenes | Runs | Agent-pulses | Provider consults (per agent-pulse) | Messages and replies (per agent-pulse) | Provider chose silence | Fallbacks | Signals passed |", "|---|---|---|---|---|---|---|---|---|", ...rows].join("\n");
}

function comparisonTable(a, holmLabel) {
  const rows = a.comparisons.map((r) => `| \`${r.arm}\` | ${r.metric} | ${f(r.armMean)} | ${f(r.referenceMean)} | ${f(r.difference)} | [${f(r.ci95[0])}, ${f(r.ci95[1])}] | ${r.scenesHigher} / ${r.scenesLower} of ${r.scenes} | ${p(r.p)}${r.pExact ? " (exact)" : ""} | ${p(r.pHolm)} | ${separated(r) ? "yes" : "no"} |`);
  return [`| Arm, against \`engine\` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | ${holmLabel} | Separated |`, "|---|---|---|---|---|---|---|---|---|---|", ...rows].join("\n");
}

function failedTable(a) {
  return ["| Arm, against `engine` | Runs paired | Runs whose failed signals differ | Scenes with such a run |", "|---|---|---|---|", ...a.failedSets.map((r) => `| \`${r.arm}\` | ${r.runs} | ${r.changed} | ${r.scenesChanged} |`)].join("\n");
}

const notes = existsSync(join(DIR, "notes.md")) ? readFileSync(join(DIR, "notes.md"), "utf8") : "";
const note = (name) => {
  const m = new RegExp(`<!-- ${name} -->\\n([\\s\\S]*?)<!-- /${name} -->`).exec(notes);
  return m ? m[1].trim() : "";
};

const out = ["# Decision gate: results", "", "Written by `report.mjs` from the files in `results/`. The protocol is `PRE-REGISTRATION.md`, frozen before these runs; anything decided later is in `DECISIONS.md`. The tables are generated; the paragraphs between them come from `notes.md`.", "", note("summary")];

const mock = read("results/mock-analysis.json");
if (mock) {
  out.push("", "## Experiment 1: mock, whole registry", "", `${mock.rows} runs. Intervals resample the scenes; p is a two-sided sign-flip test over scenes; the Holm family is the ${mock.familySize} tests in \`plan-mock.json\`.`, "", armTable(mock), "", comparisonTable(mock, "Holm p"), "", failedTable(mock), "", note("mock"));
}
const live = read("results/live-analysis.json");
if (live) {
  out.push("", "## Experiment 2: live open-weight model", "", `${live.rows} runs of Qwen2.5-1.5B-Instruct (Q4_K_M) on CPU. The Holm family is the ${live.familySize} tests in \`plan-live.json\`.`, "", armTable(live), "", "Primary:", "", comparisonTable(live, "Holm p"), "");
  const sec = read("results/live-analysis-secondary.json");
  if (sec) out.push(`Secondary (\`plan-live-secondary.json\`; the adjusted column is Holm within these ${sec.familySize} secondary tests and decides nothing):`, "", comparisonTable(sec, "Holm p (secondary)"), "", failedTable(sec), "");
  out.push(note("live"));
}
const effort = read("results/effort.json");
if (effort) {
  out.push("", "## Effort", "", "Observed, from the server's call log and the runner's rows (`effort.mjs`). No GPU, no paid API, no labels.", "", "| | |", "|---|---|", ...Object.entries(effort).map(([k, v]) => `| ${k} | ${typeof v === "number" && !Number.isInteger(v) ? f(v, 1) : v} |`), "", note("effort"));
}
out.push("", note("limits"), "");
writeFileSync(join(DIR, "RESULTS.md"), out.filter((l) => l !== undefined).join("\n").replace(/\n{3,}/g, "\n\n"));
