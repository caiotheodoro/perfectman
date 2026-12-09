/**
 * Exact coverage checks for the frozen behavior and decision-hold registries.
 *
 * The behavior bench's canonical registry is scripts/ci/behavior-registry.json. It is a checked-in,
 * ordered mirror of packages/shared/src/scenarios/library.ts after deterministic variant expansion.
 * Coverage is exact identity, order, metadata and mode: counts alone are never enough, because a
 * renamed or duplicated run can preserve a count while shrinking the measured registry.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_BEHAVIOR_REGISTRY_PATH = join(dirname(fileURLToPath(import.meta.url)), "behavior-registry.json");

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const list = (xs, max = 8) => {
  const shown = xs.slice(0, max).join(", ");
  return xs.length > max ? `${shown}, … (+${xs.length - max} more)` : shown;
};

/** Validate the registry's own shape. Returns problems; a non-empty list means fail closed. */
export function validateBehaviorRegistry(registry) {
  const problems = [];
  if (!isObject(registry)) return ["registry is not an object"];
  if (registry.version !== "perfectman-behavior-registry-v1") problems.push(`registry version is ${JSON.stringify(registry.version)}, expected perfectman-behavior-registry-v1`);
  if (registry.mode !== "mock") problems.push(`registry mode is ${JSON.stringify(registry.mode)}, expected "mock"`);
  if (!Array.isArray(registry.scenarios) || registry.scenarios.length === 0) problems.push("registry has no scenarios");

  const scenarioIds = new Set();
  const runIds = new Set();
  for (const [index, s] of (registry.scenarios ?? []).entries()) {
    const at = `registry scenario ${index}${isObject(s) && typeof s.id === "string" ? ` (${s.id})` : ""}`;
    if (!isObject(s)) {
      problems.push(`${at} is not an object`);
      continue;
    }
    for (const field of ["id", "name", "category", "status"]) {
      if (typeof s[field] !== "string" || s[field] === "") problems.push(`${at}.${field} is missing or empty`);
    }
    if (s.status !== "active") problems.push(`${at}.status is ${JSON.stringify(s.status)}, expected "active"`);
    if (!Number.isInteger(s.seedVariants) || s.seedVariants < 1) problems.push(`${at}.seedVariants is not a positive integer`);
    if (scenarioIds.has(s.id)) problems.push(`${at}.id duplicates an earlier registry scenario`);
    scenarioIds.add(s.id);
    if (!Array.isArray(s.runs) || s.runs.length !== s.seedVariants) {
      problems.push(`${at}.runs does not contain exactly seedVariants entries`);
      continue;
    }
    for (const [variant, run] of s.runs.entries()) {
      const want = `${s.id}__v${variant}`;
      if (!isObject(run) || run.id !== want) problems.push(`${at}.runs[${variant}] is ${JSON.stringify(run?.id)}, expected exact deterministic id ${want}`);
      if (!isObject(run) || run.mode !== registry.mode) problems.push(`${at}.runs[${variant}].mode is ${JSON.stringify(run?.mode)}, expected ${registry.mode}`);
      if (runIds.has(run?.id)) problems.push(`${at}.runs[${variant}] duplicates run id ${run?.id}`);
      runIds.add(run?.id);
    }
  }

  if (!Array.isArray(registry.exclusions)) {
    problems.push("registry.exclusions is not an array");
  } else {
    // An exclusion is itself a coverage decision. The decision-hold experiment is the only
    // currently governed kind; any other exclusion id is never a schema-valid way to shrink
    // behavior coverage. (A deliberately narrowed local slice may omit the decision-hold
    // exclusion, but the decision gate itself fails closed when its committed exclusion is absent.)
    const exclusionIds = new Set();
    for (const [index, x] of registry.exclusions.entries()) {
      const at = `registry exclusion ${index}${isObject(x) && typeof x.id === "string" ? ` (${x.id})` : ""}`;
      if (!isObject(x)) {
        problems.push(`${at} is not an object`);
        continue;
      }
      for (const field of ["id", "status", "category", "mode", "owner", "protocol", "reason", "engineArm"]) {
        if (typeof x[field] !== "string" || x[field] === "") problems.push(`${at}.${field} is missing or empty`);
      }
      if (x.id !== "decision-hold-experiment") problems.push(`${at}.id is not a governed exclusion; the only currently governed exclusion is "decision-hold-experiment"`);
      if (x.status !== "governed-exclusion") problems.push(`${at}.status is ${JSON.stringify(x.status)}, expected "governed-exclusion"`);
      if (x.mode !== registry.mode) problems.push(`${at}.mode is ${JSON.stringify(x.mode)}, expected ${registry.mode}`);
      if (exclusionIds.has(x.id)) problems.push(`${at}.id duplicates an earlier exclusion`);
      exclusionIds.add(x.id);
      if (!Array.isArray(x.mutants) || x.mutants.length === 0 || new Set(x.mutants).size !== x.mutants.length) problems.push(`${at}.mutants is not a non-empty duplicate-free array`);
      if (!Array.isArray(x.replicates) || x.replicates.length === 0 || x.replicates.some((r) => !Number.isInteger(r) || r < 0) || new Set(x.replicates).size !== x.replicates.length) {
        problems.push(`${at}.replicates is not a non-empty duplicate-free array of non-negative integers`);
      }
      if (!Array.isArray(x.scenarios) || x.scenarios.length === 0) problems.push(`${at}.scenarios is not a non-empty array`);
      const holdIds = new Set();
      for (const [hIndex, h] of (x.scenarios ?? []).entries()) {
        const hat = `${at}.scenarios[${hIndex}]${isObject(h) && typeof h.id === "string" ? ` (${h.id})` : ""}`;
        if (!isObject(h)) {
          problems.push(`${hat} is not an object`);
          continue;
        }
        for (const field of ["id", "name", "category", "status", "recipe", "holder", "speaker"]) {
          if (typeof h[field] !== "string" || h[field] === "") problems.push(`${hat}.${field} is missing or empty`);
        }
        if (h.status !== "active") problems.push(`${hat}.status is ${JSON.stringify(h.status)}, expected "active"`);
        if (h.category !== x.category) problems.push(`${hat}.category is ${JSON.stringify(h.category)}, expected exclusion category ${x.category}`);
        if (!Number.isInteger(h.seedVariants) || h.seedVariants < 1 || !Number.isInteger(h.pulseCount) || h.pulseCount < 1) problems.push(`${hat}.seedVariants/pulseCount are not positive integers`);
        if (h.holder === h.speaker) problems.push(`${hat} holder and speaker are the same agent`);
        if (holdIds.has(h.id)) problems.push(`${hat}.id duplicates an earlier excluded scenario`);
        holdIds.add(h.id);
        if (scenarioIds.has(h.id)) problems.push(`${hat}.id also appears in the behavior registry; an exclusion cannot be covered by both owners`);
      }
    }
  }
  return problems;
}

export function readBehaviorRegistry(path = DEFAULT_BEHAVIOR_REGISTRY_PATH) {
  const registry = JSON.parse(readFileSync(path, "utf8"));
  const problems = validateBehaviorRegistry(registry);
  if (problems.length > 0) {
    throw new Error(`invalid behavior registry at ${path}:\n  ${problems.join("\n  ")}`);
  }
  return registry;
}

/** Flatten the registry in canonical order: registry scenario order, then deterministic variant order. */
export function expectedBehaviorRuns(registry) {
  return registry.scenarios.flatMap((scenario) =>
    scenario.runs.map((run) => ({
      id: run.id,
      mode: run.mode,
      scenario: scenario.id,
      name: scenario.name,
      category: scenario.category,
      status: scenario.status,
    })),
  );
}

/**
 * Exact behavior-report coverage. A report is conformant only when perScenario is exactly the frozen
 * registry expansion in order, each row carries the registry's mock mode, and row metadata still names
 * the same scenario. Missing/extra/renamed/duplicated/reordered/stale/wrong-mode rows are all fatal.
 */
export function checkBehaviorCoverage(report, registry) {
  const problems = [];
  const expected = expectedBehaviorRuns(registry);
  const rows = Array.isArray(report.perScenario) ? report.perScenario : [];
  if (report.mode !== registry.mode) {
    problems.push(`report mode is ${JSON.stringify(report.mode)}, expected exact registry mode ${JSON.stringify(registry.mode)}`);
  }
  if (report.scenariosRun !== expected.length) {
    problems.push(`scenariosRun is ${JSON.stringify(report.scenariosRun)}, expected exactly ${expected.length} expanded registry runs`);
  }

  const counts = new Map();
  for (const row of rows) {
    if (isObject(row) && typeof row.id === "string") counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  }
  const duplicated = [...counts.entries()].filter(([, n]) => n > 1).map(([id, n]) => `${id} (${n} rows)`);
  if (duplicated.length > 0) problems.push(`duplicate behavior run entr${duplicated.length === 1 ? "y" : "ies"}: ${list(duplicated)}`);

  const actualIds = rows.map((row) => (isObject(row) ? row.id : undefined));
  const actualSet = new Set(actualIds.filter((id) => typeof id === "string"));
  const expectedIds = expected.map((r) => r.id);
  const expectedSet = new Set(expectedIds);
  const missing = expectedIds.filter((id) => !actualSet.has(id));
  const extra = [...new Set(actualIds.filter((id) => typeof id === "string" && !expectedSet.has(id)))];
  if (missing.length > 0) problems.push(`missing behavior registry run(s): ${list(missing)}`);
  if (extra.length > 0) problems.push(`extra behavior run(s) outside the frozen registry: ${list(extra)}`);

  if (rows.length !== expected.length) {
    problems.push(`perScenario contains ${rows.length} row(s), expected exactly ${expected.length}`);
  }
  const malformed = rows.map((row, i) => (!isObject(row) || typeof row.id !== "string" ? i + 1 : null)).filter((x) => x !== null);
  if (malformed.length > 0) problems.push(`perScenario row(s) ${list(malformed.map(String))} have no string id`);

  // Compare positions independently of set membership. This catches a same-set reorder, and gives the
  // first exact divergence for shrink/replacement cases without cascading one message per later row.
  const orderLimit = Math.min(rows.length, expected.length);
  for (let i = 0; i < orderLimit; i++) {
    if (actualIds[i] !== expectedIds[i]) {
      problems.push(`coverage order/identity mismatch at perScenario[${i}]: expected ${expectedIds[i]}, got ${JSON.stringify(actualIds[i])}`);
      break;
    }
  }

  const byId = new Map(expected.map((r) => [r.id, r]));
  const metadata = [];
  for (const [index, row] of rows.entries()) {
    if (!isObject(row) || typeof row.id !== "string") continue;
    const want = byId.get(row.id);
    if (!want) continue;
    if (row.mode !== want.mode) metadata.push(`${row.id}: mode ${JSON.stringify(row.mode)}, expected ${want.mode}`);
    if (row.category !== want.category) metadata.push(`${row.id}: category ${JSON.stringify(row.category)}, expected ${want.category}`);
    if (row.name !== want.name) metadata.push(`${row.id}: name ${JSON.stringify(row.name)}, expected ${JSON.stringify(want.name)}`);
    if (row.id.split("__")[0] !== want.scenario) metadata.push(`${row.id}: run id does not resolve to registry scenario ${want.scenario}`);
    if (metadata.length >= 8) {
      metadata.push(`… metadata comparison stopped after 8 mismatches at perScenario[${index}]`);
      break;
    }
  }
  if (metadata.length > 0) problems.push(`stale or wrong-mode behavior registry entr${metadata.length === 1 ? "y" : "ies"}: ${metadata.join("; ")}`);

  return { problems, expected, missing, extra, duplicated };
}

/** The one governed exclusion the frozen registry currently permits. */
export function decisionHoldExclusion(registry) {
  const x = registry.exclusions.find((e) => e.id === "decision-hold-experiment");
  if (!x) throw new Error("behavior registry has no governed decision-hold-experiment exclusion");
  return x;
}

/**
 * Compare the live decision-hold definitions against the frozen exclusion exactly and in order.
 * `cells` is DECISION_HOLD_CELLS, parallel to `scenarios`; `mutants` is GATE_MUTANTS.
 */
export function checkDecisionHoldRegistry(scenarios, cells, mutants, registry) {
  const problems = [];
  const frozen = decisionHoldExclusion(registry);
  if (JSON.stringify(mutants) !== JSON.stringify(frozen.mutants)) {
    problems.push(`decision-gate mutants are ${JSON.stringify(mutants)}, expected exact frozen list ${JSON.stringify(frozen.mutants)}`);
  }
  if (scenarios.length !== frozen.scenarios.length) {
    problems.push(`decision-hold registry has ${scenarios.length} scenario(s), expected exactly ${frozen.scenarios.length}`);
  }
  if (!Array.isArray(cells) || cells.length !== scenarios.length) {
    problems.push(`DECISION_HOLD_CELLS has ${Array.isArray(cells) ? cells.length : "no"} entr(ies), expected one per decision-hold scenario`);
  }
  for (const [i, want] of frozen.scenarios.entries()) {
    const got = scenarios[i];
    if (!got) {
      problems.push(`missing decision-hold scenario at canonical position ${i}: ${want.id}`);
      continue;
    }
    if (got.id !== want.id) {
      problems.push(`decision-hold identity/order mismatch at position ${i}: expected ${want.id}, got ${got.id}`);
      continue;
    }
    const cell = cells?.[i] ?? [];
    const checks = [
      ["name", got.name, want.name],
      ["category", got.category, want.category],
      ["seedVariants", got.seedVariants, want.seedVariants],
      ["pulseCount", got.pulseCount, want.pulseCount],
      ["recipe", cell[0], want.recipe],
      ["holder", cell[1], want.holder],
      ["speaker", cell[2], want.speaker],
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) problems.push(`${want.id}.${field} is ${JSON.stringify(actual)}, expected frozen ${JSON.stringify(expected)}`);
    }
  }
  for (let i = frozen.scenarios.length; i < scenarios.length; i++) {
    problems.push(`extra decision-hold scenario outside the frozen exclusion at position ${i}: ${scenarios[i]?.id}`);
  }
  return problems;
}

/** Exact rows for one decision-gate invocation: arm x frozen scene x replicate, in the gate's emission order. */
export function checkDecisionRowCoverage(rows, reps, registry) {
  const frozen = decisionHoldExclusion(registry);
  const arms = [frozen.engineArm, ...frozen.mutants];
  const expectedReps = frozen.replicates;
  const expected = [];
  for (const arm of arms) {
    for (const scenario of frozen.scenarios) {
      for (const rep of expectedReps) expected.push({ arm, scene: scenario.id, rep, mode: frozen.mode });
    }
  }
  const problems = [];
  if (JSON.stringify(reps) !== JSON.stringify(expectedReps)) {
    problems.push(`decision gate replicates are ${JSON.stringify(reps)}, expected exact frozen replicates ${JSON.stringify(expectedReps)}`);
  }
  if (rows.length !== expected.length) problems.push(`decision gate emitted ${rows.length} row(s), expected exactly ${expected.length}`);
  for (const [i, want] of expected.entries()) {
    const got = rows[i];
    if (!got) {
      problems.push(`missing decision-gate row at position ${i}: ${want.arm}|${want.scene}|rep ${want.rep}`);
      break;
    }
    if (got.arm !== want.arm || got.scene !== want.scene || got.rep !== want.rep || got.mode !== want.mode) {
      problems.push(
        `decision-gate row identity/order/mode mismatch at position ${i}: expected ${want.arm}|${want.scene}|rep ${want.rep}|mode ${want.mode}, ` +
          `got ${JSON.stringify(got.arm)}|${JSON.stringify(got.scene)}|rep ${JSON.stringify(got.rep)}|mode ${JSON.stringify(got.mode)}`,
      );
      break;
    }
  }
  if (rows.length > expected.length) problems.push(`extra decision-gate row(s) after the frozen grid: first extra at position ${expected.length}`);
  const keys = new Set();
  const duplicates = [];
  for (const row of rows) {
    const key = `${row.arm}|${row.scene}|${row.rep}`;
    if (keys.has(key)) duplicates.push(key);
    keys.add(key);
  }
  if (duplicates.length > 0) problems.push(`duplicate decision-gate row(s): ${list([...new Set(duplicates)])}`);
  return { problems, expected };
}
