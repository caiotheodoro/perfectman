import { describe, expect, it } from "vitest";
import { runDramaProbes } from "../probes/drama.js";

type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
type Role = Extract<Ev, { kind: "act_reaction" }>["role"];
type BeatEv = Extract<Ev, { kind: "act_beat" }>;
type RateEvidence = {
  reactionActs: number;
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
  malformedReactionPayments: Array<{ actId: string; who: string; role: string; reaction: string; reason: string }>;
  sceneEvidenceConflicts: string[];
  outsideOpeningsActIds: string[];
  perScene: Record<string, { acts: number; windowMs: number; judged: boolean; openings: Array<{ openedBy: string; closedBy: string }> }>;
};

const EPOCH = 1_000_000;
const hotelAt = (atMs: number): number => EPOCH + atMs;
const deadline = (role: Role): number => (role === "target" ? 1500 : 3000);

const started = (actId: string, actor: string, verb: string, atMs: number, extra: Record<string, unknown> = {}): Ev =>
  ({ kind: "act_started", actId, verb, actor, intensity: 1, scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const contact = (actId: string, atMs: number, owed: Array<{ who: string; role: Role }>, witnesses: string[], extra: Record<string, unknown> = {}): BeatEv => ({
  kind: "act_beat",
  actId,
  beat: "contact",
  witnesses,
  owed: owed.map((d) => ({ ...d, dueAt: hotelAt(atMs) + deadline(d.role) })),
  scene: "3.1",
  room: "3",
  atMs,
  hotelAt: hotelAt(atMs),
  ...extra,
});
const reaction = (actId: string, who: string, role: Role, atMs: number, extra: Record<string, unknown> = {}): Ev =>
  ({ kind: "act_reaction", actId, who, role, reaction: "cmd:act", source: "planner", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const tableReaction = (actId: string, who: string, role: Role, atMs: number, label = "watch"): Ev =>
  ({ kind: "act_reaction", actId, who, role, reaction: label, source: "table", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs) });
const cut = (atMs: number, scene: string, prev: string): Ev => ({ kind: "scene_cut", atMs, scene, prev, revived: [], removed: [] });
const state = (atMs: number, scene: string): Ev => ({ kind: "drama_state", atMs, scene, optIn: [] });

const row = (events: Ev[], durationMs = 60_000) => runDramaProbes({ events, actorIds: ["ricardo", "otavio", "sofia", "ana"], durationMs }).find((r) => r.probe === "act-rate")!;
const evidence = (events: Ev[], durationMs = 60_000): RateEvidence => row(events, durationMs).evidence as RateEvidence;
const rejectionReasons = (ev: RateEvidence): string[] => ev.rejectedReactionExclusions.map((x) => x.reason);

const completeFixture = (extra: { triggerVerb?: string; owedWho?: string; witnesses?: string[]; reactionAt?: number } = {}): Ev[] => {
  const owedWho = extra.owedWho ?? "sofia";
  const witnesses = extra.witnesses ?? [owedWho];
  return [
    started("trigger", "ricardo", extra.triggerVerb ?? "insult", 1000, { with: "otavio" }),
    contact("trigger", 1100, [{ who: owedWho, role: "witness" }], witnesses),
    ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, owedWho, "cry", t)),
    reaction("trigger", owedWho, "witness", extra.reactionAt ?? 1500),
  ];
};

describe("issue #309 fourth-pass incomplete debt evidence fail-closed regression", () => {
  it("keeps the complete valid control green: exactly one owed witness response is exempted", () => {
    const r = row(completeFixture());
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions, malformed: ev.malformedReactionPayments }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 3,
      codes: [],
      reactionActs: 1,
      rejected: [],
      malformed: [],
    });
  });

  it("treats absent mandatory dueAt as malformed evidence that exempts nothing", () => {
    const events = completeFixture();
    delete (events[1] as BeatEv).owed[0]!.dueAt;
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({
      passed: false,
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      reasons: ["missing_debt_deadline"],
    });
    expect(ev.malformedReactionPayments).toEqual([{ actId: "trigger", who: "sofia", role: "witness", reaction: "cmd:act", reason: "missing_debt_deadline" }]);
  });

  it.each(["reaction", "candidate", "trigger-start", "beat"] as const)("treats absent mandatory hotel at on the %s as incomplete revision-2 evidence", (missing) => {
    const events = completeFixture();
    if (missing === "reaction") (events[6] as { hotelAt?: number }).hotelAt = undefined;
    if (missing === "candidate") (events[2] as { hotelAt?: number }).hotelAt = undefined;
    if (missing === "trigger-start") (events[0] as { hotelAt?: number }).hotelAt = undefined;
    if (missing === "beat") (events[1] as { hotelAt?: number }).hotelAt = undefined;
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    const expected = missing === "reaction" || missing === "beat" ? "debt_deadline_incomparable" : missing === "trigger-start" ? "missing_contract_clock" : "candidate_missing_contract_clock";
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({
      passed: false,
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      reasons: [expected],
    });
  });

  it.each([
    ["dueAt", (events: Ev[]) => { (events[1] as BeatEv).owed[0]!.dueAt = Infinity; }, "missing_debt_deadline"],
    ["beat at", (events: Ev[]) => { (events[1] as { hotelAt?: number }).hotelAt = Infinity; }, "debt_deadline_incomparable"],
    ["reaction at", (events: Ev[]) => { (events[6] as { hotelAt?: number }).hotelAt = Infinity; }, "debt_deadline_incomparable"],
    ["trigger at", (events: Ev[]) => { (events[0] as { hotelAt?: number }).hotelAt = Infinity; }, "missing_contract_clock"],
    ["candidate at", (events: Ev[]) => { (events[2] as { hotelAt?: number }).hotelAt = Infinity; }, "candidate_missing_contract_clock"],
  ] as const)("treats non-finite %s evidence as malformed rather than comparable clock evidence", (_label, mutate, reason) => {
    const events = completeFixture();
    mutate(events);
    const ev = evidence(events);
    expect({ reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({ reactionActs: 0, reasons: [reason] });
  });

  it("rejects a fully self-consistent fractional revision-2 clock as contractually impossible evidence", () => {
    const events = completeFixture();
    for (const event of events) (event as { hotelAt?: number }).hotelAt = ((event as { hotelAt?: number }).hotelAt ?? 0) + 0.5;
    (events[1] as BeatEv).owed[0]!.dueAt = ((events[1] as BeatEv).owed[0]!.dueAt ?? 0) + 0.5;
    const ev = evidence(events);
    expect({ reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({ reactionActs: 0, reasons: ["missing_debt_deadline"] });
  });

  it.each([
    ["reaction", 6],
    ["candidate", 2],
  ] as const)("rejects a strict wrapper/hotel clock-order inversion on the %s instead of choosing the favorable clock", (_label, index) => {
    const events = completeFixture();
    (events[index] as { atMs: number }).atMs = 500;
    const ev = evidence(events);
    expect({ reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({ reactionActs: 0, reasons: ["contract_clock_order_contradiction"] });
  });

  it.each(["trigger", "beat", "reaction", "candidate"] as const)("does not launder a missing explicit %s scene through the room fallback", (missing) => {
    const events = completeFixture();
    const index = missing === "trigger" ? 0 : missing === "beat" ? 1 : missing === "candidate" ? 2 : 6;
    delete (events[index] as { scene?: string }).scene;
    const ev = evidence(events);
    expect(ev.reactionActs).toBe(0);
    expect(rejectionReasons(ev)).toEqual(["scene_mismatch"]);
  });
});

describe("issue #309 fourth-pass impossible witness debt regression", () => {
  it("rejects a witness debtor absent from the same frame's witness set", () => {
    const r = row(completeFixture({ witnesses: [] }));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({ passed: false, measured: 4, reactionActs: 0, reasons: ["witness_not_in_witness_set"] });
    expect(ev.malformedReactionPayments.map((x) => x.reason)).toEqual(["witness_not_in_witness_set"]);
  });

  it("rejects the target principal as a witness debtor even when a hostile frame also labels it a witness", () => {
    const r = row(completeFixture({ owedWho: "otavio", witnesses: ["otavio"] }));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({ passed: false, measured: 4, reactionActs: 0, reasons: ["witness_debtor_is_target_principal"] });
  });

  it.each(["hug", "kiss"] as const)("rejects an impossible %s witness debt despite the choreography label", (verb) => {
    const r = row(completeFixture({ triggerVerb: verb }));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({
      passed: false,
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      reasons: ["witness_debt_impossible_for_verb"],
    });
  });

  it.each([
    ["trigger_target_required_missing", (events: Ev[]) => { delete (events[0] as { with?: string }).with; }],
    ["trigger_target_is_actor", (events: Ev[]) => { (events[0] as { with?: string }).with = "ricardo"; }],
    ["human_cannot_owe_reaction", () => completeFixture({ owedWho: "h:9", witnesses: ["h:9"] })],
    ["non_contact_beat_evidence", (events: Ev[]) => { (events[1] as BeatEv).beat = "windup"; }],
  ] as const)("rejects contractually impossible debt evidence: %s", (reason, mutate) => {
    const base = completeFixture();
    const eventsOrUndefined = mutate(base);
    const events = Array.isArray(eventsOrUndefined) ? eventsOrUndefined : base;
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, reasons: rejectionReasons(ev) }).toEqual({ passed: false, measured: 4, reactionActs: 0, reasons: [reason] });
  });

  it("rejects a witness debt on a solo verb that is already impossible before target-shape validation", () => {
    const events = completeFixture({ triggerVerb: "cry" });
    (events[0] as { with?: string }).with = "otavio";
    const ev = evidence(events);
    expect(rejectionReasons(ev)).toEqual(["trigger_target_forbidden_present"]);
    expect(ev.reactionActs).toBe(0);
  });
});

describe("issue #309 fourth-pass contradictory explicit scene identity regression", () => {
  const splitCries = (): Ev[] => [
    started("a", "sofia", "cry", 1000, { scene: "3.1" }),
    started("b", "sofia", "cry", 2000, { scene: "3.1" }),
    started("c", "sofia", "cry", 3000, { scene: "3.2" }),
    started("d", "sofia", "cry", 4000, { scene: "3.2" }),
  ];

  it("makes explicit different scene ids without any transition evidence indeterminate, never a clean measured pass", () => {
    const r = row(splitCries());
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, codes: r.codes, measured: r.measured, conflicts: ev.sceneEvidenceConflicts, outside: ev.outsideOpeningsActIds }).toEqual({
      passed: false,
      verdict: "indeterminate",
      codes: [],
      measured: 0,
      conflicts: ["contradictory_explicit_scene_ids_without_cut:3.1,3.2"],
      outside: ["a", "b", "c", "d"],
    });
  });

  it("does not mix explicit current-contract scene rows with missing-scene rows as a legacy fallback", () => {
    const events = splitCries().filter((_, i) => i !== 2 && i !== 3);
    const legacyLookalikeA = started("c", "sofia", "cry", 3000);
    const legacyLookalikeB = started("d", "sofia", "cry", 4000);
    delete (legacyLookalikeA as { scene?: string }).scene;
    delete (legacyLookalikeB as { scene?: string }).scene;
    const r = row([...events, legacyLookalikeA, legacyLookalikeB]);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, codes: r.codes, measured: r.measured, conflicts: ev.sceneEvidenceConflicts }).toEqual({
      passed: false,
      verdict: "indeterminate",
      codes: [],
      measured: 0,
      conflicts: ["mixed_explicit_and_missing_scene_evidence_without_cut"],
    });
  });

  it("does not let sceneless revision-2 rows split into room-only legacy measurements", () => {
    const events = [started("a", "sofia", "cry", 1000, { room: "3" }), started("b", "sofia", "cry", 2000, { room: "3" }), started("c", "sofia", "cry", 3000, { room: "4" }), started("d", "sofia", "cry", 4000, { room: "4" })];
    for (const event of events) delete (event as { scene?: string }).scene;
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, codes: r.codes, measured: r.measured, conflicts: ev.sceneEvidenceConflicts }).toEqual({
      passed: false,
      verdict: "indeterminate",
      codes: [],
      measured: 0,
      conflicts: ["missing_current_contract_scene_evidence_without_cut"],
    });
  });

  it("preserves legitimate explicit scene_cut transitions as separately measurable openings", () => {
    const events = [cut(60_000, "3.2", "3.1"), started("a", "sofia", "cry", 1000), started("b", "sofia", "cry", 2000), started("c", "sofia", "cry", 61_000, { scene: "3.2" }), started("d", "sofia", "cry", 62_000, { scene: "3.2" })];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, codes: r.codes, conflicts: ev.sceneEvidenceConflicts }).toEqual({ passed: true, verdict: "pass", measured: 2, codes: [], conflicts: [] });
    expect(ev.perScene["3.1"]?.windowMs).toBe(60_000);
    expect(ev.perScene["3.2"]?.windowMs).toBe(60_000);
  });

  it("uses ordered direct drama_state scene transitions without inventing a cutless full-length opening for each id", () => {
    const events = [state(0, "3.1"), state(60_000, "3.2"), started("a", "sofia", "cry", 1000), started("b", "sofia", "cry", 2000), started("c", "sofia", "cry", 61_000, { scene: "3.2" }), started("d", "sofia", "cry", 62_000, { scene: "3.2" })];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, conflicts: ev.sceneEvidenceConflicts }).toEqual({ passed: true, verdict: "pass", measured: 2, conflicts: [] });
    expect(ev.perScene["3.1"]?.openings[0]).toMatchObject({ openedBy: "implicit-run-start", closedBy: "direct-state-transition" });
    expect(ev.perScene["3.2"]?.openings[0]).toMatchObject({ openedBy: "direct-state-transition", closedBy: "run-end" });
  });

  it("rejects a direct state chain that illegally reuses a scene id without a cut", () => {
    const events = [state(0, "3.1"), state(30_000, "3.2"), state(60_000, "3.1"), started("a", "sofia", "cry", 1000), started("b", "sofia", "cry", 31_000, { scene: "3.2" }), started("c", "sofia", "cry", 61_000)];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, conflicts: ev.sceneEvidenceConflicts }).toEqual({ passed: false, verdict: "indeterminate", conflicts: ["contradictory_explicit_scene_ids_without_cut:3.1,3.2"] });
  });
});

describe("issue #309 fourth-pass wrong-role and wrong-actor payment audit regression", () => {
  const compose = (bad: Ev): Ev[] => [
    started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
    contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia", "ana"]),
    bad,
    ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    reaction("trigger", "sofia", "witness", 1500),
  ];

  it("exposes a wrong-role table payment lookalike while it neither consumes debt nor exempts", () => {
    const bad = tableReaction("trigger", "sofia", "target", 1200);
    const isolated = row([started("trigger", "ricardo", "insult", 1000, { with: "otavio" }), contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]), bad, ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t))]);
    const isolatedEvidence = isolated.evidence as RateEvidence;
    expect({ measured: isolated.measured, reactionActs: isolatedEvidence.reactionActs, malformed: isolatedEvidence.malformedReactionPayments }).toEqual({
      measured: 4,
      reactionActs: 0,
      malformed: [{ actId: "trigger", who: "sofia", role: "target", reaction: "watch", reason: "actor_not_owed" }],
    });

    const r = row(compose(bad));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
    expect(ev.malformedReactionPayments).toEqual([{ actId: "trigger", who: "sofia", role: "target", reaction: "watch", reason: "actor_not_owed" }]);
  });

  it("exposes a wrong-actor table payment lookalike while it neither consumes debt nor exempts", () => {
    const bad = tableReaction("trigger", "ana", "witness", 1200);
    const isolated = row([started("trigger", "ricardo", "insult", 1000, { with: "otavio" }), contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia", "ana"]), bad, ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t))]);
    const isolatedEvidence = isolated.evidence as RateEvidence;
    expect({ measured: isolated.measured, reactionActs: isolatedEvidence.reactionActs, malformed: isolatedEvidence.malformedReactionPayments }).toEqual({
      measured: 4,
      reactionActs: 0,
      malformed: [{ actId: "trigger", who: "ana", role: "witness", reaction: "watch", reason: "actor_not_owed" }],
    });

    const r = row(compose(bad));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
    expect(ev.malformedReactionPayments).toEqual([{ actId: "trigger", who: "ana", role: "witness", reaction: "watch", reason: "actor_not_owed" }]);
  });
});
