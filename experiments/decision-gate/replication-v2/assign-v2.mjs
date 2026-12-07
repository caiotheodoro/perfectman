#!/usr/bin/env node
/** Build the frozen joint-sequence random assignment from experiment-6 mock reference rows. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fnv, mulberry32, jointLookup } from "./arms-v2.mjs";
import { parseRowsJsonl } from "../sampled/analyze-sampled.mjs";

export const ASSIGNMENT_SEED = "exp6-joint-assignment:v1";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const keyOf = (role, scene, rep) => `${role}|${scene}|${rep}`;

function permute(xs, seed) {
  const rnd = mulberry32(fnv(seed));
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function buildAssignment(referenceRows, selection) {
  if (referenceRows.length !== 72) throw new Error(`joint assignment needs exactly 72 reference rows, got ${referenceRows.length}`);
  const scenes = new Map(selection.selectedScenes.map((s) => [s.id, s]));
  const jointSequences = [];
  const margins = [];
  for (const role of ["holder", "speaker"]) for (const dose of selection.doses) {
    const cells = [];
    for (const meta of selection.selectedScenes.filter((s) => s.dose === dose)) for (const rep of [0, 1, 2]) {
      const row = referenceRows.find((r) => r.arm === "engine-writer-knockout" && r.scene === meta.id && r.rep === rep);
      if (!row) throw new Error(`missing reference row ${meta.id}/${rep}`);
      const sequence = [0, 1, 2].map((pulse) => {
        const t = row.decisionTrace.find((x) => x.role === role && x.pulseIndex === pulse);
        if (!t) throw new Error(`reference row ${meta.id}/${rep} lacks ${role}/${pulse}`);
        return t.engineNeedsLLM === 1;
      });
      cells.push({ role, dose, scene: meta.id, rep, sequence });
    }
    if (cells.length !== 24) throw new Error(`role/dose group has ${cells.length} cells, not 24`);
    const vectors = permute(cells.map((c) => c.sequence), `${ASSIGNMENT_SEED}|${role}|${dose}`);
    cells.forEach((cell, i) => jointSequences.push({ role, dose, scene: cell.scene, rep: cell.rep, sequence: vectors[i] }));
  }
  for (const role of ["holder", "speaker"]) for (let pulse = 0; pulse < 3; pulse++) {
    const referenceConsults = referenceRows.reduce((n, r) => n + r.decisionTrace.filter((t) => t.role === role && t.pulseIndex === pulse && t.engineNeedsLLM === 1).length, 0);
    const assignedConsults = jointSequences.filter((c) => c.role === role && c.sequence[pulse]).length;
    margins.push({ role, pulse, referenceConsults, assignedConsults, exact: referenceConsults === assignedConsults });
  }
  return {
    seed: ASSIGNMENT_SEED,
    rule: "within each role x dose group, seeded Fisher-Yates permutation of the 24 length-three engineNeedsLLM joint sequences across scene x replicate cells",
    referenceRule: "engine-writer-knockout scripted mock rows; assignment inputs and regression pins only, never live evidence",
    referenceRowsSha256: sha256(referenceRows.map((r) => JSON.stringify(r)).join("\n")),
    margins,
    jointSequences: jointSequences.sort((a, b) => keyOf(a.role, a.scene, a.rep).localeCompare(keyOf(b.role, b.scene, b.rep))),
  };
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const args = process.argv.slice(2);
  const get = (k) => args.includes(k) ? args[args.indexOf(k) + 1] : null;
  const rows = parseRowsJsonl(readFileSync(get("--reference"), "utf8")).rows;
  const selection = JSON.parse(readFileSync(get("--selection"), "utf8"));
  const out = buildAssignment(rows, selection);
  const text = JSON.stringify(out, null, 1) + "\n";
  if (get("--out")) writeFileSync(get("--out"), text);
  else process.stdout.write(text);
}
