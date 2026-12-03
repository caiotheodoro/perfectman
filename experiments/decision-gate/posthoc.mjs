#!/usr/bin/env node
/**
 * Post hoc checks on the live experiment: results/posthoc.json. Nothing here was in the protocol; DECISIONS.md, 2026-12-03, says why
 * each exists. The statistics are `analyze()` from the frozen analyze.mjs with the frozen plan files; this file only chooses the rows.
 *
 *   transport        per server: completions logged, completions whose response the client had stopped waiting for (the server's
 *                    write failed with BrokenPipeError; counted from the server's stderr), calls over the 300 s at which Node's
 *                    built-in fetch gives up, and the rows those calls belong to.
 *   leaveOneSceneOut the registered primary family recomputed 8 times, each time without one scene.
 *   rerun            the registered design run again after the transport was repaired (results/posthoc-rerun/), if present.
 *   repeats          identical requests sent more than once, and how many got a different completion.
 *
 * Usage: node experiments/decision-gate/posthoc.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze } from "./analyze.mjs";

const DIR = dirname(fileURLToPath(import.meta.url));
const R = join(DIR, "results");
const text = (name) => (existsSync(join(R, name)) ? readFileSync(join(R, name), "utf8") : "");
const lines = (name) => text(name).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const json = (name) => JSON.parse(readFileSync(join(DIR, name), "utf8"));

/** Node's built-in fetch fails a request whose headers have not arrived by then. */
export const FETCH_HEADERS_TIMEOUT_S = 300;
export const separated = (r) => r.pHolm < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0);

/** One server's side of a run: its call log and its stderr. */
export function transport(calls, stderr) {
  const walls = calls.filter((c) => !c.error).map((c) => c.wall_s);
  return {
    completionsLogged: calls.length,
    serverSideErrors: calls.filter((c) => c.error).length,
    responsesTheClientDidNotWaitFor: (stderr.match(/^BrokenPipeError/gm) ?? []).length,
    callsOverFetchHeadersTimeout: walls.filter((w) => w > FETCH_HEADERS_TIMEOUT_S).length,
    longestCallSeconds: walls.length ? Math.max(...walls) : 0,
    highestLoad1m: calls.length ? Math.max(...calls.map((c) => c.loadavg_1m ?? 0)) : 0,
  };
}

/**
 * The run a call belongs to: the call's end time falls between that run's start and the next run's start on the same server.
 * A response the client stopped waiting for can finish after the run that asked for it has ended; the three in the registered run
 * do not (the last ended inside the engine run of `v1_mention_ignored`).
 */
export function rowOfCall(rows, call) {
  const sorted = [...rows].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const at = new Date(call.ts * 1000).toISOString();
  let hit = null;
  for (const r of sorted) if (r.startedAt <= at) hit = r;
  return hit ? `${hit.arm}|${hit.scene}` : null;
}

/** Identical request bodies sent more than once to one server, and how many repeats got a different completion from the first. */
export function repeats(calls) {
  const first = new Map();
  let repeated = 0;
  let differing = 0;
  for (const c of calls) {
    const key = JSON.stringify(c.request);
    if (!first.has(key)) first.set(key, c.completion);
    else {
      repeated++;
      if (first.get(key) !== c.completion) differing++;
    }
  }
  return { repeated, differing };
}

const primaryOf = (a) => a.comparisons.map((r) => ({ arm: r.arm, metric: r.metric, scenes: r.scenes, difference: r.difference, ci95: r.ci95, scenesHigher: r.scenesHigher, scenesLower: r.scenesLower, p: r.p, pExact: r.pExact, pHolm: r.pHolm, separated: separated(r) }));

function side(rowFiles, callFiles, stderrFiles) {
  const rows = rowFiles.flatMap(lines);
  const servers = {};
  const slowCalls = [];
  callFiles.forEach((f, i) => {
    const calls = lines(f);
    const name = "ab"[i];
    servers[name] = { ...transport(calls, text(stderrFiles[i])), ...repeats(calls) };
    const own = lines(rowFiles[i]);
    calls.forEach((c, index) => {
      if (!c.error && c.wall_s > 250) {
        let intent = "unparseable";
        try {
          const parsed = JSON.parse(c.completion);
          intent = `${parsed.intentType}${parsed.visibleContent ? " with visibleContent" : ""}`;
        } catch {}
        slowCalls.push({ server: name, index, endedAt: new Date(c.ts * 1000).toISOString(), wallSeconds: c.wall_s, load1m: c.loadavg_1m, row: rowOfCall(own, c), completion: intent });
      }
    });
  });
  return { rows, servers, slowCalls };
}

function main() {
  const plan = json("plan-live.json");
  const reg = side(["live-rows-a.jsonl", "live-rows-b.jsonl"], ["live-calls-a.jsonl", "live-calls-b.jsonl"], ["live-server-a.log", "live-server-b.log"]);
  const scenes = [...new Set(reg.rows.map((r) => r.scene))].sort();
  const out = {
    note: "Post hoc. Not in PRE-REGISTRATION.md. See DECISIONS.md, 2026-12-03.",
    registered: { servers: reg.servers, callsOver250s: reg.slowCalls },
    leaveOneSceneOut: scenes.map((dropped) => ({ dropped, comparisons: primaryOf(analyze(reg.rows.filter((r) => r.scene !== dropped), plan)) })),
  };
  const cell = (rows, arm, scene) => {
    const r = rows.find((x) => x.arm === arm && x.scene === scene);
    return r ? { calls: r.calls, speech: r.speech, fallbacks: r.fallbacks, agentPulses: r.agentPulses } : null;
  };
  if (existsSync(join(R, "posthoc-rerun/rows-a.jsonl"))) {
    const re = side(["posthoc-rerun/rows-a.jsonl", "posthoc-rerun/rows-b.jsonl"], ["posthoc-rerun/calls-a.jsonl", "posthoc-rerun/calls-b.jsonl"], ["posthoc-rerun/server-a.stderr.log", "posthoc-rerun/server-b.stderr.log"]);
    const arms = [...new Set(reg.rows.map((r) => r.arm))];
    const ok = (c) => !c.error;
    const calls = ["posthoc-rerun/calls-a.jsonl", "posthoc-rerun/calls-b.jsonl"].flatMap(lines);
    const sum = (xs, k) => xs.reduce((a, x) => a + k(x), 0);
    out.rerun = {
      servers: re.servers,
      callsOver250s: re.slowCalls,
      analysis: analyze(re.rows, plan),
      secondary: analyze(re.rows, json("plan-live-secondary.json")),
      byScene: scenes.map((scene) => ({ scene, arms: Object.fromEntries(arms.map((arm) => [arm, { registered: cell(reg.rows, arm, scene), rerun: cell(re.rows, arm, scene) }])) })),
      rowsDifferingFromRegistered: re.rows.filter((r) => {
        const o = cell(reg.rows, r.arm, r.scene);
        return !o || o.calls !== r.calls || o.speech !== r.speech || o.fallbacks !== r.fallbacks;
      }).length,
      effort: {
        "Runs": re.rows.length,
        "Model calls": calls.length,
        "Model calls with a server-side error": calls.length - calls.filter(ok).length,
        "Prompt tokens": sum(calls.filter(ok), (c) => c.usage.prompt_tokens),
        "Completion tokens": sum(calls.filter(ok), (c) => c.usage.completion_tokens),
        "Model CPU seconds": sum(calls.filter(ok), (c) => c.cpu_s),
        "Model wall seconds (two servers, summed)": sum(calls.filter(ok), (c) => c.wall_s),
        "Harness CPU seconds": sum(re.rows, (r) => r.harnessCpuSeconds),
        "First run started": re.rows.map((r) => r.startedAt).sort()[0],
        "GPU seconds": 0,
        "USD": 0,
      },
    };
  }
  writeFileSync(join(R, "posthoc.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify({ registered: out.registered, leaveOneSceneOut: out.leaveOneSceneOut.map((l) => ({ dropped: l.dropped, ...l.comparisons[0] })) }, null, 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
