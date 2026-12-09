#!/usr/bin/env node
/** Every number in the bound docs is bound to a JSON field or allowlisted. Usage: check-readme-numbers.mjs [--root dir] */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const NUM = /(?<![\w.#/-])\d+(?:,\d{3})*(?:\.\d+)?%?/g;
const get = (obj, path) => path.match(/[^.[\]]+/g).reduce((o, k) => o?.[k], obj);
const blank = (m) => " ".repeat(m.length);

/** Strips fenced blocks, inline code, link targets and HTML tags; keeps line/column shape of prose. */
export function proseLines(text) {
  let fenced = false;
  return text.split("\n").map((line) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return ""; }
    if (fenced) return "";
    return line
      .replace(/`([^`]*)`/g, (_m, code) => String(code).replace(/[0-9]/g, " "))
      .replace(/\]\([^)]*\)/g, blank)
      .replace(/<[^>]*>/g, blank);
  });
}

export function checkNumbers(root = ".") {
  const manifest = JSON.parse(readFileSync(join(root, "scripts/ci/readme-numbers.json"), "utf8"));
  const problems = [];
  for (const file of manifest.files) {
    const lines = proseLines(readFileSync(join(root, file), "utf8"));
    const bound = manifest.bindings.filter((b) => b.file === file);
    lines.forEach((line, i) => {
      for (const m of line.matchAll(NUM)) {
        const token = m[0];
        const b = bound.find((x) => line.includes(x.near) && m.index >= line.indexOf(x.near) && m.index < line.indexOf(x.near) + x.near.length);
        if (b) continue;
        const ok = manifest.allow.some((a) => {
          if (a.file && a.file !== file) return false;
          if (a.line !== undefined && a.line !== i + 1) return false;
          if (a.literal) return a.literal === token && line.includes(a.near ?? token);
          if (a.token) return a.token === token && (!a.near || line.includes(a.near));
          return new RegExp(a.pattern).test(line.slice(m.index));
        });
        if (!ok) problems.push(`${file}:${i + 1}: unbound number ${token}`);
      }
    });
    for (const b of bound) {
      const line = lines.find((l) => l.includes(b.near));
      if (!line) { problems.push(`${file}: bound text not found: ${b.near}`); continue; }
      const tokens = [...b.near.matchAll(NUM)].map((m) => Number(m[0].replace(/[,%]/g, "")));
      b.values.forEach((v, k) => {
        const actual = get(JSON.parse(readFileSync(join(root, v.source), "utf8")), v.path);
        if (typeof actual !== "number" || !Number.isFinite(actual)) {
          problems.push(`${file}: "${b.near}" source ${v.source} ${v.path} is not a finite number`);
          return;
        }
        const scaled = actual * (v.scale ?? b.scale ?? 1);
        const expected = b.round === undefined ? scaled : Number(scaled.toFixed(b.round));
        if (tokens[k] !== expected) problems.push(`${file}: "${b.near}" says ${tokens[k]}, ${v.source} ${v.path} is ${actual}`);
      });
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const i = process.argv.indexOf("--root");
  const problems = checkNumbers(i === -1 ? "." : process.argv[i + 1]);
  for (const p of problems) console.error(p);
  process.exit(problems.length ? 1 : 0);
}
