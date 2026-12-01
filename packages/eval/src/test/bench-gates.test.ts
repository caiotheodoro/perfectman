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
const failing = (id: string, signal: unknown = SIG) => ({ id, signalPassRate: 0.5, signalsPassed: 1, signalsTotal: 2, signalsFailed: [{ signal: JSON.stringify(signal), detail: `${id} fell` }] });
const clean = (id: string) => ({ id, signalPassRate: 1, signalsPassed: 2, signalsTotal: 2 });
const report = (perScenario: unknown[], signalPassRate: number) => ({ version: "behavior-report-v1", scenariosRun: perScenario.length, scenariosFailed: 0, signalPassRate, probePassRate: 1, perScenario });
const ledger = (runs: string[], signal: unknown = SIG, reason = "inside the mock's dice spread") => ({ knownFailures: runs.length ? [{ runs, signal, reason }] : [] });

describe("the bench gate's known-failures ledger", () => {
  const gate = (rep: unknown, led: unknown) => exec(GATE, ["--known-failures", tmp("ledger.json", led), tmp("bench.json", rep)]);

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
  const half = (id: string) => ({ id, signalPassRate: 0.5, signalsPassed: 1, signalsTotal: 2 });
  const floor = (eng: unknown, flo: unknown, ...flags: string[]) => exec(FLOOR, [...flags, tmp("engine.json", eng), tmp("floor.json", flo)]);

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
});
