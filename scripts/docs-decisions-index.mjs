#!/usr/bin/env node
/** Generates the dated decision index in docs/DECISIONS.md. Usage: docs-decisions-index.mjs [--check] */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const START = "<!-- generated:start -->";
const END = "<!-- generated:end -->";
const read = (p) => readFileSync(p, "utf8");
const esc = (s) => s.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
/** Markdown copied out of an ADR keeps its links resolvable from docs/DECISIONS.md. */
function rebaseLinks(text, fromDir, toDir) {
  return text.replace(/\[([^\]]+)\]\(([^)\s]+)([^)]*)\)/g, (m, label, target, rest) => {
    if (/^(?:[a-z]+:|#)/i.test(target)) return m;
    const [path, hash] = target.split("#", 2);
    const rebased = posix.relative(toDir, posix.normalize(posix.join(fromDir, path))) || posix.basename(path);
    return `[${label}](${rebased}${hash ? `#${hash}` : ""}${rest})`;
  });
}

function experimentEntries(path = "experiments/decision-gate/DECISIONS.md") {
  const text = read(path);
  return [...text.matchAll(/^## (\d{4}-\d{2}-\d{2}): (.+)$/gm)].map((m) => ({
    date: m[1],
    decision: m[2],
    where: path,
    kind: "experiment",
    status: "dated entry",
  }));
}

function adrEntries() {
  const files = readdirSync("docs/adr").filter((f) => /^\d{4}-.+\.md$/.test(f)).sort();
  return files.map((file) => {
    const text = read(join("docs/adr", file));
    const title = /^# ADR-\d+: (.+)$/m.exec(text)?.[1] ?? file.replace(/\.md$/, "");
    const statusLine = /^\*\*Status\*\*: (.+)$/m.exec(text)?.[1] ?? "present in tree, status unknown";
    const date = /(\d{4}-\d{2}-\d{2})/.exec(statusLine)?.[1] ?? "undated";
    return {
      date,
      decision: title,
      where: `docs/adr/${file}`,
      kind: "ADR",
      status: rebaseLinks(statusLine, "docs/adr", "docs"),
    };
  });
}

function researchEntries() {
  const text = read("docs/research/log.md");
  return [...text.matchAll(/^## \[(\d{4}-\d{2}-\d{2})\] ([^\n]+)$/gm)].map((m) => ({
    date: m[1],
    decision: m[2],
    where: "docs/research/log.md",
    kind: "research run",
    status: "logged",
  }));
}

export function decisionEntries() {
  return [...experimentEntries(), ...adrEntries(), ...researchEntries()].sort((a, b) => `${a.date}|${a.kind}|${a.where}|${a.decision}`.localeCompare(`${b.date}|${b.kind}|${b.where}|${b.decision}`));
}

export function generatedTable() {
  const rows = decisionEntries().map((e) => `| ${e.date} | ${esc(e.decision)} | ${e.where} | ${e.kind} | ${esc(e.status)} |`);
  return ["| Date | Decision | Where | Kind | Status |", "|---|---|---|---|---|", ...rows].join("\n");
}

export function renderIndex(existing) {
  const start = existing.indexOf(START);
  const end = existing.indexOf(END);
  if (start < 0 || end < 0 || end < start) throw new Error("docs/DECISIONS.md is missing generated:start/end markers");
  return `${existing.slice(0, start + START.length)}\n${generatedTable()}\n${existing.slice(end)}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const path = "docs/DECISIONS.md";
  const next = renderIndex(read(path));
  if (process.argv.includes("--check")) {
    if (next !== read(path)) {
      console.error("docs/DECISIONS.md generated index is stale; run node scripts/docs-decisions-index.mjs");
      process.exit(1);
    }
    console.log("docs/DECISIONS.md generated index is current");
  } else writeFileSync(path, next);
}
