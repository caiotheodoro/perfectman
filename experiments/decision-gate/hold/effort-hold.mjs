#!/usr/bin/env node
/**
 * Effort and validity record of experiment 3, from the rows and the servers' logs. Observed numbers only.
 * Usage: node experiments/decision-gate/hold/effort-hold.mjs   (writes results/effort.json and results/live-validity.json)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const R = join(dirname(fileURLToPath(import.meta.url)), "results");
const lines = (name) => (existsSync(join(R, name)) ? readFileSync(join(R, name), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
const text = (name) => (existsSync(join(R, name)) ? readFileSync(join(R, name), "utf8") : "");
const sum = (xs, k) => xs.reduce((a, x) => a + (k(x) ?? 0), 0);
const part = (name, rows, calls) => ({
  name,
  runs: rows.length,
  completions: calls.length,
  promptTokens: sum(calls, (c) => c.usage?.prompt_tokens),
  completionTokens: sum(calls, (c) => c.usage?.completion_tokens),
  modelCpuSeconds: sum(calls, (c) => c.cpu_s),
  modelWallSecondsSummedOverServers: sum(calls, (c) => c.wall_s),
  harnessCpuSeconds: sum(rows, (r) => r.harnessCpuSeconds),
});
const kill = existsSync(join(R, "kill-matrix.json")) ? JSON.parse(text("kill-matrix.json")) : null;
const liveRows = lines("live-rows.jsonl");
const perServer = { a: lines("live-calls-a.jsonl"), b: lines("live-calls-b.jsonl") };
const liveCalls = [...perServer.a, ...perServer.b];
const parts = [
  part("mock rows (13 arms, replicates 0 to 2)", lines("mock-rows.jsonl"), []),
  { name: "kill matrix (registry and hold scenes, 10 variants)", runs: kill ? 10 * (kill.registryRuns + 2 * kill.holdScenes * kill.replicates.length) : 0, completions: 0, promptTokens: 0, completionTokens: 0, modelCpuSeconds: 0, modelWallSecondsSummedOverServers: 0, harnessCpuSeconds: kill?.harnessCpuSeconds ?? 0 },
  part("live timing pilot (rejected cell, stopped before a row)", [], lines("pilot/pilot-calls.jsonl")),
  part("live run", liveRows, liveCalls),
];
writeFileSync(join(R, "effort.json"), JSON.stringify({ gpuSeconds: 0, usd: 0, humanLabels: 0, parts }, null, 1) + "\n");

if (liveCalls.length > 0) {
  let repeated = 0;
  let different = 0;
  for (const calls of Object.values(perServer)) {
    const seen = new Map();
    for (const c of calls) {
      const key = JSON.stringify(c.request);
      if (seen.has(key)) {
        repeated++;
        if (seen.get(key) !== c.completion) different++;
      } else seen.set(key, c.completion);
    }
  }
  let unparseable = 0;
  let noContent = 0;
  let noOp = 0;
  for (const c of liveCalls) {
    let o;
    try {
      o = JSON.parse(c.completion);
    } catch {
      unparseable++;
      continue;
    }
    if (o.intentType === "no_op") noOp++;
    if ((o.intentType === "send_message" || o.intentType === "reply") && !(typeof o.visibleContent === "string" && o.visibleContent.trim())) noContent++;
  }
  const loads = liveCalls.map((c) => c.loadavg_1m).sort((x, y) => x - y);
  const walls = liveCalls.map((c) => c.wall_s);
  const pipes = (text("live-server-a.log") + text("live-server-b.log")).split("BrokenPipeError").length - 1;
  writeFileSync(
    join(R, "live-validity.json"),
    JSON.stringify({ completions: liveCalls.length, longestCallSeconds: Math.max(...walls), callsOver300s: walls.filter((w) => w > 300).length, callsOver900s: walls.filter((w) => w > 900).length, brokenPipes: pipes, repeatedRequests: repeated, repeatedWithDifferentCompletion: different, speechIntentWithoutContent: noContent, unparseable, noOp, loadMedian: loads[Math.floor(loads.length / 2)], loadMax: loads[loads.length - 1] }, null, 1) + "\n",
  );
}
console.log("wrote results/effort.json" + (liveCalls.length ? " and results/live-validity.json" : ""));
