import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SCENARIO_REGISTRY } from "@perfectman/shared";
import { runBehavior } from "../cli/behavior.js";
import { BENCH_SLICES } from "../bench-slices.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const FLOOR = join(ROOT, "scripts/ci/check-bench-floor.mjs");
const MECHANISM = join(ROOT, "scripts/ci/check-bench-mechanism.mjs");
const BLIND_SPOTS = join(ROOT, "scripts/ci/bench-known-blind-spots.json");
const NO_BLIND_SPOTS = { indistinctFromZeroPulses: [], insensitiveToMechanismOff: [] };

const tmp = (name: string, value: unknown): string => {
  const file = join(mkdtempSync(join(tmpdir(), "bench-blind-spots-")), name);
  writeFileSync(file, JSON.stringify(value));
  return file;
};
const exec = (script: string, args: string[]): { code: number; out: string } => {
  try {
    return { code: 0, out: execFileSync("node", [script, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { code: e.status, out: `${e.stdout}${e.stderr}` };
  }
};

const SIG = { kind: "emotion_stays", agentId: "ana", field: "resentment", min: 0.6 };
const failing = (id: string, signal: unknown = SIG) => ({ id, mode: "mock", name: id.split("__")[0], category: "test", signalPassRate: 0.5, signalsPassed: 1, signalsTotal: 2, signalsFailed: [{ signal: JSON.stringify(signal), detail: `${id} fell` }] });
const clean = (id: string) => ({ id, mode: "mock", name: id.split("__")[0], category: "test", signalPassRate: 1, signalsPassed: 2, signalsTotal: 2 });
const report = (perScenario: unknown[], signalPassRate: number) => ({ version: "behavior-report-v1", mode: "mock", scenariosRun: perScenario.length, scenariosFailed: 0, signalPassRate, probePassRate: 1, perScenario });

/** Exact slice registry for these focused comparator tests; the committed full-registry contract is tested separately. */
const registryForRows = (rows: Array<{ id: string; name?: string; category?: string }>) => {
  const byBase = new Map<string, { row: { id: string; name?: string; category?: string }; maxVariant: number }>();
  for (const row of rows) {
    const base = row.id.split("__")[0]!;
    const variant = Number(/(?:__v(\d+))?$/.exec(row.id)?.[1] ?? 0);
    const prior = byBase.get(base);
    if (!prior || variant > prior.maxVariant) byBase.set(base, { row, maxVariant: variant });
  }
  return {
    version: "perfectman-behavior-registry-v1",
    source: "focused test slice",
    mode: "mock",
    scenarios: [...byBase.entries()].map(([base, { row, maxVariant }]) => ({
      id: base,
      name: row.name ?? base,
      category: row.category ?? "test",
      status: "active",
      seedVariants: maxVariant + 1,
      runs: Array.from({ length: maxVariant + 1 }, (_, variant) => ({ id: `${base}__v${variant}`, mode: "mock" })),
    })),
    exclusions: [],
  };
};
const registryArg = (rep: unknown) => ["--registry", tmp("registry.json", registryForRows((rep as { perScenario?: Array<{ id: string; name?: string; category?: string }> }).perScenario ?? []))];

describe("the two core-slice scenes the engine and zero pulses cannot be told apart on, run for real", () => {
  const SCENES = ["v1_casual_chat", "calibration_quiet_room", "v1_exclusion_inferred"];
  const core = BENCH_SLICES.core;
  const committed = JSON.parse(readFileSync(BLIND_SPOTS, "utf8")) as {
    indistinctFromZeroPulses: Array<{ scenario: string; reason: string }>;
    insensitiveToMechanismOff: Array<{ mechanism: string; reason: string }>;
  };

  it("are both in the small core review slice", () => {
    expect(core).toContain("v1_casual_chat");
    expect(core).toContain("calibration_quiet_room");
  });

  it("fail the floor with no ledger, pass it with the committed ledger, and leave v1_exclusion_inferred alone", async () => {
    const eng = await runBehavior({ scenarios: SCENES, drama: false });
    const zero = await runBehavior({ scenarios: SCENES, drama: false, pulseLimit: 0 });
    const failedOf = (r: typeof eng, scene: string) =>
      r.perScenario.filter((s) => s.id.startsWith(`${scene}__`)).map((s) => (s.signalsFailed ?? []).map((f) => f.signal));
    for (const scene of ["v1_casual_chat", "calibration_quiet_room"]) {
      expect(failedOf(eng, scene), scene).toEqual(failedOf(zero, scene));
      expect(failedOf(eng, scene).every((f) => f.length === 1 && f[0] === '{"kind":"event_committed","eventType":"message_sent"}'), scene).toBe(true);
    }
    expect(failedOf(eng, "v1_exclusion_inferred")).not.toEqual(failedOf(zero, "v1_exclusion_inferred"));

    const args = [tmp("engine.json", eng), tmp("floor.json", zero)];
    const bare = exec(FLOOR, ["--blind-spots", tmp("spots.json", NO_BLIND_SPOTS), ...registryArg(eng), ...args]);
    expect(bare.code).toBe(1);
    expect(bare.out).toContain("so no signal tells the two apart: calibration_quiet_room, v1_casual_chat");
    expect(bare.out).toContain("scenes the arms tell apart: 1 of 3   runs: 3 of 11");
    const declared = exec(FLOOR, [...registryArg(eng), ...args]);
    expect(declared.code).toBe(0);
    expect(declared.out).toContain("2 scene(s) fail the same signals in both arms, allowed by the blind-spots ledger");
  }, 60_000);

  it("the committed blind-spots ledger names only scenes in the registry and stages the engine can switch off", async () => {
    const ids = new Set(SCENARIO_REGISTRY.map((s) => s.id));
    for (const entry of committed.indistinctFromZeroPulses) expect(ids.has(entry.scenario), entry.scenario).toBe(true);
    const { ENGINE_ABLATIONS } = await import("@perfectman/engine");
    for (const entry of committed.insensitiveToMechanismOff) expect(ENGINE_ABLATIONS as readonly string[]).toContain(entry.mechanism);
  });
});

describe("the mechanism-off check (scripts/ci/check-bench-mechanism.mjs)", () => {
  const probeStates = (passes: number) => Array.from({ length: 8 }, (_, i) => ({ probe: `probe-${i}`, verdict: i < passes ? ("pass" as const) : ("fail" as const) }));
  const row = (id: string, probePasses: number, failed?: unknown) => ({ ...(failed ? failing(id, failed) : clean(id)), probePasses, probeTotal: 8, probeStates: probeStates(probePasses) });
  const engine = { ...report([row("a__v0", 8), row("b__v0", 8)], 1) };
  const offOf = (perScenario: unknown[], extra: Record<string, unknown> = { mechanismOff: ["inhibitions"] }) => ({ ...report(perScenario, 1), probePassRate: 0.9, ...extra });
  const insensitive = (mechanisms: string[], reason = "no expected signal depends on this stage") =>
    ["--blind-spots", tmp("spots.json", { insensitiveToMechanismOff: mechanisms.map((mechanism) => ({ mechanism, reason })) })];
  const mech = (eng: unknown, off: unknown, ...flags: string[]) => exec(MECHANISM, [...flags, ...registryArg(eng), tmp("engine.json", eng), tmp("off.json", off)]);

  it("passes when switching the stage off changes some run's failed signals", () => {
    const m = mech(engine, offOf([row("a__v0", 7, SIG), row("b__v0", 8)]), ...insensitive([]));
    expect(m.code).toBe(0);
    expect(m.out).toContain("runs whose failed signals changed: 1 of 2");
    expect(m.out).not.toContain("KNOWN LIMITATION");
  });

  it("fails when runs change and no run's failed signals do, because the gate reads only those", () => {
    const m = mech(engine, offOf([row("a__v0", 6), row("b__v0", 8)]), ...insensitive([]));
    expect(m.code).toBe(1);
    expect(m.out).toContain("runs changed in a recorded field: 1 of 2");
    expect(m.out).toContain("the gate cannot tell the engine from an engine without it");
  });

  it("passes that case when the stage is declared, and says it is a limitation with the reason", () => {
    const m = mech(engine, offOf([row("a__v0", 6), row("b__v0", 8)]), ...insensitive(["inhibitions"]));
    expect(m.code).toBe(0);
    expect(m.out).toContain("KNOWN LIMITATION, allowed by the blind-spots ledger: the gate does not respond to inhibitions being off");
    expect(m.out).toContain("no expected signal depends on this stage");
  });

  it("fails on a declared stage whose removal now changes a failed signal, so the ledger cannot outlive the fix", () => {
    const m = mech(engine, offOf([row("a__v0", 7, SIG), row("b__v0", 8)]), ...insensitive(["inhibitions"]));
    expect(m.code).toBe(1);
    expect(m.out).toContain("ledger entry for inhibitions is stale");
  });

  it("does not call a declared stage stale when one variant of a scene changes and another does not, and prints the change", () => {
    const eng = report([row("a__v0", 8), row("a__v1", 8), row("b__v0", 8)], 1);
    const m = mech(eng, offOf([row("a__v0", 7, SIG), row("a__v1", 8), row("b__v0", 8)]), ...insensitive(["inhibitions"]));
    expect(m.code).toBe(0);
    expect(m.out).toContain("runs whose failed signals changed: 1 of 3");
    expect(m.out).toContain("scenes that fail more in every variant: 0");
    expect(m.out).toContain("KNOWN LIMITATION");
    expect(m.out).toContain("NOTE: 1 run(s) fail different signals with inhibitions off (a__v0)");
  });

  it("does not call a declared stage stale when a run stops failing a signal or fails a different one", () => {
    const OTHER = { kind: "event_committed", eventType: "message_sent" };
    const eng = report([row("a__v0", 8, SIG), row("b__v0", 8, SIG)], 0.5);
    const m = mech(eng, offOf([row("a__v0", 7), row("b__v0", 7, OTHER)]), ...insensitive(["inhibitions"]));
    expect(m.code).toBe(0);
    expect(m.out).toContain("runs whose failed signals changed: 2 of 2");
    expect(m.out).toContain("NOTE: 2 run(s)");
  });

  it("calls a declared stage stale when every variant of a scene fails more with it off, and names the scene", () => {
    const eng = report([row("a__v0", 8), row("a__v1", 8), row("b__v0", 8)], 1);
    const m = mech(eng, offOf([row("a__v0", 7, SIG), row("a__v1", 7, SIG), row("b__v0", 8)]), ...insensitive(["inhibitions"]));
    expect(m.code).toBe(1);
    expect(m.out).toContain("scenes that fail more in every variant: 1 (a)");
    expect(m.out).toContain("ledger entry for inhibitions is stale: every variant of a now fails more signals with it off");
    expect(m.out).not.toContain("KNOWN LIMITATION");
  });

  it("still passes an undeclared stage on one changed run: the stale rule is the only one that asks for a whole scene", () => {
    const eng = report([row("a__v0", 8), row("a__v1", 8)], 1);
    const m = mech(eng, offOf([row("a__v0", 7, SIG), row("a__v1", 8)]), ...insensitive([]));
    expect(m.code).toBe(0);
  });

  it("fails when nothing recorded changes, declared or not: the stage was not switched off", () => {
    const m = mech(engine, offOf([row("a__v0", 8), row("b__v0", 8)]), ...insensitive(["inhibitions"]));
    expect(m.code).toBe(1);
    expect(m.out).toContain("changed nothing the report records");
  });

  it("refuses a report made without --mechanism-off, a pulse-limited report, different runs, and an entry with no reason", () => {
    expect(mech(engine, offOf([row("a__v0", 6), row("b__v0", 8)], {})).out).toContain("--mechanism-off <stage>");
    expect(mech(engine, offOf([row("a__v0", 6), row("b__v0", 8)], { mechanismOff: ["inhibitions"], pulseLimit: 0 })).out).toContain("no --pulse-limit");
    const short = mech(engine, offOf([row("a__v0", 6)]));
    expect(short.code).toBe(1);
    expect(short.out).toContain("different runs");
    expect(mech(engine, offOf([row("a__v0", 6), row("b__v0", 8)]), ...insensitive(["inhibitions"], "")).code).toBe(2);
  });

  it("switching inhibitions off for real changes what a run records and leaves its failed signals as they were", async () => {
    const scenes = ["motive_flirting", "edge_public_mock"];
    const eng = await runBehavior({ scenarios: scenes, drama: false });
    const off = await runBehavior({ scenarios: scenes, drama: false, mechanismOff: ["inhibitions"] });
    const args = [...registryArg(eng), tmp("engine.json", eng), tmp("off.json", off)];
    const bare = exec(MECHANISM, ["--blind-spots", tmp("spots.json", NO_BLIND_SPOTS), ...args]);
    expect(bare.out).toContain("runs whose failed signals changed: 0 of");
    expect(bare.out).not.toContain("runs changed in a recorded field: 0 of");
    expect(bare.code).toBe(1);
    expect(exec(MECHANISM, args).code).toBe(0);
  }, 60_000);
});
