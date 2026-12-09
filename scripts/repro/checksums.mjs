#!/usr/bin/env node
/** Verifies SHA256SUMS files without GNU coreutils. Usage: node scripts/repro/checksums.mjs <dir>... */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function checkSums(dir) {
  const problems = [];
  for (const line of readFileSync(join(dir, "SHA256SUMS"), "utf8").split("\n").filter((l) => l.trim())) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m) {
      problems.push(`${dir}: malformed SHA256SUMS line ${JSON.stringify(line)}`);
      continue;
    }
    const [, pinned, file] = m;
    let actual;
    try {
      actual = createHash("sha256").update(readFileSync(join(dir, file))).digest("hex");
    } catch (error) {
      problems.push(`${dir}/${file}: unreadable (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    if (actual !== pinned) problems.push(`${dir}/${file}: sha256 ${actual}, pinned ${pinned}`);
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dirs = process.argv.slice(2);
  const problems = dirs.flatMap(checkSums);
  for (const p of problems) console.error(p);
  if (dirs.length === 0 || problems.length > 0) process.exit(1);
  console.log(`checksums ok: ${dirs.join(", ")}`);
}
