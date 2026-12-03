#!/usr/bin/env node
/**
 * Adds up what the runs cost, from the files the runs wrote: results/effort.json.
 * Usage: node experiments/decision-gate/effort.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const R = join(dirname(fileURLToPath(import.meta.url)), "results");
const lines = (name) => (existsSync(join(R, name)) ? readFileSync(join(R, name), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
const sum = (xs, k) => xs.reduce((a, x) => a + k(x), 0);

const mock = lines("mock-rows.jsonl");
const liveRows = [...lines("live-rows-a.jsonl"), ...lines("live-rows-b.jsonl")];
const calls = [...lines("live-calls-a.jsonl"), ...lines("live-calls-b.jsonl")];
const ok = calls.filter((c) => !c.error);
const brokenPipes = ["live-server-a.log", "live-server-b.log"].reduce((n, name) => n + (existsSync(join(R, name)) ? (readFileSync(join(R, name), "utf8").match(/^BrokenPipeError/gm) ?? []).length : 0), 0);
const out = {
  "Mock runs": mock.length,
  "Mock harness CPU seconds": sum(mock, (r) => r.harnessCpuSeconds),
  "Live runs": liveRows.length,
  "Live model calls": calls.length,
  "Live model calls with a server-side error": calls.length - ok.length,
  // The server finished the completion and its write failed: the client had given up. Counted from the server's stderr.
  "Live completions the client had stopped waiting for": brokenPipes,
  "Live prompt tokens": sum(ok, (c) => c.usage.prompt_tokens),
  "Live completion tokens": sum(ok, (c) => c.usage.completion_tokens),
  "Live model CPU seconds": sum(ok, (c) => c.cpu_s),
  "Live model wall seconds (two servers, summed)": sum(ok, (c) => c.wall_s),
  "Live harness CPU seconds": sum(liveRows, (r) => r.harnessCpuSeconds),
  "Median 1-minute load during live calls": ok.length ? ok.map((c) => c.loadavg_1m).sort((a, b) => a - b)[Math.floor(ok.length / 2)] : 0,
  "GPU seconds": 0,
  "USD": 0,
};
writeFileSync(join(R, "effort.json"), JSON.stringify(out, null, 2) + "\n");
console.log(out);
