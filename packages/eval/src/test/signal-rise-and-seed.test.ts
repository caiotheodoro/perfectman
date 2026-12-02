import { describe, it, expect } from "vitest";
import type { AgentState, CommittedEvent, ExpectedSignal, SocialEmotions } from "@perfectman/shared";
import { DEFAULT_EMOTION_RISE_DELTA, agent, channel, scene } from "@perfectman/shared";
import { checkExpectedSignals, isScenarioSeedEvent } from "../run/signal-checker.js";
import { ScenarioRunner } from "../run/scenario-runner.js";

const SCENARIO = scene({
  id: "rise_test",
  category: "v1_behavior",
  name: "Rise and seed",
  description: "test",
  agents: [agent("ana", "lara"), agent("bia", "vasco")],
  channels: [channel("ch_geral", "#geral", ["ana", "bia"], "public_channel")],
  expectedSignals: [],
});

const social = (over: Partial<SocialEmotions>): SocialEmotions => ({
  jealousy: 0, envy: 0, humiliation: 0, pride: 0, shame: 0, affection: 0,
  resentment: 0, suspicion: 0, admiration: 0, contempt: 0, neediness: 0,
  socialAnxiety: 0, fearOfExclusion: 0, desireForStatus: 0, desireForIntimacy: 0,
  ...over,
});

function check(sig: ExpectedSignal, final: number, seeded: number | undefined, events: CommittedEvent[] = []) {
  const states = new Map<string, AgentState>([["ana", { socialEmotions: social({ fearOfExclusion: final }) } as AgentState]]);
  const initialSocial = seeded === undefined ? undefined : new Map([["ana", social({ fearOfExclusion: seeded })]]);
  return checkExpectedSignals({ ...SCENARIO, expectedSignals: [sig] }, events, states, () => 0, { initialSocial })[0]!;
}

const rises: ExpectedSignal = { kind: "emotion_rises", agentId: "ana", field: "fearOfExclusion", min: 0.3 };
const stays: ExpectedSignal = { kind: "emotion_stays", agentId: "ana", field: "fearOfExclusion", min: 0.3 };

describe("emotion_rises", () => {
  it("passes when the emotion ends above its seed and above the floor", () => {
    const out = check(rises, 0.68, 0.41);
    expect(out.passed).toBe(true);
    expect(out.detail).toContain("seeded 0.410");
    expect(out.detail).toContain("delta +0.270");
  });

  it("fails an emotion that fell from its seed while staying above the floor; emotion_stays passes the same run", () => {
    expect(check(rises, 0.58, 0.97).passed).toBe(false);
    expect(check(stays, 0.58, 0.97).passed).toBe(true);
  });

  it("fails an emotion that did not move, which is what a run of zero pulses produces", () => {
    expect(check(rises, 0.41, 0.41).passed).toBe(false);
  });

  it("fails a rise that ends under the floor", () => {
    expect(check(rises, 0.2, 0.05).passed).toBe(false);
  });

  it("uses minDelta when the signal sets one, and the default otherwise", () => {
    expect(check(rises, 0.5, 0.5 - DEFAULT_EMOTION_RISE_DELTA * 2).passed).toBe(true);
    expect(check({ ...rises, minDelta: 0.2 }, 0.5, 0.4).passed).toBe(false);
    expect(check({ ...rises, minDelta: 0.2 }, 0.65, 0.4).passed).toBe(true);
  });

  it("fails rather than fall back to a floor test when no seeded value was given", () => {
    const out = check(rises, 0.9, undefined);
    expect(out.passed).toBe(false);
    expect(out.detail).toContain("no seeded value");
  });
});

describe("event_committed and seeded history", () => {
  const ev = (id: string, type: CommittedEvent["type"], reason: "scenario_seed" | "public"): CommittedEvent => ({
    id,
    simulationId: "rise_test",
    channelId: "ch_geral",
    actorId: "ana",
    type,
    payload: {},
    createdAt: 1,
    pulseIndex: 0,
    sourceEventIds: [],
    emotionalSalience: "low",
    visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: reason },
  });
  const sig: ExpectedSignal = { kind: "event_committed", eventType: "message_sent" };

  it("does not count the history the scenario seeded", () => {
    const out = check(sig, 0, 0, [ev("s1", "message_sent", "scenario_seed"), ev("r1", "reply_sent", "public")]);
    expect(out.passed).toBe(false);
    expect(out.detail).toContain("committed 0 by the run");
    expect(out.detail).toContain("1 seeded not counted");
  });

  it("counts an event the run committed", () => {
    expect(check(sig, 0, 0, [ev("s1", "message_sent", "scenario_seed"), ev("r1", "message_sent", "public")]).passed).toBe(true);
    expect(check({ ...sig, min: 2 }, 0, 0, [ev("s1", "message_sent", "scenario_seed"), ev("r1", "message_sent", "public")]).passed).toBe(false);
  });
});

describe("a run of zero pulses (the bench floor)", () => {
  it("commits nothing but the seeded history, leaves the seed untouched, and so fails both a rise and an event_committed", async () => {
    const { getScenario } = await import("@perfectman/shared");
    const scenario = getScenario("v1_exclusion_inferred")!;
    const floor = await ScenarioRunner.run(scenario, { llmMode: "mock", pulseLimit: 0 });
    expect(floor.events.length).toBe(scenario.priorEvents.length);
    expect(floor.events.every(isScenarioSeedEvent)).toBe(true);
    const risesAtFloor = floor.signalResults.filter((r) => r.signal.includes('"emotion_rises"'));
    expect(risesAtFloor.length).toBe(1);
    expect(risesAtFloor[0]!.passed).toBe(false);
    expect(risesAtFloor[0]!.detail).toContain("delta +0.000");

    const run = await ScenarioRunner.run(scenario, { llmMode: "mock" });
    expect(run.signalResults.find((r) => r.signal.includes('"emotion_rises"'))!.passed).toBe(true);
  });
});
