#!/usr/bin/env node
/**
 * Runs arms of the decision-gate experiment and appends one JSON line per run. Resumable: a run
 * whose key (arm, run id, replicate) is already in the output file is skipped, so a stopped job
 * continues where it was.
 *
 * Usage (after `pnpm -r build`):
 *   node experiments/decision-gate/run.mjs --mode mock --arms engine,decision-only --reps 0-4 --out out/rows.jsonl
 *   node experiments/decision-gate/run.mjs --mode live --arms engine,always-act --reps 0-1 \
 *        --scenarios v1_mention_reply --variants 1 --pulse-limit 6 --out out/live.jsonl \
 *        --base-url http://127.0.0.1:18777/v1 --model qwen2.5-1.5b-instruct-q4_k_m
 *
 * --mode mock  the persona-aware mock writes every turn (offline, deterministic).
 * --mode live  an OpenAI-compatible endpoint writes every turn (see serve_llama.py). `liveOnly`
 *              signals are evaluated. Sampling: temperature 0.7, top_p 0.95, seed = the run's seed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ARMS, hashedSeed, outcomes } from "./arms.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

export const LIVE_SAMPLING = { temperature: 0.7, top_p: 0.95, maxOutputTokens: 400, timeoutMs: 900_000 };

export function parseRange(text, flag) {
  const range = /^(\d+)-(\d+)$/.exec(text);
  const list = range ? Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i) : text.split(",").map(Number);
  if (list.length === 0 || list.some((k) => !Number.isInteger(k) || k < 0)) throw new Error(`${flag} must be a list (0,1,2) or a range (0-4) of non-negative integers, got ${text}`);
  return list;
}

const KNOWN = new Set(["--mode", "--arms", "--reps", "--scenarios", "--variants", "--pulse-limit", "--out", "--base-url", "--model"]);

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!KNOWN.has(argv[i])) throw new Error(`unknown flag ${argv[i]} (known: ${[...KNOWN].join(", ")})`);
    if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`);
    o[argv[i]] = argv[i + 1];
  }
  const mode = o["--mode"];
  if (mode !== "mock" && mode !== "live") throw new Error("--mode must be mock or live");
  const arms = (o["--arms"] ?? "").split(",").filter(Boolean);
  const bad = arms.filter((a) => !Object.hasOwn(ARMS, a));
  if (arms.length === 0 || bad.length > 0) throw new Error(`--arms must name one or more of: ${Object.keys(ARMS).join(", ")}${bad.length ? ` (unknown: ${bad.join(", ")})` : ""}`);
  if (!o["--out"]) throw new Error("--out is required");
  const int = (flag) => {
    if (o[flag] === undefined) return undefined;
    const n = Number(o[flag]);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} must be a non-negative integer, got ${o[flag]}`);
    return n;
  };
  if (mode === "live" && (!o["--base-url"] || !o["--model"])) throw new Error("--mode live needs --base-url and --model");
  return {
    mode,
    arms,
    reps: parseRange(o["--reps"] ?? "0", "--reps"),
    scenarios: o["--scenarios"]?.split(",").filter(Boolean),
    variants: int("--variants"),
    pulseLimit: int("--pulse-limit"),
    out: resolve(o["--out"]),
    baseUrl: o["--base-url"],
    model: o["--model"],
  };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const { SCENARIO_REGISTRY, expandVariants, getScenario } = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const unknown = (args.scenarios ?? []).filter((id) => !getScenario(id));
  if (unknown.length > 0) {
    console.error(`Unknown scenario id(s): ${unknown.join(", ")}`);
    process.exit(2);
  }
  const bases = args.scenarios ? SCENARIO_REGISTRY.filter((s) => args.scenarios.includes(s.id)) : [...SCENARIO_REGISTRY];
  const baseOf = new Map();
  let runs = [];
  for (const b of bases) {
    const vs = expandVariants([b], 7);
    for (const v of args.variants !== undefined ? vs.slice(0, args.variants) : vs) {
      baseOf.set(v.id, b.id);
      runs.push(v);
    }
  }

  let providerFactory;
  if (args.mode === "live") {
    const { OpenAiCompatibleProvider } = await load("packages/server/dist/index.js");
    // One config per agent so the sampling seed is the run's seed; set per run below.
    providerFactory = (seed) => () =>
      new OpenAiCompatibleProvider({
        providerType: "openai-compatible",
        modelName: args.model,
        baseUrl: args.baseUrl,
        maxInputTokens: 4096,
        maxOutputTokens: LIVE_SAMPLING.maxOutputTokens,
        temperature: LIVE_SAMPLING.temperature,
        timeoutMs: LIVE_SAMPLING.timeoutMs,
        retryCount: 0,
        responseFormatJson: true,
        extraBody: { seed, top_p: LIVE_SAMPLING.top_p },
      });
  }

  mkdirSync(dirname(args.out), { recursive: true });
  const done = new Set();
  if (existsSync(args.out)) {
    for (const line of readFileSync(args.out, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      done.add(`${r.arm}|${r.id}|${r.rep}`);
    }
  }

  for (const rep of args.reps) {
    for (const scenario of runs) {
      for (const arm of args.arms) {
        const key = `${arm}|${scenario.id}|${rep}`;
        if (done.has(key)) continue;
        const seed = hashedSeed(scenario.id, rep);
        const [sc, opts] = ARMS[arm]({ ...scenario, seed });
        const nominal = Math.min(args.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
        const pulses = Math.min(opts.pulseLimit ?? nominal, nominal);
        const cpu0 = process.cpuUsage();
        const wall0 = Date.now();
        const artifact = await ScenarioRunner.run(sc, {
          llmMode: args.mode === "live" ? "local" : "mock",
          ...opts,
          pulseLimit: pulses,
          ...(providerFactory ? { providerFactory: providerFactory(sc.seed), seed: sc.seed } : {}),
        });
        const cpu = process.cpuUsage(cpu0);
        const row = {
          mode: args.mode,
          arm,
          scene: baseOf.get(scenario.id),
          id: scenario.id,
          rep,
          seed: sc.seed,
          pulses,
          ...outcomes(sc, artifact, nominal),
          ...(args.mode === "live" ? { model: args.model, sampling: LIVE_SAMPLING, startedAt: new Date(wall0).toISOString() } : {}),
          harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
          wallSeconds: (Date.now() - wall0) / 1000,
        };
        appendFileSync(args.out, JSON.stringify(row) + "\n");
        if (args.mode === "live") console.log(`${key} calls=${row.calls} speech=${row.speech} fallbacks=${row.fallbacks} wall=${row.wallSeconds.toFixed(0)}s`);
      }
    }
    if (args.mode === "mock") console.log(`rep ${rep} done`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
