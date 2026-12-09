#!/usr/bin/env node
/** sha256 of each bench report with clock fields removed. Usage: bench-fingerprint.mjs out/behavior.json ... */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const strip = (v) => (Array.isArray(v) ? v.map(strip) : v && typeof v === "object"
  ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "generatedAt").sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, strip(x)]))
  : v);
for (const f of process.argv.slice(2)) {
  console.log(`${createHash("sha256").update(JSON.stringify(strip(JSON.parse(readFileSync(f, "utf8"))))).digest("hex")}  ${f}`);
}
