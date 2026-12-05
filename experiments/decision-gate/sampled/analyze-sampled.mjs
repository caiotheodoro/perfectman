#!/usr/bin/env node
/**
 * Paired analysis of experiment-4 rows. Protocol: PRE-REGISTRATION.md in this folder.
 *
 * The confirmatory unit is the sampled scene. For each contrast the per-scene value is the mean over
 * that scene's complete replicates (the registered design uses replicate 0 only), the estimate is the
 * mean paired difference, the interval is the percentile bootstrap over scenes and the p-value is the
 * two-sided exact sign-flip test over scenes; these are the functions of ../analyze.mjs, unchanged.
 * Holm is applied within each family. "separated" means Holm p < 0.05 and an interval excluding zero.
 *
 * Because the 15 scenes revisit each of five holders in three recipes, every contrast also carries a
 * descriptive holder-cluster sensitivity: scene differences are averaged within holder, then the same
 * interval/test is computed over the five holders. It is not part of the confirmatory decision.
 *
 * Usage: node experiments/decision-gate/sampled/analyze-sampled.mjs --rows rows.jsonl --plan plan-live.json --out result.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";
import { assertRegisteredFileBytes, REGISTERED_INPUT_PROVENANCE, REGISTERED_PLAN, REGISTERED_SELECTION } from "./registered-inputs.mjs";

export const SAMPLED_METRICS = Object.freeze({
  holderSpeech: (r) => r.holderSpeech,
  speakerSpeech: (r) => r.speakerSpeech,
  holdPass: (r) => r.holdPass,
  holderSilent: (r) => (r.holderSpeech === 0 ? 1 : 0),
  holderCalls: (r) => r.holderCalls,
  speakerCalls: (r) => r.speakerCalls,
  calls: (r) => r.calls,
  fallbacks: (r) => r.fallbacks,
  providerSilence: (r) => r.providerSilence,
});

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function completeReplicates(rows, arms) {
  const scenes = [...new Set(rows.map((r) => r.scene))];
  const have = new Set(rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`));
  const reps = [...new Set(rows.map((r) => r.rep))].sort((a, b) => a - b);
  return reps.filter((rep) => scenes.every((s) => arms.every((a) => have.has(`${a}|${s}|${rep}`))));
}

function sceneValues(rows, arm, metric) {
  const by = new Map();
  for (const r of rows) {
    if (r.arm !== arm) continue;
    if (!by.has(r.scene)) by.set(r.scene, []);
    by.get(r.scene).push({ value: SAMPLED_METRICS[metric](r), holder: r.holder });
  }
  return new Map([...by].map(([k, v]) => [k, { value: mean(v.map((x) => x.value)), holder: v[0].holder }]));
}

export function contrast(rows, { arm, reference, metric }) {
  const a = sceneValues(rows, arm, metric);
  const b = sceneValues(rows, reference, metric);
  const scenes = [...a.keys()].filter((s) => b.has(s)).sort();
  const diffs = scenes.map((s) => a.get(s).value - b.get(s).value);
  const [lo, hi] = bootstrapCI(diffs);
  const { p, exact } = signFlipP(diffs);

  const byHolder = new Map();
  scenes.forEach((s, i) => {
    const h = a.get(s).holder;
    if (!byHolder.has(h)) byHolder.set(h, []);
    byHolder.get(h).push(diffs[i]);
  });
  const holderDiffs = [...byHolder.values()].map(mean);
  const [clusterLo, clusterHi] = bootstrapCI(holderDiffs);
  const clusterP = signFlipP(holderDiffs);

  return {
    arm,
    reference,
    metric,
    scenes: scenes.length,
    armMean: mean(scenes.map((s) => a.get(s).value)),
    referenceMean: mean(scenes.map((s) => b.get(s).value)),
    difference: mean(diffs),
    ci95: [lo, hi],
    scenesHigher: diffs.filter((d) => d > 0).length,
    scenesLower: diffs.filter((d) => d < 0).length,
    scenesTied: diffs.filter((d) => d === 0).length,
    perScene: Object.fromEntries(scenes.map((s, i) => [s, diffs[i]])),
    p,
    pExact: exact,
    holderClusterSensitivity: {
      holders: byHolder.size,
      difference: mean(holderDiffs),
      ci95: [clusterLo, clusterHi],
      p: clusterP.p,
      pExact: clusterP.exact,
      perHolder: Object.fromEntries([...byHolder.entries()].map(([h, v]) => [h, mean(v)])),
    },
  };
}

export function armSummary(rows) {
  const by = {};
  for (const r of rows) {
    const a = (by[r.arm] ??= { runs: 0, holdPass: 0, holderSilentRuns: 0, holderSpeech: 0, holderCalls: 0, speakerSpeech: 0, speakerCalls: 0, calls: 0, fallbacks: 0, providerAnswers: 0, providerSilence: 0 });
    a.runs++;
    a.holdPass += r.holdPass;
    a.holderSilentRuns += r.holderSpeech === 0 ? 1 : 0;
    for (const k of ["holderSpeech", "holderCalls", "speakerSpeech", "speakerCalls", "calls", "fallbacks", "providerAnswers", "providerSilence"]) a[k] += r[k];
  }
  return by;
}

export function orderBalance(rows) {
  const by = {};
  for (const r of rows) (by[r.arm] ??= []).push(r.armPosition);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { meanPosition: mean(v), first: v.filter((x) => x === 0).length, runs: v.length }]));
}

export const REGISTERED_ARMS = Object.freeze(["engine", "always-act", "always-act-blind", "always-act-state-blind", "coin-act"]);

/**
 * Hard registration gate. A confirmatory analysis exists only when the rows for a model are exactly
 * the registered design: the 15 sampled scene IDs x the 5 registered arms x replicate 0, one row per
 * cell, 75 rows, nothing else. Partial rows are checkpoint evidence, not an outcome: the gate returns
 * `conformant: false` with counts and deviations, and analyzeSampled then refuses to compute any
 * contrast. Extras (rows outside the registered cells, duplicate cells) are protocol deviations and
 * also refuse the confirmatory analysis, because a result file must never silently select a subset.
 */
export function registrationGate(allRows, selection, arms = REGISTERED_ARMS) {
  const scenes = selection.selectedScenes.map((s) => s.id).sort();
  const sceneSet = new Set(scenes);
  const armSet = new Set(arms);
  const expectedCells = scenes.length * arms.length;
  const deviations = [];
  const seen = new Map();
  const extras = [];
  for (const r of allRows) {
    const inDesign = sceneSet.has(r.scene) && armSet.has(r.arm) && r.rep === 0;
    if (!inDesign) {
      extras.push(r);
      continue;
    }
    const key = `${r.arm}|${r.scene}|0`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicates = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k} (${n} rows)`);
  const present = new Set([...seen.keys()]);
  const missing = [];
  for (const s of scenes) for (const a of arms) if (!present.has(`${a}|${s}|0`)) missing.push(`${a}|${s}|0`);
  const scenesCovered = scenes.filter((s) => arms.some((a) => present.has(`${a}|${s}|0`)));
  const scenesComplete = scenes.filter((s) => arms.every((a) => present.has(`${a}|${s}|0`)));
  const rowsInDesign = [...seen.values()].reduce((a, b) => a + b, 0);
  if (extras.length) {
    const kinds = extras.map((r) => `${r.arm}|${r.scene}|rep ${r.rep}`);
    deviations.push(`${extras.length} row(s) outside the registered cells: ${kinds.slice(0, 10).join("; ")}${extras.length > 10 ? "; …" : ""}`);
  }
  if (duplicates.length) deviations.push(`duplicate rows for registered cell(s): ${duplicates.slice(0, 10).join("; ")}${duplicates.length > 10 ? "; …" : ""}`);
  if (missing.length) deviations.push(`${missing.length} registered cell(s) missing of ${expectedCells}`);
  const conformant = rowsInDesign === expectedCells && missing.length === 0 && extras.length === 0 && duplicates.length === 0;
  return {
    conformant,
    expectedRows: expectedCells,
    rowsRead: allRows.length,
    rowsInRegisteredCells: rowsInDesign,
    registeredScenes: scenes.length,
    scenesCovered: scenesCovered.length,
    scenesComplete: scenesComplete.length,
    registeredArms: arms,
    checkpointCounts: {
      rowsPerArm: Object.fromEntries(arms.map((a) => [a, allRows.filter((r) => r.arm === a && r.rep === 0 && sceneSet.has(r.scene)).length])),
      rowsPerScene: Object.fromEntries(scenes.map((s) => [s, allRows.filter((r) => r.scene === s && r.rep === 0 && armSet.has(r.arm)).length])),
      extraRows: extras.length,
      duplicateCells: duplicates.length,
      missingCells: missing.length,
    },
    deviations,
  };
}

/**
 * Confirmatory analysis over the pinned registered inputs. This function deliberately takes only
 * rows: the registered selection and plan are loaded from the committed frozen files inside this
 * module, and every positional override is a fail-closed protocol error. A caller therefore cannot
 * bypass the gate by omitting the selection, passing null, or substituting a 13-scene selection/plan
 * to redefine the confirmatory population. The lower-level registrationGate() remains exported as a checkpoint
 * counting primitive, but it cannot compute contrasts by itself.
 */
export function analyzeSampled(allRows, ...callerSuppliedInputs) {
  const registeredInput = JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE));
  if (callerSuppliedInputs.length > 0) {
    return {
      status: "registered-live-result-unavailable",
      reason: "the confirmatory analyzer does not accept caller-supplied plan or selection inputs; the registered plan and selection are pinned inside the analyzer",
      registeredInput,
    };
  }
  const gate = registrationGate(allRows, REGISTERED_SELECTION);
  if (!gate.conformant) {
    return {
      status: "registered-live-result-unavailable",
      reason: "rows are not exactly the registered 15 scenes x 5 arms x replicate 0 (75 rows); partial rows are checkpoint evidence and are not analysed as outcomes",
      registrationGate: gate,
      registeredInput,
    };
  }
  const plan = REGISTERED_PLAN;
  const arms = [...new Set(Object.values(plan.families).flat().flatMap((c) => [c.arm, c.reference]))];
  const reps = completeReplicates(allRows, arms);
  const rows = allRows.filter((r) => reps.includes(r.rep) && arms.includes(r.arm));
  const families = {};
  for (const [name, list] of Object.entries(plan.families)) {
    const res = list.map((c) => contrast(rows, c));
    const adj = holm(res.map((r) => r.p));
    families[name] = res.map((r, i) => ({ ...r, pHolm: adj[i], separated: adj[i] < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0) }));
  }
  return {
    rowsRead: allRows.length,
    rowsUsed: rows.length,
    rowsLeftOut: allRows.length - rows.length,
    completeReplicates: reps,
    scenes: [...new Set(rows.map((r) => r.scene))].sort(),
    arms: armSummary(rows),
    order: orderBalance(rows),
    families,
    registrationGate: gate,
    registeredInput,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const usage = "usage: analyze-sampled.mjs --rows rows.jsonl --plan plan-live.json --out result.json [--selection results/selection.json]\n--plan and --selection are provenance assertions only: when supplied they must be byte-identical to the pinned registered files";
  const args = Object.create(null);
  const allowed = new Set(["--rows", "--plan", "--out", "--selection"]);
  for (let i = 2; i < process.argv.length; i++) {
    const key = process.argv[i];
    if (!allowed.has(key) || i + 1 >= process.argv.length || process.argv[i + 1].startsWith("--") || args[key] !== undefined) {
      console.error(usage);
      process.exit(2);
    }
    args[key] = process.argv[++i];
  }
  if (!args["--rows"] || !args["--plan"] || !args["--out"]) {
    console.error(usage);
    process.exit(2);
  }

  const writeProvenanceRefusal = (kind, error) => {
    const refusal = {
      status: "registered-live-result-unavailable",
      reason: `the supplied ${kind} is not byte-identical to the pinned registered ${kind}; a caller-supplied file cannot redefine the registered population or contrast plan`,
      provenanceMismatch: {
        kind,
        suppliedSha256: error.actualSha256 ?? null,
        pinnedSha256: error.expectedSha256 ?? null,
      },
      registeredInput: JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE)),
    };
    writeFileSync(args["--out"], JSON.stringify(refusal, null, 1) + "\n");
  };
  for (const [flag, kind] of [["--plan", "plan"], ["--selection", "selection"]]) {
    if (!args[flag]) continue;
    try {
      assertRegisteredFileBytes(kind, args[flag]);
    } catch (error) {
      writeProvenanceRefusal(kind, error);
      console.error(`REFUSED: no confirmatory analysis. ${error.message}. A refusal record was written to --out.`);
      process.exit(1);
    }
  }

  const rows = readFileSync(args["--rows"], "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const result = analyzeSampled(rows);
  writeFileSync(args["--out"], JSON.stringify(result, null, 1) + "\n");
  if (result.status === "registered-live-result-unavailable") {
    const g = result.registrationGate;
    if (g) {
      console.error(`REFUSED: no confirmatory analysis. ${g.rowsRead} rows read, ${g.rowsInRegisteredCells} in registered cells, ${g.checkpointCounts.missingCells} cells missing, ${g.checkpointCounts.extraRows} extra, ${g.checkpointCounts.duplicateCells} duplicate. Status: registered-live-result-unavailable. The refusal record was still written to --out as checkpoint evidence.`);
      for (const d of g.deviations) console.error(`deviation: ${d}`);
    } else {
      console.error(`REFUSED: no confirmatory analysis. ${result.reason}. Status: registered-live-result-unavailable.`);
    }
    process.exit(1);
  }
  console.log(`complete replicates ${result.completeReplicates.join(",") || "none"}; rows used ${result.rowsUsed}, left out ${result.rowsLeftOut}; selection sha256 ${result.registeredInput.selection.sha256}; plan sha256 ${result.registeredInput.plan.sha256}`);
  for (const [name, list] of Object.entries(result.families)) {
    for (const r of list) {
      console.log(`[${name}] ${r.arm} - ${r.reference}  ${r.metric}: ${r.difference.toFixed(4)} [${r.ci95[0].toFixed(4)}, ${r.ci95[1].toFixed(4)}]  p=${r.p.toPrecision(3)} holm=${r.pHolm.toPrecision(3)}  scenes=${r.scenes} (+${r.scenesHigher}/-${r.scenesLower}/0${r.scenesTied}) ${r.separated ? "SEPARATED" : "not separated"}`);
    }
  }
}
