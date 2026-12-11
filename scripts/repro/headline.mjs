#!/usr/bin/env node
/** pnpm repro:headline [--from-rows] or [--live --experiment <id>] (default: from committed rows) */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkSums } from "./checksums.mjs";
import { assertNode22 } from "./node-version.mjs";

assertNode22();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const RESULT_CHECKSUM_DIRS = [
  "experiments/decision-gate/results",
  "experiments/decision-gate/hold/results",
  "experiments/decision-gate/sampled/results",
  "experiments/decision-gate/sampled/pilot",
  "experiments/decision-gate/stakes/results",
];

const EXPERIMENTS = {
  sampled: {
    results: "experiments/decision-gate/sampled/results",
    models: ["qwen15", "llama1b"],
    inputs: (m) => ({ rows: `experiments/decision-gate/sampled/results/rows-${m}.jsonl`, plan: "experiments/decision-gate/sampled/plan-live.json" }),
    analyze: (m, out, inputs) => ["experiments/decision-gate/sampled/analyze-sampled.mjs", "--rows", inputs.rows,
      "--plan", inputs.plan, "--out", out],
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

function sha256FileBytes(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function controlledInputProblem(path) {
  let st;
  try {
    st = lstatSync(path);
  } catch (error) {
    return `input ${path}: unreadable (${error instanceof Error ? error.message : String(error)})`;
  }
  if (st.isSymbolicLink()) return `input ${path}: symbolic link refused`;
  if (!st.isFile()) return `input ${path}: not a regular file`;
  return null;
}

function copyInputs(id, model, experiment, scratch, problems) {
  const copies = [];
  const paths = {};
  if (!experiment.inputs) return { copies, paths };
  const inputDir = join(scratch, "inputs", model);
  mkdirSync(inputDir, { recursive: true });
  for (const [name, rel] of Object.entries(experiment.inputs(model))) {
    const source = join(ROOT, rel);
    const problem = controlledInputProblem(source);
    if (problem) {
      problems.push(`${id}/${model}: ${name} ${problem}`);
      continue;
    }
    const sha256 = sha256FileBytes(source);
    const copied = join(inputDir, `${name}-${basename(rel)}`);
    try {
      copyFileSync(source, copied, constants.COPYFILE_EXCL);
    } catch (error) {
      problems.push(`${id}/${model}: ${name} input copy failed (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    const copiedProblem = controlledInputProblem(copied);
    if (copiedProblem || sha256FileBytes(copied) !== sha256) {
      problems.push(`${id}/${model}: ${name} copied input failed verification before analysis${copiedProblem ? ` (${copiedProblem})` : ""}`);
      continue;
    }
    copies.push({ name, source, copied, sha256 });
    paths[name] = copied;
  }
  return { copies, paths };
}

function verifyInputsAfter(id, model, copies) {
  const problems = [];
  for (const input of copies) {
    for (const [label, path] of [["source", input.source], ["scratch copy", input.copied]]) {
      const problem = controlledInputProblem(path);
      if (problem) {
        problems.push(`${id}/${model}: ${input.name} ${label} changed after analysis: ${problem}`);
        continue;
      }
      const after = sha256FileBytes(path);
      if (after !== input.sha256) problems.push(`${id}/${model}: ${input.name} ${label} sha256 changed after analysis`);
    }
  }
  return problems;
}

function outputProblem(out, scratch) {
  let st;
  try {
    st = lstatSync(out);
  } catch (error) {
    return `analysis output unreadable (${error instanceof Error ? error.message : String(error)})`;
  }
  if (st.isSymbolicLink()) return "analysis output is a symbolic link";
  if (!st.isFile()) return "analysis output is not a regular file";
  try {
    if (realpathSync(dirname(out)) !== realpathSync(scratch)) return "analysis output parent is not the controlled scratch directory";
  } catch (error) {
    return `analysis output parent unreadable (${error instanceof Error ? error.message : String(error)})`;
  }
  return null;
}

function verdictRows(id, model, a) {
  return a.families.primary.map((c) => ({ id, model, contrast: `${c.arm} - ${c.reference}`, metric: c.metric, difference: c.difference, ci95: c.ci95, pHolm: c.pHolm, separated: c.separated }));
}

function processProblems(prefix, r) {
  if (r.error) return `${prefix}: process failed to start: ${r.error.message}`;
  if (r.status !== 0) return `${prefix}: exited ${r.status ?? "without a status"}: ${(r.stderr || r.stdout || "").trim()}`;
  return null;
}

export function fromRows(id, e) {
  const problems = [];
  const scratch = mkdtempSync(join(tmpdir(), `repro-${id}-`));
  const table = [];
  for (const m of e.models) {
    const out = join(scratch, `analysis-${m}.json`);
    const { copies, paths } = copyInputs(id, m, e, scratch, problems);
    if (problems.length > 0) continue;
    const r = runNode(e.analyze(m, out, paths));
    const processProblem = processProblems(`${id}/${m}: analysis`, r);
    if (processProblem) {
      problems.push(processProblem);
      continue;
    }
    const inputProblemsBeforePostcheck = problems.length;
    problems.push(...verifyInputsAfter(id, m, copies));
    if (problems.length !== inputProblemsBeforePostcheck) continue;
    if (!existsSync(out)) {
      problems.push(`${id}/${m}: analysis exited zero but wrote no output`);
      continue;
    }
    const outProblem = outputProblem(out, scratch);
    if (outProblem) {
      problems.push(`${id}/${m}: ${outProblem}`);
      continue;
    }
    let regenerated;
    let committedText;
    try {
      regenerated = readFileSync(out, "utf8");
      committedText = readFileSync(join(ROOT, e.committed(m)), "utf8");
    } catch (error) {
      problems.push(`${id}/${m}: analysis comparison unreadable (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    if (regenerated !== committedText) {
      problems.push(`${id}/${m}: regenerated analysis differs from ${e.committed(m)}`);
      continue;
    }
    try {
      table.push(...verdictRows(id, m, JSON.parse(committedText)));
    } catch (error) {
      problems.push(`${id}/${m}: committed analysis verdict table is unreadable (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  problems.push(...RESULT_CHECKSUM_DIRS.flatMap((d) => checkSums(join(ROOT, d))).map((p) => `${id}: post-analysis checksum failure: ${p}`));
  if (problems.length > 0) return { problems, table };
  const rep = runNode(e.report);
  const reportProblem = processProblems(`${id}: report --check`, rep);
  if (reportProblem) problems.push(reportProblem);
  return { problems, table };
}

function printTable(rows) {
  console.log("experiment\tmodel\tcontrast\tmetric\tdifference\tci95\tpHolm\tseparated");
  for (const r of rows) console.log(`${r.id}\t${r.model}\t${r.contrast}\t${r.metric}\t${r.difference}\t[${r.ci95.join(", ")}]\t${r.pHolm}\t${r.separated ? "SEPARATED" : "not separated"}`);
}

function parseArgs(argv) {
  const parsed = { live: false, fromRows: false, experiment: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--live") {
      if (parsed.live) throw new Error("duplicate --live");
      parsed.live = true;
    } else if (arg === "--from-rows") {
      if (parsed.fromRows) throw new Error("duplicate --from-rows");
      parsed.fromRows = true;
    } else if (arg === "--experiment") {
      if (parsed.experiment !== null) throw new Error("duplicate --experiment");
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--experiment requires a value");
      parsed.experiment = value;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (parsed.live && parsed.fromRows) throw new Error("--live and --from-rows are mutually exclusive");
  if (!parsed.live && parsed.experiment !== null) throw new Error("--experiment is meaningful only with --live; from-rows reproduction covers every committed registered analysis");
  return parsed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`REFUSED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  if (args.live) {
    const experiment = args.experiment ?? "sampled";
    const e = EXPERIMENTS[experiment];
    const reason = e?.live?.refused ?? `unknown experiment ${experiment}`;
    console.error(`REFUSED: ${reason}. This is a provenance/freeze boundary, not a missing convenience.`);
    process.exit(2);
  }

  const checksumProblems = RESULT_CHECKSUM_DIRS.flatMap((d) => checkSums(join(ROOT, d)));
  if (checksumProblems.length > 0) {
    for (const p of checksumProblems) console.error(p);
    console.error("reproduction failed closed: committed result checksum verification failed before any analysis was run");
    process.exit(1);
  }
  const problems = [];
  const rows = [];
  for (const [id, e] of Object.entries(EXPERIMENTS)) {
    if (!e.models) continue;
    const r = fromRows(id, e);
    problems.push(...r.problems);
    rows.push(...r.table);
  }
  const postAnalysisChecksumProblems = RESULT_CHECKSUM_DIRS.flatMap((d) => checkSums(join(ROOT, d)));
  problems.push(...postAnalysisChecksumProblems);
  if (problems.length > 0) {
    for (const p of problems) console.error(p);
    console.error("reproduction failed closed: no verdict table is printed because at least one input, regeneration, or report check failed");
    process.exit(1);
  }
  printTable(rows);
  console.log("reproduced from committed rows: analyses are byte-identical and report checks passed");
}
