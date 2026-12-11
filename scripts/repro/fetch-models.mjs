#!/usr/bin/env node
/** Fetches registered GGUF files into a cache folder and verifies them. Usage: fetch-models.mjs [--cache dir] [model...] */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { parseStrictJson } from "../../experiments/measurement-runtime/strict-json.mjs";

export const MODELS = parseStrictJson(readFileSync(new URL("./models.json", import.meta.url), "utf8"), { label: "scripts/repro/models.json" });
export const urlOf = (m) => `https://huggingface.co/${m.repo}/resolve/${m.revision}/${m.file}`;

export async function sha256File(path) {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

function quarantineMismatch(path) {
  const quarantined = `${path}.quarantined-${Date.now()}`;
  renameSync(path, quarantined);
  return quarantined;
}

async function verifyModelFile(path, m) {
  const bytes = statSync(path).size;
  const sha = await sha256File(path);
  if (bytes !== m.bytes || sha !== m.sha256) {
    const quarantined = quarantineMismatch(path);
    throw new Error(`${path}: ${bytes} bytes sha256 ${sha}; registered ${m.bytes} bytes sha256 ${m.sha256}; mismatch quarantined at ${quarantined}`);
  }
}

export async function ensureModel(key, cache = process.env.PERFECTMAN_MODEL_CACHE ?? join(homedir(), ".cache", "perfectman", "gguf"), fetchImpl = fetch) {
  const m = MODELS[key];
  if (!m) throw new Error(`unknown registered model ${key}`);
  mkdirSync(cache, { recursive: true });
  const dest = join(cache, m.file);
  let fetchMetadata = { cacheHit: true, httpStatus: null, finalUrlClass: "cache", tokenUsed: false, fetchedAt: null, licence: m.licence };
  if (!existsSync(dest)) {
    const headers = process.env.HF_TOKEN ? { authorization: `Bearer ${process.env.HF_TOKEN}` } : {};
    const res = await fetchImpl(urlOf(m), { headers, redirect: "follow" });
    if (!res.ok) throw new Error(`${urlOf(m)}: HTTP ${res.status}; if the repo is gated, accept its licence and set HF_TOKEN`);
    fetchMetadata = { cacheHit: false, httpStatus: res.status, finalUrlClass: new URL(res.url || urlOf(m)).origin, tokenUsed: Boolean(process.env.HF_TOKEN), fetchedAt: new Date().toISOString(), licence: m.licence };
    try {
      await pipeline(Readable.fromWeb(res.body), createWriteStream(`${dest}.part`));
      // Verify the temporary byte stream before the atomic final rename. A
      // mismatch never occupies the servable cache path.
      await verifyModelFile(`${dest}.part`, m);
      renameSync(`${dest}.part`, dest);
    } catch (error) {
      rmSync(`${dest}.part`, { force: true });
      throw error;
    }
  }
  await verifyModelFile(dest, m);
  return { ...m, path: dest, fetch: fetchMetadata };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  let cache;
  const keys = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cache" && i + 1 < args.length) cache = args[++i];
    else keys.push(args[i]);
  }
  try {
    for (const key of keys.length ? keys : Object.keys(MODELS)) {
      const model = await ensureModel(key, cache);
      console.log(`${key}: ${model.path}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
