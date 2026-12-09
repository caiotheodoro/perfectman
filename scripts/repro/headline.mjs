#!/usr/bin/env node
/** pnpm repro:headline [--live --experiment <id>]  (default: from committed rows) */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSums } from "./checksums.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const RESULT_CHECKSUM_DIRS = [
  "experiments/decision-gate/results",
  "experiments/decision-gate/hold/results",
  "experiments/decision-gate/sampled/results",
];

const EXPERIMENTS = {
  sampled: {
    results: "experiments/decision-gate/sampled/results",
    models: ["qwen15", "llama1b"],
    analyze: (m, out) => ["experiments/decision-gate/sampled/analyze-sampled.mjs", "--rows", `experiments/decision-gate/sampled/results/rows-${m}.jsonl`,
      "--plan", "experiments/decision-gate/sampled/plan-live.json", "--out", out],
    committed: (m) => `experiments/decision-gate/sampled/results/analysis-${m}.json`,
    report: ["experiments/decision-gate/sampled/report-sampled.mjs", "--check"],
    live: { refused: "experiment 4's personas fail the research_local provenance gate at HEAD (experiments/README.md, 'Current live-rerun boundary'); no live rerun is offered" },
  },
  replication: {
    live: { refused: "experiment 5 has no publicly frozen pre-registration or committed rows at this revision; live replication reproduction is unavailable" },
  },
};

function runNode(args) {
  return spawnSync(process.execPath, args, { encoding: "utf8", cwd: ROOT });
}

function verdictRows(id, model, a) {
  return a.families.primary.map((c) => ({ id, model, contrast: `${c.arm} - ${c.reference}`, metric: c.metric, difference: c.difference, ci95: c.ci95, pHolm: c.pHolm, separated: c.separated }));
}

function fromRows(id, e) {
  const problems = [];
  const scratch = mkdtempSync(join(tmpdir(), `repro-${id}-`));
  const table = [];
  for (const m of e.models) {
    const out = join(scratch, `analysis-${m}.json`);
    const r = runNode(e.analyze(m, out));
    if (r.status !== 0) {
      problems.push(`${id}/${m}: analysis exited ${r.status}: ${r.stderr.trim()}`);
      continue;
    }
    if (readFileSync(out, "utf8") !== readFileSync(join(ROOT, e.committed(m)), "utf8")) problems.push(`${id}/${m}: regenerated analysis differs from ${e.committed(m)}`);
    table.push(...verdictRows(id, m, JSON.parse(readFileSync(join(ROOT, e.committed(m)), "utf8"))));
  }
  const rep = runNode(e.report);
  if (rep.status !== 0) problems.push(`${id}: ${rep.stderr.trim() || rep.stdout.trim()}`);
  return { problems, table };
}

function printTable(rows) {
  console.log("experiment\tmodel\tcontrast\tmetric\tdifference\tci95\tpHolm\tseparated");
  for (const r of rows) console.log(`${r.id}\t${r.model}\t${r.contrast}\t${r.metric}\t${r.difference}\t[${r.ci95.join(", ")}]\t${r.pHolm}\t${r.separated ? "SEPARATED" : "not separated"}`);
}

const args = process.argv.slice(2);
const live = args.includes("--live");
const expIndex = args.indexOf("--experiment");
const experiment = expIndex >= 0 ? args[expIndex + 1] : "sampled";

if (live) {
  const e = EXPERIMENTS[experiment];
  const reason = e?.live?.refused ?? `unknown experiment ${experiment}`;
  console.error(`REFUSED: ${reason}. This is a provenance/freeze boundary, not a missing convenience.`);
  process.exit(2);
}

const problems = RESULT_CHECKSUM_DIRS.flatMap((d) => checkSums(join(ROOT, d)));
const rows = [];
for (const [id, e] of Object.entries(EXPERIMENTS)) {
  if (!e.models) continue;
  const r = fromRows(id, e);
  problems.push(...r.problems);
  rows.push(...r.table);
}
printTable(rows);
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log("reproduced from committed rows: analyses are byte-identical and report checks passed");
