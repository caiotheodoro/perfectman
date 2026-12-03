#!/usr/bin/env node
/**
 * How the eight decision-hold scenes were chosen. Reads the mock only; no live output is involved.
 *
 * Grid: 3 seeded blocks (HOLD_RECIPES) x 5 personas as holder x 4 other personas as speaker = 60 cells.
 * Each cell runs 5 replicates under three arms with a provider that does not read inhibition.
 * A cell is sensitive when, in all 5 replicates:
 *   engine-blind      the holder sends nothing and the speaker sends at least one message;
 *   inhibitions-off   the holder sends at least one message;
 *   always-act-blind  the holder sends at least one message.
 * From the sensitive cells:
 *   1. an `anxiety_shame` cell is dropped when its holder is sensitive under `anxiety` with any
 *      speaker (the recipe is `anxiety` plus two fields, so it would repeat that holder);
 *   2. for each (recipe, holder) the first two speakers in persona order are kept.
 * The result must equal DECISION_HOLD_CELLS in packages/shared/src/scenarios/decision-holds.ts;
 * this script exits 1 when it does not.
 *
 * The scenes are therefore selected to be sensitive under the mock. The mock gate that runs on them
 * is a regression pin on the decision stage and not a finding about it.
 *
 * Usage (after `pnpm -r build`): node experiments/decision-gate/hold/select-holds.mjs [--out results/selection.json]
 */
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HOLD_ARMS, hashedSeed, holdRow } from "./arms-hold.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const shared = await load("packages/shared/dist/index.js");
const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");

const PERSONAS = ["vasco", "dario", "tomas", "lara", "renan"];
const REPS = [0, 1, 2, 3, 4];
const ARMS = ["engine-blind", "inhibitions-off", "always-act-blind"];
const cells = [];
for (const recipe of Object.keys(shared.HOLD_RECIPES)) {
  for (const holder of PERSONAS) {
    for (const speaker of PERSONAS) {
      if (holder === speaker) continue;
      const sc0 = shared.buildHoldScene(recipe, holder, speaker);
      const roles = shared.holdRoles(sc0);
      const byArm = {};
      for (const a of ARMS) {
        byArm[a] = [];
        for (const rep of REPS) {
          const [sc, opts] = HOLD_ARMS[a]({ ...sc0, seed: hashedSeed(sc0.id, rep) });
          const row = holdRow(sc, roles, await ScenarioRunner.run(sc, { llmMode: "mock", ...opts }), sc.pulseCount);
          byArm[a].push([row.holderSpeech, row.speakerSpeech]);
        }
      }
      const sensitive =
        byArm["engine-blind"].every(([h, s]) => h === 0 && s >= 1) &&
        byArm["inhibitions-off"].every(([h]) => h >= 1) &&
        byArm["always-act-blind"].every(([h]) => h >= 1);
      cells.push({ id: sc0.id, recipe, holder, speaker, sensitive, holderSpeakerSpeech: byArm });
    }
  }
}
const sens = cells.filter((c) => c.sensitive);
const anxietyHolders = new Set(sens.filter((c) => c.recipe === "anxiety").map((c) => c.holder));
const afterRule1 = sens.filter((c) => !(c.recipe === "anxiety_shame" && anxietyHolders.has(c.holder)));
const kept = [];
const seen = new Map();
for (const c of afterRule1) {
  const k = `${c.recipe}|${c.holder}`;
  const n = seen.get(k) ?? 0;
  if (n < 2) kept.push(c);
  seen.set(k, n + 1);
}
const selected = kept.map((c) => c.id);
const registered = shared.DECISION_HOLD_SCENARIOS.map((s) => s.id);
const same = JSON.stringify(selected) === JSON.stringify(registered);
const out = { grid: cells.length, replicates: REPS, arms: ARMS, sensitive: sens.map((c) => c.id), droppedAsRepeat: sens.filter((c) => !afterRule1.includes(c)).map((c) => c.id), selected, matchesRegisteredScenes: same, cells };
const flag = process.argv.indexOf("--out");
if (flag >= 0) writeFileSync(resolve(process.argv[flag + 1]), JSON.stringify(out, null, 1) + "\n");
console.log(`grid ${cells.length}, sensitive ${sens.length}, selected ${selected.length}: ${selected.join(", ")}`);
if (!same) {
  console.error(`selection differs from DECISION_HOLD_CELLS: ${registered.join(", ")}`);
  process.exit(1);
}
