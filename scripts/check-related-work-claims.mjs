#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
const files = ["README.md", "docs/related-work.md"].filter(existsSync);
const banned = [/first ever/i, /unprecedented/i, /proven human[- ]like/i, /validated personas/i, /state-of-the-art/i];
let bad = false;
for (const f of files) for (const [i, line] of readFileSync(f, "utf8").split("\n").entries()) {
  for (const re of banned) if (re.test(line)) { console.error(`${f}:${i + 1}: unqualified claim phrase ${re}`); bad = true; }
}
const matrixPath = "docs/research/related-work/claim-matrix.json";
if (!existsSync(matrixPath)) { console.error("missing claim matrix"); process.exit(1); }
const matrix = JSON.parse(readFileSync(matrixPath, "utf8"));
const doc = readFileSync("docs/related-work.md", "utf8");
const tableRows = doc.split("\n").filter((l) => l.startsWith("| [") || /^\| [A-Z][^|]+\| \d{4} \|/.test(l));
if (!Array.isArray(matrix.rows) || matrix.rows.length < tableRows.length) {
  console.error(`claim matrix has ${matrix.rows?.length ?? 0} rows for ${tableRows.length} related-work table rows`); bad = true;
}
for (const [i, row] of (matrix.rows ?? []).entries()) {
  for (const key of ["title", "year", "url", "verificationDepth", "supports", "doesNotSupport"]) {
    if (row[key] === undefined) { console.error(`claim matrix row ${i} missing ${key}`); bad = true; }
  }
  if (!/^https:\/\//.test(row.url ?? "")) { console.error(`claim matrix row ${row.title}: missing primary-source https URL`); bad = true; }
  if (!["high", "medium", "low"].includes(row.verificationDepth)) { console.error(`claim matrix row ${row.title}: verificationDepth must be high/medium/low`); bad = true; }
  if (!Array.isArray(row.supports) || row.supports.length === 0 || !Array.isArray(row.doesNotSupport) || row.doesNotSupport.length === 0) {
    console.error(`claim matrix row ${row.title}: support/non-support scopes must be non-empty`); bad = true;
  }
  if ((row.supports ?? []).some((s) => typeof s !== "string" || s.length < 12) || (row.doesNotSupport ?? []).some((s) => typeof s !== "string" || s.length < 12)) {
    console.error(`claim matrix row ${row.title}: support scopes must be explicit bounded phrases`); bad = true;
  }
  if (!doc.includes(row.url)) { console.error(`claim matrix row ${row.title}: URL is not linked in docs/related-work.md`); bad = true; }
}
// Negative entries are scope exclusions, not claims that a source affirmatively
// proves a negative. The checker therefore rejects matrix rows that pretend a
// source validates Perfectman or establishes universal novelty.
for (const row of matrix.rows ?? []) {
  if ((row.supports ?? []).some((s) => /validat|correct|human-like|novel/i.test(s))) {
    console.error(`claim matrix row ${row.title}: support scope overclaims validation/correctness/novelty`); bad = true;
  }
}
for (const line of tableRows) {
  const first = line.split("|")[1] ?? "";
  const hasLink = /\[[^\]]+\]\(https:\/\/[^)]+\)/.test(first);
  if (!hasLink) { console.error(`related-work table row lacks linked primary source: ${first.trim()}`); bad = true; }
}
if ((matrix.rows ?? []).length !== 16) { console.error(`claim matrix must cover all 16 current rows, got ${(matrix.rows ?? []).length}`); bad = true; }
if (bad) process.exit(1);
console.log("related-work claim lint passed: 16 linked rows covered by scoped claim matrix");
