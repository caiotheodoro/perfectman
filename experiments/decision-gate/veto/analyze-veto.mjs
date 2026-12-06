#!/usr/bin/env node
/** Pre-registered analysis shell. It refuses partial inputs and never emits a verdict before exactly 240 rows/model. */
import { readFileSync, existsSync } from "node:fs";
export function analyzeRows(rows) {
  const models = [...new Set(rows.map((r) => r.model))];
  for (const m of models) {
    const n = rows.filter((r) => r.model === m && r.clusterLabel !== "pilot").length;
    if (n !== 240) return { status: "registered-live-result-unavailable", reason: `model ${m} has ${n}/240 inferential rows`, verdict: null };
  }
  return { status: "analysis-not-run-in-round17", verdict: null };
}
if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const path = process.argv[process.argv.indexOf("--rows") + 1];
  const rows = path && existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  console.log(JSON.stringify(analyzeRows(rows), null, 1));
}
