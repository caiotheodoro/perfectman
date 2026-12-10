#!/usr/bin/env node
/**
 * Writes pilot/SHA256SUMS for exactly the quarantined pilot artifact names.
 * This reads bytes only to hash them; it never parses, prints, or summarizes
 * prompts, completions, rows, or outcomes.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PILOT_PINNED_ARTIFACTS = Object.freeze([
  "operational-summary.json",
  ...["qwen15", "llama1b"].flatMap((model) => [
    `pilot-live-${model}/rows.jsonl`,
    `pilot-live-${model}/row-journal.jsonl`,
    `pilot-live-${model}/calls-${model}.jsonl`,
    `pilot-live-${model}/sessions-${model}.jsonl`,
    `pilot-live-${model}/server-${model}.log`,
    `pilot-live-${model}/runtime.txt`,
    `pilot-live-${model}/live-envelope.json`,
    `pilot-live-${model}/shared-host-preflight.json`,
  ]),
]);

export function pinPilotArtifacts(pilotDir) {
  const missing = PILOT_PINNED_ARTIFACTS.filter((rel) => !existsSync(join(pilotDir, rel)));
  if (missing.length > 0) throw new Error(`cannot pin incomplete pilot artifact set; missing ${missing.length} artifact(s)`);
  const lines = PILOT_PINNED_ARTIFACTS.map((rel) => `${createHash("sha256").update(readFileSync(join(pilotDir, rel))).digest("hex")}  ${rel}`);
  writeFileSync(join(pilotDir, "SHA256SUMS"), lines.join("\n") + "\n");
  return lines.length;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const index = process.argv.indexOf("--pilot-dir");
    if (index < 0 || !process.argv[index + 1]) throw new Error("usage: pin-pilot-artifacts.mjs --pilot-dir experiments/decision-gate/replication/pilot");
    const count = pinPilotArtifacts(resolve(process.argv[index + 1]));
    console.error(`pilot artifact pins written for ${count} exact opaque artifacts`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
