#!/usr/bin/env node
/**
 * Validates a portable live-measurement evidence bundle against the exact
 * row/call binding contract. This checker reads artifacts only; it never starts
 * a server, never calls a model, and never treats wall-clock time as linkage.
 *
 * Usage:
 *   node scripts/ci/check-live-envelope.mjs --envelope live-envelope.json \
 *     --rows rows.jsonl[,more-rows.jsonl] --calls calls.jsonl[,more.jsonl] \
 *     --sessions sessions.jsonl[,more.jsonl]
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readJsonLines, validateLiveEvidence } from "../../experiments/measurement-runtime/envelope.mjs";
import { parseStrictJson } from "../../experiments/measurement-runtime/strict-json.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected positional argument ${argv[i]}`);
    out[argv[i]] = argv[++i];
  }
  for (const required of ["--envelope", "--rows", "--calls", "--sessions"]) {
    if (!out[required]) throw new Error(`missing ${required}`);
  }
  return out;
}

function paths(value) {
  return value.split(",").filter(Boolean).map((path) => resolve(process.cwd(), path));
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const problems = [];
  let envelope;
  try {
    envelope = parseStrictJson(readFileSync(resolve(process.cwd(), args["--envelope"]), "utf8"), { label: "measurement envelope" });
  } catch (err) {
    console.error(`envelope is not parseable JSON: ${err.message}`);
    process.exit(1);
  }
  const rows = [];
  const calls = [];
  const sessions = [];
  const readArtifact = (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      problems.push(`${path}: artifact cannot be read: ${err.message}`);
      return "";
    }
  };
  for (const path of paths(args["--rows"])) rows.push(...readJsonLines(readArtifact(path), path, problems));
  for (const path of paths(args["--calls"])) calls.push(...readJsonLines(readArtifact(path), path, problems));
  for (const path of paths(args["--sessions"])) sessions.push(...readJsonLines(readArtifact(path), path, problems));
  problems.push(...validateLiveEvidence({ envelope, rows, calls, sessions }));
  if (problems.length > 0) {
    console.error(`live evidence envelope invalid (${problems.length} problem${problems.length === 1 ? "" : "s"}):`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`live evidence envelope valid: ${rows.length} rows, ${calls.length} exact bound calls, ${sessions.length} session records`);
}

main();
