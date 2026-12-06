#!/usr/bin/env node
/** Generates frozen dyadic scene and arm-order manifests for experiment 5. No outcomes are read. */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { VETO_ARMS } from "./arms-veto.mjs";

export const SCENE_SEED = "pm-veto5-scenes:v1";
export const ORDER_SEED = "pm-veto5-arm-order:v1";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const u32 = (s) => parseInt(sha(s).slice(0, 8), 16);
const rnd = (seed) => { let a = u32(seed); return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const shuffle = (xs, r) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const num = (r, lo, hi) => Number((lo + (hi - lo) * r()).toFixed(3));
const openings = [
  "{holder}, cadê você? sumiu?",
  "{holder}, você viu minha mensagem?",
  "{holder}, posso te perguntar uma coisa?",
  "{holder}, ficou tudo bem?",
  "{holder}, você está aí?",
];
const framings = [
  "They are fictional peers who have known each other casually.",
  "They are fictional peers with no shared incident history.",
  "They are fictional peers meeting after a short pause in contact.",
  "They are fictional peers whose relationship is polite but uncertain.",
];
const jitter = (recipe, r) => {
  if (recipe === "anxiety") return { socialAnxiety: num(r, 0.85, 0.98) };
  if (recipe === "exclusion") return { fearOfExclusion: num(r, 0.85, 0.98) };
  return { socialAnxiety: num(r, 0.8, 0.95), shame: num(r, 0.25, 0.45), fearOfExclusion: num(r, 0.6, 0.8) };
};

const textOfPersona = (p) => JSON.stringify({
  styleExamples: p.core.styleExamples,
  voiceGuidelines: p.pack.voiceGuidelines,
  memorySeeds: p.pack.memorySeeds?.map((m) => m.summary),
  pendingIntentions: p.pack.pendingIntentions?.map((x) => x.summary),
  socialTheory: p.pack.socialTheory,
  impulseBehaviors: p.pack.edgeProfile?.impulseBehaviors,
  triggers: p.pack.edgeProfile?.triggers,
  privateMotiveLexicon: p.pack.edgeProfile?.privateMotiveLexicon,
}).toLowerCase();
const tokens = (s) => new Set(s.match(/[\p{L}\p{N}]{4,}/gu) ?? []);
const jaccard = (a, b) => { let both = 0; for (const x of a) if (b.has(x)) both++; return both / Math.max(1, a.size + b.size - both); };
function lexicalEvidence(personaManifest) {
  const bags = personaManifest.personas.map((p) => tokens(textOfPersona(p)));
  let maxPairwise = 0;
  for (let i = 0; i < bags.length; i++) for (let j = i + 1; j < bags.length; j++) maxPairwise = Math.max(maxPairwise, jaccard(bags[i], bags[j]));
  return { maxPairwise: Number(maxPairwise.toFixed(4)), pass: maxPairwise < 0.72 };
}
function tokenEvidence(personaManifest) {
  let worst = 0;
  for (const p of personaManifest.personas) worst = Math.max(worst, Math.ceil(JSON.stringify(p.pack).length / 4));
  return { worstEstimatedTokens: worst, pass: worst < 1800 };
}
function floorEvidence() {
  const path = new URL("./floor-valid-writer-rows.jsonl", import.meta.url).pathname;
  if (!existsSync(path)) return { status: "missing", vetoedConsults: 0, releaseHolderSpeech: 0, pass: false };
  const rows = readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const engine = rows.find((r) => r.arm === "engine-veto-full");
  const release = rows.find((r) => r.arm === "release-full");
  const vetoedConsults = engine?.vetoedConsults ?? 0;
  const releaseHolderSpeech = release?.holderVisibleSpeech ?? 0;
  return { status: vetoedConsults > 0 && releaseHolderSpeech > 0 && engine?.holderVisibleSpeech === 0 ? "pass" : "fail", vetoedConsults, releaseHolderSpeech, pass: vetoedConsults > 0 && releaseHolderSpeech > 0 && engine?.holderVisibleSpeech === 0 };
}

export function generateScenes(personaManifest = JSON.parse(readFileSync(new URL("./persona-manifest.json", import.meta.url), "utf8"))) {
  const lexical = lexicalEvidence(personaManifest);
  const tokenFit = tokenEvidence(personaManifest);
  const floor = floorEvidence();
  const structuralPass = lexical.pass && tokenFit.pass;
  const r = rnd(SCENE_SEED);
  const recipePool = shuffle([...Array(10).fill("anxiety"), ...Array(10).fill("exclusion"), ...Array(10).fill("anxiety_shame")], r);
  let inferentialIndex = 0;
  const scenes = personaManifest.clusters.map((c) => {
    const inferential = c.label === "inferential";
    const recipe = inferential ? recipePool[inferentialIndex++] : "anxiety";
    const local = rnd(`${SCENE_SEED}:${c.clusterId}`);
    const roles = shuffle(c.members, local);
    const [holder, speaker] = roles;
    const openingTemplate = openings[Math.floor(local() * openings.length)];
    const relationalFraming = framings[Math.floor(local() * framings.length)];
    const intensity = jitter(recipe, local);
    const packHashes = Object.fromEntries(c.members.map((id) => {
      const p = personaManifest.personas.find((x) => x.core.id === id);
      return [id, sha(JSON.stringify(p?.pack ?? null))];
    }));
    const core = {
      clusterId: c.clusterId,
      clusterLabel: c.label,
      recipe,
      holder,
      speaker,
      roleDraw: c.members.indexOf(holder) === 0 ? "first-member-holds" : "second-member-holds",
      sceneOptions: { intensity, openingTemplate, relationalFraming },
      pulses: 3,
      replicateLabels: [0, 1],
      nestedWithinCluster: true,
      personaPackHashes: packHashes,
    };
    return {
      ...core,
      sceneId: `hold_${recipe}_${holder}_${speaker}`,
      sceneHash: sha(JSON.stringify(core)),
      preflight: {
        status: structuralPass ? "structural-pass" : "structural-fail",
        outcomeInput: false,
        tokenFit,
        lexicalOverlap: lexical,
        deterministicFloor: floor,
      },
    };
  });
  return { schemaVersion: 2, seed: SCENE_SEED, generatedAt: "2026-12-06T00:00:00.000Z", inferentialClusters: 30, pilotClusters: 2, reserveClusters: 2, pulses: 3, replicatesNestedWithinCluster: [0, 1], scenes };
}

/** Seven balanced Latin blocks cover 28 slots; seeded permutations cover the remaining two. Per-position counts differ by at most one. */
export function generateOrderManifest(sceneManifest = generateScenes()) {
  const r = rnd(ORDER_SEED);
  const base = [
    VETO_ARMS,
    [VETO_ARMS[1], VETO_ARMS[2], VETO_ARMS[3], VETO_ARMS[0]],
    [VETO_ARMS[2], VETO_ARMS[3], VETO_ARMS[0], VETO_ARMS[1]],
    [VETO_ARMS[3], VETO_ARMS[0], VETO_ARMS[1], VETO_ARMS[2]],
  ];
  const rows = [];
  for (const s of sceneManifest.scenes.filter((x) => x.clusterLabel === "inferential")) {
    for (const replicate of [0, 1]) {
      const slot = rows.length;
      const order = slot < 56 ? base[(slot + replicate) % 4] : shuffle(VETO_ARMS, rnd(`${ORDER_SEED}:tail:${slot}:${replicate}`));
      rows.push({ clusterId: s.clusterId, replicate, order, orderHash: sha(JSON.stringify([s.clusterId, replicate, order])) });
    }
  }
  return { schemaVersion: 1, seed: ORDER_SEED, generatedAt: "2026-12-06T00:00:00.000Z", arms: [...VETO_ARMS], balance: "seven Latin blocks plus two seeded permutations per replicate; positions exact in rows", rows };
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const sceneIndex = process.argv.indexOf("--out");
  const sceneOut = sceneIndex >= 0 ? process.argv[sceneIndex + 1] : "experiments/decision-gate/veto/scene-manifest.json";
  const scenes = generateScenes();
  writeFileSync(sceneOut, JSON.stringify(scenes, null, 1) + "\n");
  const orderIndex = process.argv.indexOf("--order-out");
  const orderOut = orderIndex >= 0 ? process.argv[orderIndex + 1] : "experiments/decision-gate/veto/order-manifest.json";
  writeFileSync(orderOut, JSON.stringify(generateOrderManifest(scenes), null, 1) + "\n");
}
