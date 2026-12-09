import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { SCENARIO_REGISTRY, expandVariants } from "@perfectman/shared";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const GATE = join(ROOT, "scripts/ci/check-bench-gate.mjs");
const FLOOR = join(ROOT, "scripts/ci/check-bench-floor.mjs");
const LEDGER = join(ROOT, "scripts/ci/bench-known-failures.json");
const BLIND_SPOTS = join(ROOT, "scripts/ci/bench-known-blind-spots.json");

const tmp = (name: string, value: unknown): string => {
  const file = join(mkdtempSync(join(tmpdir(), "bench-gates-")), name);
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
const ledger = (runs: string[], signal: unknown = SIG, reason = "inside the mock's dice spread") => ({ knownFailures: runs.length ? [{ runs, signal, reason }] : [] });

/** Exact slice registry for these focused gate tests; the committed full-registry contract is tested separately. */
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

describe("the bench gate's known-failures ledger", () => {
  const gate = (rep: unknown, led: unknown) => exec(GATE, ["--known-failures", tmp("ledger.json", led), ...registryArg(rep), tmp("bench.json", rep)]);

  it("fails on a failed signal the ledger does not list, naming the run", () => {
    const g = gate(report([failing("a__v0"), clean("b__v0")], 0.75), ledger([]));
    expect(g.code).toBe(1);
    expect(g.out).toContain("outside the known-failures ledger");
    expect(g.out).toContain("a__v0 fell");
  });

  it("passes when every failed signal is listed, prints each one, and still prints the real pass rate", () => {
    const g = gate(report([failing("a__v0"), clean("b__v0")], 0.75), ledger(["a__v0"]));
    expect(g.code).toBe(0);
    expect(g.out).toContain("signal pass 75.0%");
    expect(g.out).toContain("1 signal failure(s) allowed by the known-failures ledger");
    expect(g.out).toContain("a__v0 fell");
  });

  it("matches a signal whatever its key order, and not a different signal on the same run", () => {
    const reordered = { min: 0.6, field: "resentment", agentId: "ana", kind: "emotion_stays" };
    expect(gate(report([failing("a__v0")], 0.5), ledger(["a__v0"], reordered)).code).toBe(0);
    expect(gate(report([failing("a__v0")], 0.5), ledger(["a__v0"], { ...SIG, min: 0.5 })).code).toBe(1);
  });

  it("fails on a ledger entry whose signal has started passing, so the ledger cannot outlive the failure", () => {
    const g = gate(report([clean("a__v0")], 1), ledger(["a__v0"]));
    expect(g.code).toBe(1);
    expect(g.out).toContain("no longer fail");
  });

  it("ignores ledger entries for runs the report does not contain (a slice run)", () => {
    expect(gate(report([clean("b__v0")], 1), ledger(["a__v0"])).code).toBe(0);
  });

  it("refuses a ledger entry with no reason", () => {
    const g = gate(report([failing("a__v0")], 0.5), ledger(["a__v0"], SIG, " "));
    expect(g.code).toBe(2);
    expect(g.out).toContain("needs runs, signal and a reason");
  });

  it("the committed ledger names only runs and signals that exist in the registry", () => {
    const runs = new Map(expandVariants([...SCENARIO_REGISTRY], 7).map((s) => [s.id, s]));
    const committed = JSON.parse(readFileSync(LEDGER, "utf8")) as { knownFailures: Array<{ runs: string[]; signal: Record<string, unknown>; reason: string }> };
    const canon = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    for (const entry of committed.knownFailures) {
      for (const run of entry.runs) {
        const scenario = runs.get(run);
        expect(scenario, `ledger run ${run}`).toBeDefined();
        expect(scenario!.expectedSignals.map(canon), `ledger signal on ${run}`).toContain(canon(entry.signal));
      }
    }
  });
});

describe("the zero-pulse floor check (scripts/ci/check-bench-floor.mjs)", () => {
  const kinds = (eventPassed: number) => ({ event_committed: { passed: eventPassed, total: 2 }, no_llm_failures: { passed: 2, total: 2 } });
  const engine = { ...report([clean("a__v0"), clean("b__v0")], 1), signalsByKind: kinds(2) };
  const floorOf = (perScenario: unknown[], eventPassed: number, pulseLimit = 0) => ({ ...report(perScenario, 0.5), pulseLimit, signalsByKind: kinds(eventPassed) });
  const MESSAGE_SENT = { kind: "event_committed", eventType: "message_sent" };
  const half = (id: string) => failing(id, MESSAGE_SENT);
  const floor = (eng: unknown, flo: unknown, ...flags: string[]) => exec(FLOOR, [...flags, ...registryArg(eng), tmp("engine.json", eng), tmp("floor.json", flo)]);
  const spots = (scenes: string[], reason = "the scene's only failing signal fails in both arms") =>
    ["--blind-spots", tmp("spots.json", { indistinctFromZeroPulses: scenes.map((scenario) => ({ scenario, reason })) })];
  /** The two core-slice scenes as they run today: every variant fails message_sent, and only that, in both arms. */
  const CASUAL = ["v1_casual_chat__v0", "v1_casual_chat__v1", "v1_casual_chat__v2"];
  const QUIET = [0, 1, 2, 3, 4].map((v) => `calibration_quiet_room__v${v}`);
  const coreEngine = { ...report([...CASUAL, ...QUIET].map((id) => half(id)).concat(clean("v1_exclusion_inferred__v0") as never), 0.5), signalsByKind: kinds(1) };
  const coreFloor = floorOf([...CASUAL, ...QUIET].map((id) => half(id)).concat(half("v1_exclusion_inferred__v0")), 0);

  it("passes when no scene passes everything at zero pulses, and reports both rates for both arms", () => {
    const f = floor(engine, floorOf([half("a__v0"), half("b__v0")], 0));
    expect(f.code).toBe(0);
    expect(f.out).toContain("engine 100.0% (4/4)   zero pulses 50.0% (2/4)");
    expect(f.out).toContain("engine 100.0% (2/2)   zero pulses 0.0% (0/2)");
  });

  it("fails and names a scene whose every signal passes with zero pulses run", () => {
    const f = floor(engine, floorOf([clean("a__v0"), half("b__v0")], 1));
    expect(f.code).toBe(1);
    expect(f.out).toContain("do not test the engine: a");
  });

  it("a scene counts as passing only when every one of its variants does", () => {
    const eng = { ...report([clean("a__v0"), clean("a__v1")], 1), signalsByKind: kinds(2) };
    expect(floor(eng, floorOf([clean("a__v0"), half("a__v1")], 1)).code).toBe(0);
  });

  it("accepts a declared null scene through --allow-null, and rejects an id that is not in the report", () => {
    const flo = floorOf([clean("a__v0"), half("b__v0")], 1);
    expect(floor(engine, flo, "--allow-null", "a").code).toBe(0);
    expect(floor(engine, flo, "--allow-null", "a,zzz").code).toBe(1);
  });

  it("refuses a floor report that was not run at zero pulses, and reports that cover different runs", () => {
    const { pulseLimit: _dropped, ...fullRun } = floorOf([half("a__v0"), half("b__v0")], 0);
    expect(floor(engine, fullRun).out).toContain("--pulse-limit 0");
    expect(floor(engine, floorOf([half("a__v0"), half("b__v0")], 0, 3)).code).toBe(1);
    const f = floor(engine, floorOf([half("a__v0")], 0));
    expect(f.code).toBe(1);
    expect(f.out).toContain("different runs");
  });

  it("fails v1_casual_chat and calibration_quiet_room, whose failed signals are the same with and without the engine", () => {
    const f = floor(coreEngine, coreFloor, ...spots([]));
    expect(f.code).toBe(1);
    expect(f.out).toContain("2 scene(s) fail exactly the same signals with zero pulses run as with the engine");
    expect(f.out).toContain("calibration_quiet_room, v1_casual_chat");
    expect(f.out).not.toContain("v1_exclusion_inferred,");
    expect(f.out).toContain("scenes the arms tell apart: 1 of 3   runs: 1 of 9");
  });

  it("still fails when only one of the two scenes is declared, and names the other", () => {
    const f = floor(coreEngine, coreFloor, ...spots(["v1_casual_chat"]));
    expect(f.code).toBe(1);
    expect(f.out).toContain("1 scene(s) fail exactly the same signals");
    expect(f.out).toContain("apart: calibration_quiet_room");
  });

  it("passes when both scenes are declared in the blind-spots ledger, and prints each with its reason", () => {
    const f = floor(coreEngine, coreFloor, ...spots(["v1_casual_chat", "calibration_quiet_room"]));
    expect(f.code).toBe(0);
    expect(f.out).toContain("2 scene(s) fail the same signals in both arms, allowed by the blind-spots ledger");
    expect(f.out).toContain("v1_casual_chat: the scene's only failing signal fails in both arms");
    expect(f.out).toContain("calibration_quiet_room: the scene's only failing signal fails in both arms");
  });

  it("does not call a scene indistinct when one variant fails a different signal in the two arms", () => {
    const eng = { ...report(CASUAL.map((id) => half(id)), 0.5), signalsByKind: kinds(0) };
    const flo = floorOf([half(CASUAL[0]!), half(CASUAL[1]!), failing(CASUAL[2]!, { kind: "private_channel_created" })], 0);
    expect(floor(eng, flo, ...spots([])).code).toBe(0);
  });

  it("compares signals whatever their key order", () => {
    const eng = { ...report([failing("v1_casual_chat__v0", { eventType: "message_sent", kind: "event_committed" })], 0.5), signalsByKind: kinds(0) };
    const f = floor(eng, floorOf([half("v1_casual_chat__v0")], 0), ...spots([]));
    expect(f.code).toBe(1);
    expect(f.out).toContain("apart: v1_casual_chat");
  });

  it("fails on a blind-spots entry for a scene the arms now tell apart, so the ledger cannot outlive the fix", () => {
    const fixed = { ...report([...CASUAL.map((id) => clean(id)), ...QUIET.map((id) => half(id))], 0.75), signalsByKind: kinds(1) };
    const f = floor(fixed, floorOf([...CASUAL, ...QUIET].map((id) => half(id)), 0), ...spots(["v1_casual_chat", "calibration_quiet_room"]));
    expect(f.code).toBe(1);
    expect(f.out).toContain("stale, the arms now differ on: v1_casual_chat");
  });

  it("ignores a blind-spots entry for a scene the report does not contain, and refuses one with no reason", () => {
    expect(floor(engine, floorOf([half("a__v0"), half("b__v0")], 0), ...spots(["v1_casual_chat"])).code).toBe(0);
    const f = floor(coreEngine, coreFloor, ...spots(["v1_casual_chat"], " "));
    expect(f.code).toBe(2);
    expect(f.out).toContain("needs a scenario and a reason");
  });

  it("fails when a run failed a signal and the report does not name it, in either arm", () => {
    const unnamed = (id: string) => ({ id, signalPassRate: 0.5, signalsPassed: 1, signalsTotal: 2 });
    const eng = { ...report([clean("a__v0")], 1), signalsByKind: kinds(1) };
    const f = floor(eng, floorOf([unnamed("a__v0")], 0), ...spots([]));
    expect(f.code).toBe(1);
    expect(f.out).toContain("failed a signal without naming it");
    const g = floor({ ...report([unnamed("a__v0")], 0.5), signalsByKind: kinds(0) }, floorOf([half("a__v0")], 0), ...spots([]));
    expect(g.code).toBe(1);
  });

  it("names the two signal kinds the mock cannot fail", async () => {
    const mod = (await import(pathToFileURL(FLOOR).href)) as { MOCK_INVARIANT_KINDS: string[] };
    expect(mod.MOCK_INVARIANT_KINDS).toEqual(["no_llm_failures", "forbidden_phrase_absent"]);
  });
});

describe("the README's bench figures", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const scenes = SCENARIO_REGISTRY.length;
  const runs = expandVariants([...SCENARIO_REGISTRY], 7).length;
  const signals = expandVariants([...SCENARIO_REGISTRY], 7).reduce((n, s) => n + s.expectedSignals.filter((x) => !x.liveOnly).length, 0);
  const known = (JSON.parse(readFileSync(LEDGER, "utf8")) as { knownFailures: Array<{ runs: string[] }> }).knownFailures.reduce((n, e) => n + e.runs.length, 0);

  it("states the scene and run counts the registry has", () => {
    expect(readme).toContain(`${scenes} scenes, ${runs} deterministic runs`);
  });

  it("states the signal count and the number of known failures the ledger holds", () => {
    expect(readme).toContain(`${signals - known} of ${signals} signals pass`);
    expect(readme).toContain(`${known} known failures`);
  });

  it("states the number of blind spots the ledger holds", () => {
    const spots = JSON.parse(readFileSync(BLIND_SPOTS, "utf8")) as { indistinctFromZeroPulses: unknown[]; insensitiveToMechanismOff: Array<{ mechanism: string }> };
    expect(readme).toContain(`${spots.indistinctFromZeroPulses.length} scenes fail the same signals whether or not the engine runs`);
    expect(readme).toContain(`switching off ${spots.insensitiveToMechanismOff.length} engine stage (${spots.insensitiveToMechanismOff.map((e) => e.mechanism).join(", ")}) does not make any scene fail more in every variant`);
  });
});
