#!/usr/bin/env node
/**
 * Outcome-blind resumable runner skeleton for experiment 5. This file is
 * implemented prefreeze but is not executed here. It writes rows only; it never
 * prints outcome fields and never invokes analysis.
 *
 * Usage after the maintainer-controlled freeze, and only then:
 *   node experiments/decision-gate/replication/run-replication.mjs --mode live \
 *     --base-url http://127.0.0.1:18821/v1 --model <model> --out rows-<model>.jsonl \
 *     --calls calls-<model>.jsonl --cpu-budget <seconds>
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hashedSeed, holdRow } from "../hold/arms-hold.mjs";
import { REPLICATION_ARMS, replicationOrder, yokedRandom } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

/** Exact experiment-4 live sampling values, copied as constants so importing this skeleton never executes the frozen experiment-4 runner module. */
export const LIVE_SAMPLING = Object.freeze({ temperature: 0.7, top_p: 0.95, maxOutputTokens: 400, timeoutMs: 900_000 });

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

export function armsForRep(plan, rep) {
  return plan.arms.filter((arm) => plan.replicates[arm]?.includes(rep));
}

export function modelCpuSecondsSoFar(callsLogPath) {
  if (!callsLogPath || !existsSync(callsLogPath)) return 0;
  let total = 0;
  for (const line of readFileSync(callsLogPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const call = JSON.parse(line);
    total += Number(call.cpu_s ?? 0);
  }
  return total;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i]] = argv[++i];
  const need = (k) => {
    if (!o[k]) throw new Error(`missing ${k}`);
    return o[k];
  };
  const mode = need("--mode");
  if (mode !== "mock" && mode !== "live") throw new Error("--mode is mock or live");
  if (mode === "live") {
    need("--base-url");
    need("--model");
  }
  return {
    mode,
    out: resolve(need("--out")),
    baseUrl: o["--base-url"],
    model: o["--model"],
    calls: o["--calls"] ? resolve(o["--calls"]) : null,
    cpuBudget: o["--cpu-budget"] ? Number(o["--cpu-budget"]) : Infinity,
    scenes: o["--scenes"] ? o["--scenes"].split(",").filter(Boolean) : REGISTERED_FRAME.cells.map((c) => c.id),
  };
}

function readRows(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
}

export function plannedRowTotal(plan = REGISTERED_PLAN, frame = REGISTERED_FRAME) {
  return frame.cells.length * plan.arms.reduce((sum, arm) => sum + plan.replicates[arm].length, 0);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (!Number.isFinite(args.cpuBudget) || args.cpuBudget < 0) throw new Error("--cpu-budget must be a non-negative finite number when supplied");
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const personaRegistry = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const frameIds = new Set(REGISTERED_FRAME.cells.map((c) => c.id));
  const unknown = args.scenes.filter((id) => !frameIds.has(id));
  if (unknown.length > 0) throw new Error(`unknown replication scene id(s): ${unknown.join(", ")}`);
  const scenarios = REGISTERED_FRAME.cells.filter((cell) => args.scenes.includes(cell.id)).map((cell) => shared.buildHoldScene(cell.recipe, cell.holder, cell.speaker));

  let providerFactory;
  if (args.mode === "live") {
    const { OpenAiCompatibleProvider } = await load("packages/server/dist/index.js");
    providerFactory = (seed) => () => new OpenAiCompatibleProvider({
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
  const rowsSoFar = readRows(args.out);
  const modelKey = args.mode === "live" ? args.model : "mock";
  const done = new Set(rowsSoFar.map((r) => `${r.arm}|${r.scene}|${r.rep}|${r.model ?? "mock"}`));
  const planned = plannedRowTotal();
  const maxRep = Math.max(...Object.values(REGISTERED_PLAN.replicates).flat());

  for (const scenario of scenarios) {
    const roles = shared.holdRoles(scenario);
    for (let rep = 0; rep <= maxRep; rep++) {
      const activeArms = armsForRep(REGISTERED_PLAN, rep);
      if (activeArms.length === 0) continue;
      const order = replicationOrder(activeArms, scenario.id, rep);
      for (const [position, armName] of order.entries()) {
        const key = `${armName}|${scenario.id}|${rep}|${modelKey}`;
        if (done.has(key)) continue;
        if (modelCpuSecondsSoFar(args.calls) >= args.cpuBudget) {
          console.error(`stopped before starting a new row: compute budget reached; ${done.size}/${planned} rows written`);
          return;
        }
        const seed = hashedSeed(scenario.id, rep);
        const seeded = { ...scenario, seed };
        let armFn = REPLICATION_ARMS[armName];
        if (armName === "yoked-random") {
          const engineRow = rowsSoFar.find((r) => r.arm === "engine" && r.scene === scenario.id && r.rep === rep && (r.model ?? "mock") === modelKey);
          if (!engineRow) throw new Error(`cannot start yoked-random for ${scenario.id} rep ${rep}: its paired engine row is not written`);
          armFn = yokedRandom(
            { [roles.holder]: engineRow.holderCalls, [roles.speaker]: engineRow.speakerCalls },
            { sceneId: scenario.id, rep, model: modelKey, pulses: shared.HOLD_PULSES },
          );
        }
        if (!armFn) throw new Error(`unknown replication arm ${armName}`);
        const [sc, opts] = armFn(seeded);
        const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
        const cpu0 = process.cpuUsage();
        const startedAt = new Date().toISOString();
        const artifact = await ScenarioRunner.run(sc, {
          llmMode: args.mode === "live" ? "local" : "mock",
          ...opts,
          pulseLimit: pulses,
          personas: personaRegistry,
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
        rowsSoFar.push(row);
        done.add(key);
        console.error(`${done.size}/${planned} rows written`);
      }
    }
  }
  console.error(`${done.size}/${planned} rows written`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
