#!/usr/bin/env node
/** Generates frozen dyadic scene manifests for experiment 5. No outcomes are read. */
import { writeFileSync, readFileSync } from "node:fs";
export const SCENE_SEED = "pm-veto5-scenes:v1";
const recipes30 = Array.from({ length: 30 }, (_, i) => ["anxiety", "exclusion", "anxiety_shame"][Math.floor(i / 10)]);
export function generateScenes(personaManifest = JSON.parse(readFileSync(new URL("./persona-manifest.json", import.meta.url), "utf8"))) {
  const scenes = personaManifest.clusters.map((c, i) => {
    const inferential = c.label === "inferential";
    const recipe = inferential ? recipes30[Number(c.clusterId.match(/(\d+)$/)?.[1] ?? 1) - 1] : "anxiety";
    const [a, b] = c.members;
    return {
      clusterId: c.clusterId,
      clusterLabel: c.label,
      recipe,
      holder: b,
      speaker: a,
      sceneId: `hold_${recipe}_${b}_${a}`,
      pulses: 3,
      replicateLabels: [0, 1],
      nestedWithinCluster: true,
    };
  });
  return { schemaVersion: 1, seed: SCENE_SEED, generatedAt: "2026-12-06T00:00:00.000Z", inferentialClusters: 30, pilotClusters: 2, reserveClusters: 2, pulses: 3, replicatesNestedWithinCluster: [0, 1], scenes };
}
if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const out = process.argv[process.argv.indexOf("--out") + 1] ?? "experiments/decision-gate/veto/scene-manifest.json";
  writeFileSync(out, JSON.stringify(generateScenes(), null, 1) + "\n");
}
