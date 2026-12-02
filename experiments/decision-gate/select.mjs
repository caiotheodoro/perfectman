#!/usr/bin/env node
/**
 * Picks the scenes of the live arm from the mock alone, before any live outcome exists.
 *
 * A live run costs minutes of CPU per turn, so the live arm cannot cover the registry. A scene
 * where inhibition blocks no decision inside the pulse cap cannot show an effect of hiding
 * inhibition from the decision, so scenes are ranked by how much the manipulation moves the
 * decision under the mock: provider consults per agent-pulse under `decision-only` minus the
 * same under `engine`, on rotation 0 at a seed kept for selection (replicate index 1000, never
 * used by an outcome run). Candidates have at most `--max-agents` agents; the throughput pilot's
 * scene is excluded. Ties break on scene id.
 *
 * Usage: node experiments/decision-gate/select.mjs --pulse-limit 6 --max-agents 3 --take 12 --exclude calibration_single_topic --out selection.json
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ARMS, hashedSeed, outcomes } from "./arms.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
export const SELECTION_REP = 1000;

const flags = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, all) => (i % 2 === 0 ? [...acc, [v, all[i + 1]]] : acc), []));
for (const k of ["--pulse-limit", "--max-agents", "--take", "--out"]) {
  if (flags[k] === undefined) {
    console.error("usage: select.mjs --pulse-limit N --max-agents N --take N [--exclude id,id] --out file.json");
    process.exit(2);
  }
}
const pulseLimit = Number(flags["--pulse-limit"]);
const maxAgents = Number(flags["--max-agents"]);
const take = Number(flags["--take"]);
const exclude = new Set((flags["--exclude"] ?? "").split(",").filter(Boolean));

const { SCENARIO_REGISTRY, expandVariants } = await load("packages/shared/dist/index.js");
const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");

const ranked = [];
for (const base of SCENARIO_REGISTRY) {
  if (base.agents.length > maxAgents || exclude.has(base.id)) continue;
  const v0 = expandVariants([base], 7)[0];
  const rate = {};
  for (const arm of ["engine", "decision-only"]) {
    const [sc, opts] = ARMS[arm]({ ...v0, seed: hashedSeed(v0.id, SELECTION_REP) });
    const pulses = Math.min(pulseLimit, sc.pulseCount);
    const o = outcomes(sc, await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: pulses }), pulses);
    rate[arm] = o.calls / o.agentPulses;
  }
  ranked.push({ scene: base.id, agents: base.agents.length, engineCallRate: rate.engine, decisionOnlyCallRate: rate["decision-only"], shift: rate["decision-only"] - rate.engine });
}
ranked.sort((a, b) => b.shift - a.shift || (a.scene < b.scene ? -1 : 1));
const out = { pulseLimit, maxAgents, take, exclude: [...exclude], selectionRep: SELECTION_REP, selected: ranked.slice(0, take).map((r) => r.scene), ranked };
writeFileSync(flags["--out"], JSON.stringify(out, null, 2) + "\n");
console.log(out.selected.join(","));
