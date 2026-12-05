#!/usr/bin/env node
/**
 * Resumable runner for experiment 4. Protocol: PRE-REGISTRATION.md in this folder.
 *
 * One JSON line per (arm, scene, replicate, model). A row already in --out is skipped, so an
 * interrupted run resumes where it stopped. Within a (scene, replicate) the arms run in the
 * shuffled order `armOrder` gives, and each row records its position.
 *
 * Usage (after `pnpm -r build`):
 *   node experiments/decision-gate/sampled/run-sampled.mjs --mode live --base-url http://127.0.0.1:18821/v1 \
 *     --model qwen2.5-1.5b-instruct-q4_k_m --arms engine,always-act,always-act-blind,always-act-state-blind,coin-act \
 *     --reps 0 --scenes <ids> --out rows.jsonl [--not-after 1781107200]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SAMPLED_ARMS, armOrder, hashedSeed, holdRow } from "./arms-sampled.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

export const LIVE_SAMPLING = { temperature: 0.7, top_p: 0.95, maxOutputTokens: 400, timeoutMs: 900_000 };

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) o[argv[i]] = argv[++i];
  }
  const need = (k) => {
    if (!o[k]) throw new Error(`missing ${k}`);
    return o[k];
  };
  const range = (s) => {
    const m = /^(\d+)-(\d+)$/.exec(s);
    if (m) return Array.from({ length: Number(m[2]) - Number(m[1]) + 1 }, (_, i) => Number(m[1]) + i);
    return s.split(",").map(Number);
  };
  const mode = need("--mode");
  if (mode !== "mock" && mode !== "live") throw new Error("--mode is mock or live");
  const arms = need("--arms").split(",");
  for (const a of arms) if (!SAMPLED_ARMS[a]) throw new Error(`unknown arm ${a}`);
  if (mode === "live") {
    need("--base-url");
    need("--model");
  }
  return {
    mode,
    arms,
    reps: range(need("--reps")),
    out: resolve(need("--out")),
    scenes: need("--scenes").split(",").filter(Boolean),
    baseUrl: o["--base-url"],
    model: o["--model"],
    notAfter: o["--not-after"] ? Number(o["--not-after"]) : null,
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
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const personas = ["vasco", "dario", "tomas", "lara", "renan"];
  const pool = [];
  for (const recipe of Object.keys(shared.HOLD_RECIPES)) {
    for (const holder of personas) for (const speaker of personas) if (holder !== speaker) pool.push(shared.buildHoldScene(recipe, holder, speaker));
  }
  const unknown = args.scenes.filter((id) => !pool.some((s) => s.id === id));
  if (unknown.length > 0) {
    console.error(`Unknown scene id(s): ${unknown.join(", ")}`);
    process.exit(2);
  }
  const scenes = pool.filter((s) => args.scenes.includes(s.id));

  let providerFactory;
  if (args.mode === "live") {
    const { OpenAiCompatibleProvider } = await load("packages/server/dist/index.js");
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
      done.add(`${r.arm}|${r.id}|${r.rep}|${r.model ?? "mock"}`);
    }
  }

  for (const rep of args.reps) {
    for (const scenario of scenes) {
      const roles = shared.holdRoles(scenario);
      const order = armOrder(args.arms, scenario.id, rep);
      for (const [position, armName] of order.entries()) {
        const key = `${armName}|${scenario.id}|${rep}|${args.mode === "live" ? args.model : "mock"}`;
        if (done.has(key)) continue;
        if (args.notAfter !== null && Date.now() / 1000 > args.notAfter) {
          console.error(`stopped before ${key}: past --not-after`);
          return;
        }
        const seed = hashedSeed(scenario.id, rep);
        const [sc, opts] = SAMPLED_ARMS[armName]({ ...scenario, seed });
        const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
        const cpu0 = process.cpuUsage();
        const startedAt = new Date().toISOString();
        const artifact = await ScenarioRunner.run(sc, {
          llmMode: args.mode === "live" ? "local" : "mock",
          ...opts,
          pulseLimit: pulses,
          ...(providerFactory ? { providerFactory: providerFactory(sc.seed), seed: sc.seed } : {}),
        });
        const cpu = process.cpuUsage(cpu0);
        const finishedAt = new Date().toISOString();
        const row = {
          arm: armName,
          id: scenario.id,
          scene: scenario.id,
          rep,
          seed,
          mode: args.mode,
          ...(args.mode === "live" ? { model: args.model } : {}),
          pulses,
          armPosition: position,
          armOrder: order,
          startedAt,
          finishedAt,
          ...holdRow(sc, roles, artifact, pulses),
          harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
        };
        appendFileSync(args.out, JSON.stringify(row) + "\n");
        done.add(key);
        console.error(`${armName} ${scenario.id} rep ${rep}: holder ${row.holderSpeech} msg / ${row.holderCalls} calls, speaker ${row.speakerSpeech} / ${row.speakerCalls}, fallbacks ${row.fallbacks}, pass ${row.holdPass}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
