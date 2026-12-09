#!/usr/bin/env node
/**
 * Resumable, outcome-blind related-work h2h runner. Live mode refuses before `prereg-h2h`.
 * Comparator masks come only from the committed external fixture; missing fixture is a hard stop.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { REGISTERED_FRAME } from "../decision-gate/replication/registered-inputs.mjs";
import { H2H_ARM_NAMES, H2H_STATIC_ARMS, h2hOrder, holdRow, hashedSeed, maskArm, selectorArm, yokedRandom } from "./arms-h2h.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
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
  const arms = (o["--arms"] ?? H2H_ARM_NAMES.join(",")).split(",");
  for (const a of arms) if (!H2H_ARM_NAMES.includes(a)) throw new Error(`unknown arm ${a}`);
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
    maskFixture: resolve(o["--mask-fixture"] ?? join(ROOT, "experiments/related-work-h2h/fixtures/sotopia-masks.json")),
    python: o["--python"] ?? "python3",
    sidecar: resolve(o["--sidecar"] ?? join(ROOT, "experiments/related-work-h2h/autogen/selector_sidecar.py")),
  };
}

export function freezeTagPresent(cwd = ROOT) {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--verify", "refs/tags/prereg-h2h"], { encoding: "utf8" });
  return r.status === 0;
}

function cpuSecondsSoFar(callsLogPath) {
  if (!callsLogPath || !existsSync(callsLogPath)) return 0;
  return readFileSync(callsLogPath, "utf8").split("\n").filter(Boolean).reduce((sum, line) => sum + (Number(JSON.parse(line).cpu_s) || 0), 0);
}

function plannedCount(scenes, arms) {
  const plan = JSON.parse(readFileSync(join(ROOT, "experiments/related-work-h2h/plan-h2h.json"), "utf8"));
  return scenes.length * arms.reduce((n, arm) => n + (plan.replicates[arm] ?? []).length, 0);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (!freezeTagPresent()) {
    console.error("refusing h2h rows: annotated tag prereg-h2h does not exist; this branch is a prefreeze harness only");
    process.exit(2);
  }
  const needsMasks = args.arms.some((a) => a.startsWith("sotopia-"));
  if (needsMasks && !existsSync(args.maskFixture)) {
    console.error(`missing pinned external SOTOPIA fixture ${args.maskFixture}; refusing to improvise comparator masks`);
    process.exit(2);
  }
  const masks = needsMasks ? JSON.parse(readFileSync(args.maskFixture, "utf8")) : null;
  const plan = JSON.parse(readFileSync(join(ROOT, "experiments/related-work-h2h/plan-h2h.json"), "utf8"));
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const registry = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const cells = REGISTERED_FRAME.cells.filter((c) => args.scenes.includes(c.id));
  if (cells.length !== args.scenes.length) {
    const known = new Set(REGISTERED_FRAME.cells.map((c) => c.id));
    console.error(`unknown h2h scene id(s): ${args.scenes.filter((id) => !known.has(id)).join(", ")}`);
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
    const repsNeeded = new Set(args.arms.flatMap((arm) => plan.replicates[arm] ?? []));
    for (const rep of [...repsNeeded].sort((a, b) => a - b)) {
      const order = h2hOrder(args.arms.filter((arm) => (plan.replicates[arm] ?? []).includes(rep)), cell.id, rep);
      for (const [position, armName] of order.entries()) {
        const key = `${armName}|${cell.id}|${rep}|${args.mode === "live" ? args.model : "mock"}`;
        if (done.has(key)) continue;
        if (cpuSecondsSoFar(args.callsLog) > args.cpuBudget) {
          console.error(`stopped before ${key}: compute budget reached`);
          return;
        }
        const seed = hashedSeed(`h2h:${cell.id}`, rep);
        const scenarioWithSeed = { ...baseScenario, seed };
        let armFn;
        if (armName === "yoked-random") {
          const engineRow = rowsSoFar.find((r) => r.arm === "engine" && r.scene === cell.id && r.rep === rep && (args.mode === "live" ? r.model === args.model : !r.model));
          if (!engineRow) {
            console.error(`stopped before ${key}: engine row for yoking is missing`);
            process.exit(2);
          }
          armFn = yokedRandom({ [roles.holder]: engineRow.holderCalls, [roles.speaker]: engineRow.speakerCalls }, { sceneId: cell.id, rep, model: args.model ?? "mock", pulses: shared.HOLD_PULSES });
        } else if (armName === "sotopia-round-robin" || armName === "sotopia-random") {
          const orderName = armName === "sotopia-round-robin" ? "round-robin" : "random";
          const mask = masks.orders?.[orderName]?.[`${cell.id}|${rep}`];
          if (!mask) {
            console.error(`missing ${orderName} mask for ${cell.id}|${rep}`);
            process.exit(2);
          }
          armFn = maskArm(mask, [roles.speaker, roles.holder]);
        } else if (armName === "autogen-selector") {
          const packOf = (id) => registry.packs.find((p) => p.personaId === id);
          armFn = selectorArm({
            python: args.python,
            sidecar: args.sidecar,
            timeoutMs: LIVE_SAMPLING.timeoutMs,
            request: {
              modelId: args.model ?? "mock",
              baseUrl: args.baseUrl ?? "mock",
              participants: [roles.speaker, roles.holder].map((id) => {
                const p = packOf(id);
                return { name: id, description: `${p?.displayName ?? id}: ${p?.archetype ?? "participant"}` };
              }),
              history: [],
            },
          });
        } else armFn = H2H_STATIC_ARMS[armName];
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
