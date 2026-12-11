#!/usr/bin/env node
/** Verifies SHA256SUMS files without GNU coreutils. Usage: node scripts/repro/checksums.mjs <dir>... */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

function assertNode22(version = process.version) {
  const match = /^v(\d+)\./.exec(version);
  if (!match || Number(match[1]) !== 22) throw new Error(`perfectman reproduction requires Node 22.x (see .nvmrc); current runtime is ${version}`);
}
assertNode22();

function pathProblems(dir, file) {
  const problems = [];
  if (file.length === 0) problems.push("empty path");
  if (isAbsolute(file) || file.startsWith("/") || file.startsWith("\\") || /^[A-Za-z]:/.test(file)) problems.push("absolute path");
  if (file.includes("\\")) problems.push("backslash path separator");
  if (/[\x00-\x1f\x7f]/.test(file)) problems.push("control character in path");
  const parts = file.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) problems.push("non-canonical or traversing path");
  if (file === "SHA256SUMS") problems.push("checksum manifest cannot pin itself");
  if (problems.length > 0) return problems;

  const root = resolve(dir);
  const target = resolve(root, file);
  if (!target.startsWith(root + sep)) problems.push("path escapes checksum directory");
  return problems;
}

function controlledRegularFileProblems(dir, file) {
  const target = join(dir, file);
  try {
    const st = lstatSync(target);
    if (!st.isFile()) return [`${dir}/${file}: not a regular file`];
    if (st.isSymbolicLink()) return [`${dir}/${file}: symbolic link pinned`];
    // realpath comparison also rejects a symlinked parent when it changes the
    // controlled location, while allowing ordinary nested result paths.
    const realRoot = realpathSync(dir);
    const realTarget = realpathSync(target);
    const lexicalTarget = join(realRoot, ...file.split("/"));
    if (realTarget !== lexicalTarget) return [`${dir}/${file}: path does not resolve inside the checksum directory as written`];
    return [];
  } catch (error) {
    return [`${dir}/${file}: unreadable (${error instanceof Error ? error.message : String(error)})`];
  }
}

export function checkSums(dir) {
  const problems = [];
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return [`${dir}: checksum root is not a controlled regular directory`];
  } catch (error) {
    return [`${dir}: checksum root unreadable (${error instanceof Error ? error.message : String(error)})`];
  }
  const manifest = join(dir, "SHA256SUMS");
  let text;
  try {
    const st = lstatSync(manifest);
    if (!st.isFile() || st.isSymbolicLink()) {
      problems.push(`${dir}/SHA256SUMS: manifest is not a controlled regular file`);
      return problems;
    }
    text = readFileSync(manifest, "utf8");
  } catch (error) {
    return [`${dir}/SHA256SUMS: unreadable (${error instanceof Error ? error.message : String(error)})`];
  }
  if (!text.endsWith("\n") || text.endsWith("\n\n")) problems.push(`${dir}/SHA256SUMS: malformed final newline`);
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  const seen = new Set();
  lines.forEach((line, index) => {
    const label = `${dir}/SHA256SUMS:${index + 1}`;
    const m = /^([0-9a-f]{64}) ([ *])([^\n]+)$/.exec(line);
    if (!m) {
      problems.push(`${label}: malformed SHA256SUMS line ${JSON.stringify(line)}`);
      return;
    }
    const [, pinned, , file] = m;
    for (const problem of pathProblems(dir, file)) problems.push(`${label}: ${problem} in ${JSON.stringify(file)}`);
    if (seen.has(file)) problems.push(`${label}: duplicate pinned path ${JSON.stringify(file)}`);
    seen.add(file);
    if (problems.some((p) => p.startsWith(label))) return;
    for (const problem of controlledRegularFileProblems(dir, file)) {
      problems.push(problem);
      return;
    }
    const actual = createHash("sha256").update(readFileSync(join(dir, file))).digest("hex");
    if (actual !== pinned) problems.push(`${dir}/${file}: sha256 ${actual}, pinned ${pinned}`);
  });
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dirs = process.argv.slice(2);
  const problems = dirs.flatMap(checkSums);
  for (const p of problems) console.error(p);
  if (dirs.length === 0 || problems.length > 0) process.exit(1);
  console.log(`checksums ok: ${dirs.join(", ")}`);
}
