import { writeFileSync } from "node:fs";
import { canonicalBytes, canonicalJson, canonicalSha256, sha256Hex } from "./canonical.js";

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 14), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export type E7Arm = "state-visible" | "state-neutral";
export type AssignmentScene = {
  sceneId: string;
  holderId: string;
  speakerId: string;
  scenarioSha256: string;
};

export type E7AssignmentRow = {
  rowKey: string;
  pairKey: string;
  sceneId: string;
  replicate: number;
  slot: 0 | 1;
  arm: E7Arm;
  executionOrder: number;
  holderId: string;
  speakerId: string;
  scenarioSha256: string;
  /** Row-specific sampling seed derived from the assignment seed before outcomes exist. */
  modelSeed: number;
};

export type E7AssignmentDocument = {
  artifactType: "e7-assignment";
  version: "e7-assignment-v1";
  label: "readiness-throwaway-not-a-measurement-frame";
  seed: number;
  protocolSha256: string;
  randomization: {
    unit: "scene-replicate-pair-slot";
    constraint: "exactly one state-visible and one state-neutral slot per pair; exactly half of pairs execute state-visible first";
    executionOrder: "slot order";
    modelSeedPolicy: "row-specific deterministic sha256 derivation from assignment seed and row key; no shared fixed model seed across replicates";
    generatedBeforeRows: true;
    readsOutcomeData: false;
  };
  rows: E7AssignmentRow[];
};

/**
 * Constrained assignment generator. Balance is exact by construction: a vector
 * with exactly half visible-first flags is seeded-shuffled once, then each pair
 * receives one arm per slot. It never reads outcomes.
 */
export function generateE7Assignment(args: {
  scenes: readonly AssignmentScene[];
  replicatesPerScene: number;
  seed: number;
  protocolSha256: string;
}): E7AssignmentDocument {
  const pairCount = args.scenes.length * args.replicatesPerScene;
  if (pairCount <= 0 || pairCount % 2 !== 0) {
    throw new Error(`e7 assignment requires a positive even pair count, got ${pairCount}`);
  }
  const visibleFirst = seededShuffle(
    Array.from({ length: pairCount }, (_, index) => index < pairCount / 2),
    args.seed,
  );
  const rows: E7AssignmentRow[] = [];
  let pairIndex = 0;
  for (const scene of args.scenes) {
    for (let replicate = 0; replicate < args.replicatesPerScene; replicate++) {
      const pairKey = `${scene.sceneId}__rep${replicate}`;
      const firstArm: E7Arm = visibleFirst[pairIndex] ? "state-visible" : "state-neutral";
      for (const slot of [0, 1] as const) {
        const arm = slot === 0 ? firstArm : firstArm === "state-visible" ? "state-neutral" : "state-visible";
        const rowKey = `${pairKey}__slot${slot}__${arm}`;
        rows.push({
          rowKey,
          pairKey,
          sceneId: scene.sceneId,
          replicate,
          slot,
          arm,
          executionOrder: slot,
          holderId: scene.holderId,
          speakerId: scene.speakerId,
          scenarioSha256: scene.scenarioSha256,
          modelSeed: parseInt(sha256Hex(`${args.seed}:e7-model-seed:${rowKey}`).slice(0, 8), 16),
        });
      }
      pairIndex++;
    }
  }
  return {
    artifactType: "e7-assignment",
    version: "e7-assignment-v1",
    label: "readiness-throwaway-not-a-measurement-frame",
    seed: args.seed,
    protocolSha256: args.protocolSha256,
    randomization: {
      unit: "scene-replicate-pair-slot",
      constraint: "exactly one state-visible and one state-neutral slot per pair; exactly half of pairs execute state-visible first",
      executionOrder: "slot order",
      modelSeedPolicy: "row-specific deterministic sha256 derivation from assignment seed and row key; no shared fixed model seed across replicates",
      generatedBeforeRows: true,
      readsOutcomeData: false,
    },
    rows,
  };
}

export function bytePinnedArtifact<T extends Record<string, unknown>>(artifact: T): T & { sha256: string; byteLength: number } {
  const withoutHash = { ...artifact };
  delete (withoutHash as Record<string, unknown>)["sha256"];
  delete (withoutHash as Record<string, unknown>)["byteLength"];
  const bytes = canonicalBytes(withoutHash);
  return {
    ...artifact,
    sha256: sha256Hex(bytes),
    byteLength: bytes.length,
  };
}

/** Write canonical bytes, not the host JSON serializer's incidental ordering. Returns the pin. */
export function writeBytePinnedArtifact(path: string, artifact: Record<string, unknown>): { sha256: string; byteLength: number } {
  const withoutHash = { ...artifact };
  delete withoutHash["sha256"];
  delete withoutHash["byteLength"];
  const bytes = canonicalBytes(withoutHash);
  writeFileSync(path, bytes);
  return { sha256: sha256Hex(bytes), byteLength: bytes.length };
}

export function assignmentBalance(document: E7AssignmentDocument): {
  rows: number;
  pairs: number;
  visibleFirstPairs: number;
  neutralFirstPairs: number;
  exactPairBalance: boolean;
  exactGlobalOrderBalance: boolean;
} {
  const pairs = new Map<string, E7AssignmentRow[]>();
  for (const row of document.rows) {
    const list = pairs.get(row.pairKey) ?? [];
    list.push(row);
    pairs.set(row.pairKey, list);
  }
  let visibleFirstPairs = 0;
  let exactPairBalance = true;
  for (const rows of pairs.values()) {
    const sorted = [...rows].sort((a, b) => a.executionOrder - b.executionOrder);
    if (sorted.length !== 2 || new Set(sorted.map((row) => row.arm)).size !== 2) exactPairBalance = false;
    if (sorted[0]?.arm === "state-visible") visibleFirstPairs++;
  }
  const neutralFirstPairs = pairs.size - visibleFirstPairs;
  return {
    rows: document.rows.length,
    pairs: pairs.size,
    visibleFirstPairs,
    neutralFirstPairs,
    exactPairBalance,
    exactGlobalOrderBalance: visibleFirstPairs === neutralFirstPairs,
  };
}

export function assignmentDocumentSha256(document: E7AssignmentDocument): string {
  return canonicalSha256(JSON.parse(canonicalJson(document)) as unknown);
}
