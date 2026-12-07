#!/usr/bin/env node
/** Freeze the experiment-5 consult-matched pseudorandom assignment from the registered mock reference. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fnv } from "./arms-replication.mjs";

const args = Object.create(null);
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith("--")) args[process.argv[i]] = process.argv[++i];
}
for (const k of ["--reference", "--selection", "--out"]) {
  if (!args[k]) {
    console.error("usage: assign-consults.mjs --reference reference-engine-mock-rows.jsonl --selection selection.json --out consult-assignment.json");
    process.exit(2);
  }
}
const referenceBytes = readFileSync(args["--reference"]);
const rows = referenceBytes.toString("utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const selection = JSON.parse(readFileSync(args["--selection"], "utf8"));
const sceneIds = selection.selectedScenes.map((s) => s.id).sort();
if (rows.length !== 72) throw new Error(`reference has ${rows.length} rows, not exactly 24 scenes x 3 replicates = 72`);
const expected = new Set();
for (const scene of sceneIds) for (const rep of [0, 1, 2]) expected.add(`${scene}|${rep}`);
const seen = new Set();
for (const r of rows) {
  if (r.arm !== "engine" || r.mode !== "mock") throw new Error("reference rows must be exactly mock engine rows");
  const key = `${r.scene}|${r.rep}`;
  if (!expected.has(key) || seen.has(key)) throw new Error(`reference row coverage is malformed at ${key}`);
  seen.add(key);
  if (!Array.isArray(r.decisionTrace) || r.decisionTrace.length !== 6) throw new Error(`reference row ${key} does not carry exactly 6 decision-trace entries`);
}
if (seen.size !== 72) throw new Error(`reference covers ${seen.size} cells, not 72`);

const cells = [];
const margins = [];
for (const role of ["holder", "speaker"]) for (let pulse = 0; pulse < 3; pulse++) {
  let count = 0;
  for (const r of rows) {
    const entries = r.decisionTrace.filter((t) => t.role === role && t.pulseIndex === pulse);
    if (entries.length !== 1) throw new Error(`reference row ${r.scene}|${r.rep} role ${role} pulse ${pulse} has ${entries.length} trace entries`);
    count += entries[0].engineNeedsLLM;
  }
  const ranked = [];
  for (const scene of sceneIds) for (const rep of [0, 1, 2]) {
    ranked.push({ scene, rep, rank: fnv(`exp5-consult-assignment:v1|${role}|${pulse}|${scene}|${rep}`) });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.scene.localeCompare(b.scene) || a.rep - b.rep);
  const chosen = new Set(ranked.slice(0, count).map((x) => `${x.scene}|${x.rep}`));
  for (const scene of sceneIds) for (const rep of [0, 1, 2]) cells.push({ role, pulse, scene, rep, consult: chosen.has(`${scene}|${rep}`) });
  margins.push({ role, pulse, referenceConsults: count, referenceCells: 72, referenceRate: count / 72 });
}

const doc = {
  seed: "exp5-consult-assignment:v1",
  rule: "for each role x pulse, exactly as many pseudorandomly ranked scene x replicate cells consult as the mock-reference engine rows consult on that margin",
  referenceRowsSha256: createHash("sha256").update(referenceBytes).digest("hex"),
  margins,
  cells,
};
writeFileSync(args["--out"], JSON.stringify(doc, null, 1) + "\n");
console.log(`consult assignment written: ${cells.filter((c) => c.consult).length} consult cells of ${cells.length}`);
