#!/usr/bin/env node
/**
 * Control arms for the behavior tests, at any seed offset.
 *
 * The gate reads which expected signals fail. This script reruns the registry under an arm that
 * removes or replaces part of the engine and records, per run, the failed signals and how many
 * model calls each agent made. It answers two questions the gate cannot:
 *
 *  - does the gate's result depend on when the engine decides to act? (`always-act`, `coin-act`)
 *  - is a difference between two arms larger than a change of seed makes? (`--offsets`, `seed-shift`)
 *
 * Arms:
 *   engine           the full engine
 *   zero-pulse       the engine never stepped
 *   inhibitions-off  the engine without computeInhibitions (the bench's --mechanism-off arm)
 *   seed-shift       the full engine at seed + 1000: what changing nothing but the dice does
 *   always-act       the engine's decision replaced by "act, consult the model", every agent, every pulse
 *   coin-act         the decision replaced by a fixed coin on agent id and pulse index
 *
 * The last two leave every other stage running and replace only the step's decision, so the mock
 * provider still receives the engine's pressures, inhibitions and emotions.
 *
 * The hold check. The README says an agent sends a message only when its pressure overcomes its
 * inhibition, so in a run some agent should be consulted on fewer pulses than the run has. `hold`
 * is true for a run when at least one agent made fewer model calls than the run has pulses. It is
 * computed here and is not an expected signal: zero pulses, a coin and inhibitions-off all satisfy
 * it. It can only tell the engine from an engine that never holds.
 *
 * A measurement, not a gate: exits 0 unless a run throws or the arguments are wrong.
 *
 * Usage (after `pnpm -r build`):
 *   node scripts/ci/bench-control-arms.mjs --arm <arm> [--offsets 0,1,2 | --offsets 20-39] [--scenarios id1,id2] [--json out.json]
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const fnv = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
const act = (r) => ({ outcome: "act", needsLLM: true, initiativeProceed: r.decision.initiativeProceed, privateMotiveSeed: r.decision.privateMotiveSeed });
const hold = { outcome: "no_op", needsLLM: false, initiativeProceed: false, privateMotiveSeed: "" };
const withDecision = (r, decision) => ({ ...r, decision, noOpRecord: null, operatorMetrics: { ...r.operatorMetrics, llmCallsMade: decision.needsLLM ? 1 : 0 } });

/** arm -> (scenario) => [scenario, runner options] */
export const ARMS = {
  engine: (s) => [s, {}],
  "zero-pulse": (s) => [s, { pulseLimit: 0 }],
  "inhibitions-off": (s) => [s, { ablation: { inhibitions: true } }],
  "seed-shift": (s) => [{ ...s, seed: s.seed + 1000 }, {}],
  "always-act": (s) => [s, { stepWrap: (r) => withDecision(r, act(r)) }],
  "coin-act": (s) => [s, { stepWrap: (r, snap) => withDecision(r, fnv(`${snap.agentState.agentId}:${snap.pulseIndex}`) % 2 === 0 ? act(r) : hold) }],
};

/** True when at least one agent made fewer model calls than the run has pulses. */
export const holds = (calls, pulseCount) => Math.min(...Object.values(calls)) <= pulseCount - 1;

export function parseOffsets(text) {
  const range = /^(\d+)-(\d+)$/.exec(text);
  const list = range ? Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i) : text.split(",").map(Number);
  if (list.length === 0 || list.some((k) => !Number.isInteger(k) || k < 0)) throw new Error(`--offsets must be a list (0,1,2) or a range (20-39) of non-negative integers, got ${text}`);
  return list;
}

const canonical = (signal) => {
  try {
    const o = JSON.parse(signal);
    return JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))));
  } catch {
    return signal;
  }
};

async function main() {
  const argv = process.argv.slice(2);
  const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const arm = arg("--arm");
  if (!arm || !Object.hasOwn(ARMS, arm)) {
    console.error(`--arm must be one of: ${Object.keys(ARMS).join(", ")}`);
    process.exit(2);
  }
  let offsets;
  try {
    offsets = parseOffsets(arg("--offsets") ?? "0");
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const only = arg("--scenarios")?.split(",").filter(Boolean);

  const { SCENARIO_REGISTRY, expandVariants, getScenario } = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const unknown = (only ?? []).filter((id) => !getScenario(id));
  if (unknown.length > 0) {
    console.error(`Unknown scenario id(s): ${unknown.join(", ")}`);
    process.exit(2);
  }
  const bases = only ? SCENARIO_REGISTRY.filter((s) => only.includes(s.id)) : [...SCENARIO_REGISTRY];
  const runs = expandVariants(bases, 7);

  const rows = [];
  const perOffset = [];
  const out = arg("--json");
  for (const k of offsets) {
    const wall0 = Date.now();
    const cpu0 = process.cpuUsage();
    const tally = { offset: k, runs: 0, signalsPassed: 0, signalsTotal: 0, holdRuns: 0, calls: 0, agentPulses: 0 };
    for (const scenario of runs) {
      const [sc, opts] = ARMS[arm]({ ...scenario, seed: scenario.seed + k });
      const a = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts });
      const calls = Object.fromEntries(a.llmCalls);
      const row = {
        offset: k,
        id: scenario.id,
        pulseCount: scenario.pulseCount,
        calls,
        hold: holds(calls, scenario.pulseCount),
        signalsPassed: a.passedSignals,
        signalsTotal: a.totalSignals,
        failed: a.signalResults.filter((r) => !r.skipped && !r.passed).map((r) => canonical(r.signal)).sort(),
      };
      rows.push(row);
      tally.runs++;
      tally.signalsPassed += row.signalsPassed;
      tally.signalsTotal += row.signalsTotal;
      tally.holdRuns += row.hold ? 1 : 0;
      tally.calls += Object.values(calls).reduce((n, c) => n + c, 0);
      tally.agentPulses += Object.keys(calls).length * scenario.pulseCount;
    }
    const cpu = process.cpuUsage(cpu0);
    perOffset.push({ ...tally, wallSeconds: (Date.now() - wall0) / 1000, cpuSeconds: (cpu.user + cpu.system) / 1e6, rssMB: Math.round(process.memoryUsage().rss / 1048576) });
    console.error(`${arm} offset +${k}: signals ${tally.signalsPassed}/${tally.signalsTotal}, hold ${tally.holdRuns}/${tally.runs}, calls ${tally.calls}/${tally.agentPulses}`);
    if (out) writeFileSync(out, `${JSON.stringify({ version: "bench-control-arms-v1", arm, node: process.version, scenes: bases.length, runsPerOffset: runs.length, offsets: perOffset.map((o) => o.offset), perOffset, rows })}\n`);
  }
  const sum = (f) => perOffset.reduce((n, o) => n + o[f], 0);
  console.log(`control arm ${arm}: ${bases.length} scenes, ${runs.length} runs, ${offsets.length} seed offset(s)`);
  console.log(`  signals passed: ${sum("signalsPassed")} of ${sum("signalsTotal")}`);
  console.log(`  runs where some agent held (fewer model calls than pulses): ${sum("holdRuns")} of ${sum("runs")}`);
  console.log(`  model calls: ${sum("calls")} of ${sum("agentPulses")} agent-pulses`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
