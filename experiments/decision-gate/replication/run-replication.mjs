#!/usr/bin/env node
/** Resumable runner for experiment 5. Protocol: PRE-REGISTRATION.md. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPLICATION_ARMS, armOrder, makeReplicationArm, replicationRow, replicationSeed } from "./arms-replication.mjs";
import { buildModerateHoldScene } from "./scenes-replication.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
export const LIVE_SAMPLING = { temperature: 0.7, top_p: 0.95, maxOutputTokens: 400, timeoutMs: 900_000 };

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i]] = argv[++i];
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
  for (const a of arms) if (!REPLICATION_ARMS.includes(a)) throw new Error(`unknown arm ${a}`);
  if (mode === "live") {
    need("--base-url");
    need("--model");
  }
  return {
    mode,
    arms,
    reps: range(need("--reps")),
    out: resolve(need("--out")),
    selection: resolve(need("--selection")),
    assignment: o["--assignment"] ? resolve(o["--assignment"]) : null,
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
  const selection = JSON.parse(readFileSync(args.selection, "utf8"));
  const assignment = args.assignment ? JSON.parse(readFileSync(args.assignment, "utf8")) : null;
  if (args.arms.includes("matched-random-input-knockout") && !assignment) {
    console.error("matched-random-input-knockout requires --assignment");
    process.exit(2);
  }
  const scenes = selection.selectedScenes.map((s) => ({ meta: s, scenario: buildModerateHoldScene(s.dose, s.holder, s.speaker) }));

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
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const shared = await load("packages/shared/dist/index.js");

  mkdirSync(dirname(args.out), { recursive: true });
  const done = new Set();
  if (existsSync(args.out)) {
    for (const line of readFileSync(args.out, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      done.add(`${r.arm}|${r.id}|${r.rep}|${r.model ?? "mock"}`);
    }
  }

  for (const rep of args.reps) for (const { meta, scenario } of scenes) {
    const order = armOrder(args.arms, scenario.id, rep);
    for (const [position, armName] of order.entries()) {
      const key = `${armName}|${scenario.id}|${rep}|${args.mode === "live" ? args.model : "mock"}`;
      if (done.has(key)) continue;
      if (args.notAfter !== null && Date.now() / 1000 > args.notAfter) {
        console.error(`stopped before ${key}: past --not-after`);
        return;
      }
      const seed = replicationSeed(scenario.id, rep);
      const roles = { holder: meta.holder, speaker: meta.speaker };
      const decisionTrace = [];
      const armFactory = makeReplicationArm(armName, { sceneId: scenario.id, rep, holder: meta.holder, speaker: meta.speaker, recorder: decisionTrace, assignment });
      const [sc, opts] = armFactory({ ...scenario, seed });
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
        ...replicationRow(sc, roles, artifact, pulses, decisionTrace),
        harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
      };
      appendFileSync(args.out, JSON.stringify(row) + "\n");
      done.add(key);
      console.error(`${armName} ${scenario.id} rep ${rep}: pass ${row.holdPass}, holder ${row.holderSpeech}/${row.holderCalls}, accepted speech ${row.holderAcceptedSpeechIntents}, parseFallbacks ${row.holderParseFallbacks}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
