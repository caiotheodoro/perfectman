/**
 * Stage wiring through `runEngineStep`.
 *
 * Rumination, the lurking override and the decision's use of inhibitions each have unit tests of
 * their own function or none, and no test that the step calls them. Removing any of the three from
 * the step left every engine test green. Each case below states what the stage's own contract says
 * the step must return and compares two steps that differ in one input.
 */
import { describe, it, expect } from "vitest";
import type { AgentState, EngineSnapshot, RateLimitStatus, SeededRng, WorldSignals } from "@perfectman/shared";
import { buildNoOpInhibitionScenario, createSeededRng } from "@perfectman/shared";
import { runEngineStep } from "../step/run-engine-step.js";

const WORLD: WorldSignals = {
  highArousalNearby: true,
  averageChannelArousal: 0.7,
  activeAgentCount: 3,
  timeSinceLastPublicMessage: 30,
  channelMessageRatePerMinute: 2,
  recentTopicShift: false,
};

const rateLimit = (agentId: string): RateLimitStatus => ({
  agentId,
  messagesThisMinute: 0,
  privateChannelsCreated: 0,
  lastActionAt: null,
  lastRuminationPulse: null,
  arrivalPulse: null,
  blocked: false,
});

/** A dice that always lands on `value`. Rumination fires when the draw is at or below its probability (0.15 to 0.70). */
const fixedRng = (value: number): SeededRng => ({ next: () => value, nextInt: () => 0, seed: 0 });

/** One agent at pulse 4 of the shared no-op-inhibition fixture, with the scene's events unread. */
function snapshotFor(id: "dario" | "vasco", overrides: Partial<EngineSnapshot> = {}, agent: Partial<AgentState> = {}): EngineSnapshot {
  const s = buildNoOpInhibitionScenario();
  const state = { ...s.agentStates[id], ...agent };
  return {
    pulseIndex: 4,
    simulation: s.simulation,
    recentEventsWindow: s.committedEvents,
    agentState: state,
    persona: s.personas[id],
    channels: s.channels,
    channelMembership: s.memberships,
    relationalStates: state.relationalStates,
    worldSignals: WORLD,
    rateLimitStatus: rateLimit(id),
    dt: 3,
    rng: createSeededRng(42),
    now: 1_700_000_000_000,
    ...overrides,
  };
}

const HOLDS = ["no_op", "delay", "memory_only"];
const INTENSITY = { low: 1, medium: 2, high: 3, overwhelming: 4 } as const;
const STRENGTH = { low: 1, medium: 2, high: 3 } as const;

describe("rumination is reached through the step", () => {
  // Contract (apply-rumination.ts): with no new event, outside the cooldown and on a draw at or
  // below the probability, unresolved resentment and suspicion are multiplied by 1.08 and the
  // pulse is recorded. With a new event it never fires.
  const brooding = (rng: SeededRng, events: EngineSnapshot["recentEventsWindow"] = []) => {
    const base = snapshotFor("dario");
    const other = [...base.agentState.relationalStates.keys()][0] ?? "tomas";
    const rel = base.agentState.relationalStates.get(other);
    const relationalStates = new Map(base.agentState.relationalStates);
    relationalStates.set(other, {
      targetAgentId: other,
      trust: -0.5, affection: 0, attraction: 0, admiration: 0, envy: 0, comfort: 0, threat: 0.3, curiosity: 0,
      desireForCloseness: 0, desireForDistance: 0.4, interactionCount: 3,
      lastInteractionAt: null, lastPositiveAt: null, lastNegativeAt: 1_700_000_000_000,
      ...rel,
      resentment: 0.5,
      suspicion: 0.5,
    });
    const snapshot = snapshotFor("dario", { recentEventsWindow: events, pulseIndex: 20, rng }, { relationalStates, lastRuminationPulse: null });
    return { result: runEngineStep(snapshot), other };
  };

  it("a low draw with nothing new intensifies resentment and suspicion and records the pulse", () => {
    const fired = brooding(fixedRng(0));
    const quiet = brooding(fixedRng(0.99));
    expect(quiet.result.emotionDelta.ruminationApplied).toBe(false);
    expect(quiet.result.updatedAgentState.lastRuminationPulse).toBeNull();
    expect(fired.result.emotionDelta.ruminationApplied).toBe(true);
    expect(fired.result.updatedAgentState.lastRuminationPulse).toBe(20);
    const after = fired.result.updatedAgentState.relationalStates.get(fired.other)!;
    const without = quiet.result.updatedAgentState.relationalStates.get(quiet.other)!;
    expect(after.resentment).toBeCloseTo(without.resentment * 1.08, 10);
    expect(after.suspicion).toBeCloseTo(without.suspicion * 1.08, 10);
  });

  it("the same low draw does nothing when there is a new event to process", () => {
    const withEvents = brooding(fixedRng(0), snapshotFor("dario").recentEventsWindow);
    expect(withEvents.result.newEvents.length).toBeGreaterThan(0);
    expect(withEvents.result.emotionDelta.ruminationApplied).toBe(false);
    expect(withEvents.result.updatedAgentState.lastRuminationPulse).toBeNull();
  });
});

describe("the lurking override is applied by the step", () => {
  // Contract (run-engine-step.ts, "Lurking personas lurk"): unless directly addressed, a lurking
  // agent whose decision is anything other than no_op or memory_only records silence instead.
  it("an agent that would be consulted as an active member stays silent as a lurker, and says why", () => {
    const active = runEngineStep(snapshotFor("dario", {}, { presence: "active" }));
    const lurking = runEngineStep(snapshotFor("dario", {}, { presence: "lurking" }));
    // Precondition of the case: without the override this agent is consulted.
    expect(active.decision.outcome).toBe("act");
    expect(active.decision.needsLLM).toBe(true);
    expect(lurking.decision.outcome).toBe("no_op");
    expect(lurking.decision.needsLLM).toBe(false);
    expect(lurking.decision.initiativeProceed).toBe(false);
    expect(lurking.decision.noOpReason).toBe("lurking_observer");
    expect(lurking.noOpRecord?.reason).toBe("lurking_observer");
    expect(lurking.operatorMetrics.llmCallsMade).toBe(0);
  });
});

describe("the decision reads the inhibitions the step computed", () => {
  // Contract (README; resolve-decision.ts rule 2): when the strongest inhibition is at least as
  // strong as the strongest pressure the agent holds; with no inhibition the same pressure acts.
  // No new event in the window, so the ADR-0017 consult on a hold does not apply.
  // Vasco and not Dario: Dario's provocation urge is overwhelming, which no inhibition can match.
  const settled = () => {
    const base = snapshotFor("vasco");
    const last = base.recentEventsWindow[base.recentEventsWindow.length - 1];
    return snapshotFor("vasco", {}, { lastProcessedEventId: last?.id ?? null });
  };

  it("holds with the inhibition stage on and acts on the same pressures with it off", () => {
    const full = runEngineStep(settled());
    const off = runEngineStep(settled(), { inhibitions: true });
    // Preconditions of the case.
    expect(full.newEvents).toEqual([]);
    expect(full.pressures.length).toBeGreaterThan(0);
    expect(full.inhibitions.length).toBeGreaterThan(0);
    expect(STRENGTH[full.inhibitions[0]!.strength]).toBeGreaterThanOrEqual(INTENSITY[full.pressures[0]!.intensity]);
    expect(off.pressures).toEqual(full.pressures);
    expect(off.inhibitions).toEqual([]);
    // The rule.
    expect(HOLDS).toContain(full.decision.outcome);
    expect(full.decision.needsLLM).toBe(false);
    expect(off.decision.outcome).toBe("act");
    expect(off.decision.needsLLM).toBe(true);
  });

  // The decision-gate experiment (experiments/decision-gate) rests on this flag. With the flag's
  // branch removed from the step, every test in the repository still passed; this one does not.
  it("holds with inhibitions shown to the decision and acts with them hidden from it alone, leaving them on the result", () => {
    const full = runEngineStep(settled());
    const hidden = runEngineStep(settled(), { inhibitionsDecisionOnly: true });
    // Preconditions of the case: the same pressures, an inhibition present, and a hold because of it.
    expect(full.newEvents).toEqual([]);
    expect(full.inhibitions.length).toBeGreaterThan(0);
    expect(HOLDS).toContain(full.decision.outcome);
    expect(full.decision.needsLLM).toBe(false);
    // What the flag must not touch: everything upstream of the decision, and what the provider reads.
    expect(hidden.pressures).toEqual(full.pressures);
    expect(hidden.inhibitions).toEqual(full.inhibitions);
    expect(hidden.perceptionPacket.translatedEmotionalState.inhibitionDescriptions).toEqual(
      full.perceptionPacket.translatedEmotionalState.inhibitionDescriptions,
    );
    expect(hidden.perceptionPacket.translatedEmotionalState.inhibitionDescriptions.length).toBeGreaterThan(0);
    // What it must change: the decision, which now matches the one taken with the stage off.
    const off = runEngineStep(settled(), { inhibitions: true });
    expect(hidden.decision.outcome).toBe("act");
    expect(hidden.decision.needsLLM).toBe(true);
    expect(hidden.operatorMetrics.llmCallsMade).toBe(1);
    expect(hidden.noOpRecord).toBeNull();
    expect(hidden.decision.outcome).toBe(off.decision.outcome);
    expect(hidden.decision.needsLLM).toBe(off.decision.needsLLM);
  });
});
