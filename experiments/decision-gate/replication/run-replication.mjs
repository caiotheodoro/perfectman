#!/usr/bin/env node
/**
 * Resumable, outcome-blind experiment-5 runner. Live mode refuses to start unless the
 * annotated `prereg-exp5` tag already exists; that tag does not exist in this prefreeze branch.
 * Progress output is counts only: no row outcome is printed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { REPLICATION_ARMS, REPLICATION_ARM_NAMES, replicationOrder, hashedSeed, holdRow, yokedRandom } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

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
  const mode = need("--mode");
  if (mode !== "mock" && mode !== "live") throw new Error("--mode is mock or live");
  const arms = (o["--arms"] ?? REPLICATION_ARM_NAMES.join(",")).split(",");
  for (const a of arms) if (a !== "yoked-random" && !REPLICATION_ARMS[a]) throw new Error(`unknown arm ${a}`);
  if (mode === "live") {
    need("--base-url");
    need("--model");
  }
  return {
    mode,
    arms,
    out: resolve(need("--out")),
    scenes: (o["--scenes"] ?? REGISTERED_FRAME.cells.map((c) => c.id).join(",")).split(",").filter(Boolean),
    baseUrl: o["--base-url"],
    model: o["--model"],
    cpuBudget: o["--cpu-budget"] ? Number(o["--cpu-budget"]) : Infinity,
    callsLog: o["--calls-log"] ? resolve(o["--calls-log"]) : null,
  };
}

export function freezeTagPresent(cwd = ROOT) {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--verify", "refs/tags/prereg-exp5"], { encoding: "utf8" });
  return r.status === 0;
}

export function modelCpuSecondsSoFar(callsLogPath) {
  if (!callsLogPath || !existsSync(callsLogPath)) return 0;
  return readFileSync(callsLogPath, "utf8").split("\n").filter(Boolean).reduce((sum, line) => sum + (Number(JSON.parse(line).cpu_s) || 0), 0);
}

function plannedCount(scenes, arms) {
  return scenes.length * arms.reduce((n, arm) => n + (REGISTERED_PLAN.replicates[arm] ?? []).length, 0);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (args.mode === "live" && !freezeTagPresent()) {
    console.error("refusing live replication rows: annotated tag prereg-exp5 does not exist; this branch is a prefreeze harness only");
    process.exit(2);
  }
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const registry = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const cells = REGISTERED_FRAME.cells.filter((c) => args.scenes.includes(c.id));
  if (cells.length !== args.scenes.length) {
    const known = new Set(REGISTERED_FRAME.cells.map((c) => c.id));
    console.error(`unknown replication scene id(s): ${args.scenes.filter((id) => !known.has(id)).join(", ")}`);
    process.exit(2);
  }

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
  const rowsSoFar = [];
  const done = new Set();
  if (existsSync(args.out)) {
    for (const line of readFileSync(args.out, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      rowsSoFar.push(r);
      done.add(`${r.arm}|${r.scene}|${r.rep}|${r.model ?? "mock"}`);
    }
  }
  const planned = plannedCount(cells, args.arms);

  for (const cell of cells) {
    const baseScenario = shared.buildHoldScene(cell.recipe, cell.holder, cell.speaker);
    const roles = shared.holdRoles(baseScenario);
    const repsNeeded = new Set(args.arms.flatMap((arm) => REGISTERED_PLAN.replicates[arm] ?? []));
    for (const rep of [...repsNeeded].sort((a, b) => a - b)) {
      const order = replicationOrder(args.arms.filter((arm) => (REGISTERED_PLAN.replicates[arm] ?? []).includes(rep)), cell.id, rep);
      for (const [position, armName] of order.entries()) {
        const key = `${armName}|${cell.id}|${rep}|${args.mode === "live" ? args.model : "mock"}`;
        if (done.has(key)) continue;
        if (modelCpuSecondsSoFar(args.callsLog) > args.cpuBudget) {
          console.error(`stopped before ${key}: compute budget reached`);
          return;
        }
        const seed = hashedSeed(cell.id, rep);
        const scenarioWithSeed = { ...baseScenario, seed };
        let armFn;
        if (armName === "yoked-random") {
          const engineRow = rowsSoFar.find((r) => r.arm === "engine" && r.scene === cell.id && r.rep === rep && (args.mode === "live" ? r.model === args.model : !r.model));
          if (!engineRow) {
            console.error(`stopped before ${key}: engine row for yoking is missing`);
            process.exit(2);
          }
          armFn = yokedRandom({ [roles.holder]: engineRow.holderCalls, [roles.speaker]: engineRow.speakerCalls }, { sceneId: cell.id, rep, model: args.model ?? "mock", pulses: shared.HOLD_PULSES });
        } else armFn = REPLICATION_ARMS[armName];
        const [sc, opts] = armFn(scenarioWithSeed);
        const pulses = Math.min(opts.pulseLimit ?? baseScenario.pulseCount, baseScenario.pulseCount);
        const cpu0 = process.cpuUsage();
        const startedAt = new Date().toISOString();
        const artifact = await ScenarioRunner.run(sc, {
          llmMode: args.mode === "live" ? "local" : "mock",
          ...opts,
          pulseLimit: pulses,
          personas: registry,
          ...(providerFactory ? { providerFactory: providerFactory(sc.seed), seed: sc.seed } : {}),
        });
        const cpu = process.cpuUsage(cpu0);
        const row = {
          arm: armName,
          id: cell.id,
          scene: cell.id,
          rep,
          seed,
          mode: args.mode,
          ...(args.mode === "live" ? { model: args.model } : {}),
          pulses,
          armPosition: position,
          armOrder: order,
          startedAt,
          finishedAt: new Date().toISOString(),
          ...holdRow(sc, roles, artifact, pulses),
          harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
        };
        appendFileSync(args.out, `${JSON.stringify(row)}\n`);
        rowsSoFar.push(row);
        done.add(key);
        console.error(`${done.size}/${planned} rows written`);
      }
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
