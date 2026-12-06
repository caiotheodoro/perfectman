#!/usr/bin/env node
/** Structural pre-outcome and deterministic-floor checks for experiment 5. It never infers a causal verdict. */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const need = (p) => { if (!existsSync(p)) throw new Error(`missing ${p}`); };
for (const p of ["PRE-REGISTRATION.md", "persona-manifest.json", "scene-manifest.json", "order-manifest.json", "plan-live.json", "power.json", "arms-veto.mjs", "run-veto.mjs", "analyze-veto.mjs", "report-veto.mjs"]) need(new URL(`./${p}`, import.meta.url).pathname);
const personas = JSON.parse(readFileSync(new URL("./persona-manifest.json", import.meta.url), "utf8"));
if (personas.personas.length !== 68) throw new Error("expected 68 generated personas");
if (personas.realPersonInput !== false) throw new Error("persona manifest must declare no real-person input");
if (new Set(personas.personas.map((p) => p.core.id)).size !== 68) throw new Error("persona ids are not unique");
for (const p of personas.personas) {
  if (p.pack.provenance?.originKind !== "synthetic_original") throw new Error(`non-synthetic provenance for ${p.core.id}`);
  if (p.pack.provenance?.permissions?.mayUseInHumanDeployment !== false) throw new Error(`unsafe deployment permission for ${p.core.id}`);
}
const scenes = JSON.parse(readFileSync(new URL("./scene-manifest.json", import.meta.url), "utf8"));
const infer = scenes.scenes.filter((s) => s.clusterLabel === "inferential");
if (infer.length !== 30) throw new Error("expected 30 inferential clusters");
for (const r of ["anxiety", "exclusion", "anxiety_shame"]) if (infer.filter((s) => s.recipe === r).length !== 10) throw new Error(`expected exactly 10 ${r} inferential clusters`);
for (const s of scenes.scenes) {
  if (!s.sceneHash || !s.sceneOptions?.openingTemplate || !s.sceneOptions?.intensity || !s.personaPackHashes || s.preflight?.status !== "structural-pass") throw new Error(`${s.clusterId}: scene randomization/hash/preflight missing`);
}
const order = JSON.parse(readFileSync(new URL("./order-manifest.json", import.meta.url), "utf8"));
if (order.rows.length !== 60) throw new Error("order manifest must cover 30 clusters x 2 replicates");
for (const r of order.rows) if (!Array.isArray(r.order) || new Set(r.order).size !== 4 || !r.orderHash) throw new Error("bad arm-order row");
const floor = new URL("./floor-valid-writer-rows.jsonl", import.meta.url).pathname;
if (existsSync(floor)) {
  const rows = readFileSync(floor, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  if (rows.length !== 4) throw new Error(`valid floor must contain exactly four rows for one pilot cluster, got ${rows.length}`);
  if (rows.some((r) => r.schema !== "decision-veto-row/v1")) throw new Error("bad row schema");
  for (const r of rows) {
    if (r.holderConsultOpportunities !== 3 || r.speakerConsultOpportunities !== 3 || r.consultOpportunities !== 6) throw new Error(`${r.rowCellId}: consult equality failed`);
    if (!Array.isArray(r.llmCallIds) || r.llmCallIds.length !== 6) throw new Error(`${r.rowCellId}: direct call correlation missing`);
    if (!Array.isArray(r.callMetadata) || r.callMetadata.filter((c) => c.direction === "request").some((c) => c.rowCellId !== r.rowCellId || c.attemptIndex !== 1)) throw new Error(`${r.rowCellId}: first-attempt metadata missing`);
  }
  const engine = rows.find((r) => r.arm === "engine-veto-full");
  const release = rows.find((r) => r.arm === "release-full");
  if (!engine || !release) throw new Error("missing floor arms");
  if (engine.vetoedConsults <= 0) throw new Error("vacuous floor: engine veto arm observed no vetoed consult");
  if (engine.holderVisibleSpeech !== 0) throw new Error("veto seam leaked outward speech");
  if (release.holderVisibleSpeech <= 0) throw new Error("vacuous floor: release arm did not release valid writer speech");
  for (const r of rows.filter((x) => x.arm !== "engine-veto-full")) if (r.vetoedConsults !== 0 || r.holderVetoedSpeech !== 0 || r.speakerVetoedSpeech !== 0) throw new Error(`${r.rowCellId}: release arm suppressed output`);
  const silencePath = new URL("./floor-silence-writer-rows.jsonl", import.meta.url).pathname;
  if (existsSync(silencePath)) {
    const silence = readFileSync(silencePath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    if (silence.some((r) => r.holderVisibleSpeech !== 0 || r.providerSilence !== 6)) throw new Error("silence floor failed");
  }
}
for (const p of ["floor-valid-writer-journal.jsonl", "floor-silence-writer-journal.jsonl"]) {
  const path = new URL(`./${p}`, import.meta.url).pathname;
  if (!existsSync(path)) continue;
  let prev = "0".repeat(64);
  for (const line of readFileSync(path, "utf8").trim().split("\n").filter(Boolean)) {
    const j = JSON.parse(line);
    if (j.prev !== prev) throw new Error(`${p} hash chain broken`);
    const expect = createHash("sha256").update(JSON.stringify({ seq: j.seq ?? 0, prev, event: j.event })).digest("hex");
    if (j.hash !== expect) throw new Error(`${p} hash mismatch`);
    prev = j.hash;
  }
}
console.log("veto pre-outcome/floor structural checks passed; no causal inference performed");
