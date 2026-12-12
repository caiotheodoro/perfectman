import { describe, expect, it } from "vitest";
import { runDramaProbes } from "../probes/drama.js";

type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
type Role = Extract<Ev, { kind: "act_reaction" }>["role"];
type BeatEv = Extract<Ev, { kind: "act_beat" }>;
type RateEvidence = {
  reactionActs: number;
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
  malformedReactionPayments: Array<{ actId: string; who: string; role: string; reaction: string; reason: string }>;
  conflictingActBeatIds: string[];
  conflictingActBeatRows: Array<{ actId: string; copies: number }>;
  conflictingActDoneIds: string[];
  conflictingActDoneRows: Array<{ actId: string; copies: number }>;
  conflictingActStartedIds: string[];
  sceneEvidenceConflicts: string[];
};

const EPOCH = 1_000_000;
const hotelAt = (atMs: number): number => EPOCH + atMs;
const deadline = (role: Role): number => (role === "target" ? 1500 : 3000);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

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
const done = (actId: string, atMs: number, owedMissed: Array<{ who: string; role: Role }> = []): Ev =>
  ({ kind: "act_done", actId, outcome: "landed", verb: "insult", actor: "ricardo", with: "otavio", owedMissed, downgraded: [], scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs) });
const death = (actor: string, atMs: number, scene = "3.1"): Ev => ({ kind: "actor_death", actor, cause: "die", scene, room: "3", atMs, hotelAt: hotelAt(atMs) });
const revive = (actor: string, atMs: number, scene: string, prev: string): Ev => ({ kind: "actor_revive", actor, scene, prev, room: "3", atMs, hotelAt: hotelAt(atMs) });
const gone = (actor: string, atMs: number): Ev => ({ kind: "actor_gone", actor, reason: "despawned", room: "3", atMs, hotelAt: hotelAt(atMs) });
const cut = (atMs: number, scene: string, prev: string | undefined, extra: { revived?: string[]; removed?: string[] } = {}): Ev =>
  ({ kind: "scene_cut", atMs, scene, ...(prev === undefined ? {} : { prev }), revived: extra.revived ?? [], removed: extra.removed ?? [], hotelAt: hotelAt(atMs) });
const state = (atMs: number, scene: string): Ev => ({ kind: "drama_state", atMs, scene, optIn: [] });

const actors = ["ricardo", "otavio", "sofia", "ana"];
const row = (events: Ev[], durationMs = 60_000) => runDramaProbes({ events, actorIds: actors, durationMs }).find((r) => r.probe === "act-rate")!;
const evidence = (events: Ev[], durationMs = 60_000): RateEvidence => row(events, durationMs).evidence as RateEvidence;
const rejectionReasons = (ev: RateEvidence): string[] => ev.rejectedReactionExclusions.map((x) => x.reason);
const malformedReasons = (ev: RateEvidence): string[] => ev.malformedReactionPayments.map((x) => x.reason);

const completeFixture = (extra: { cryTimes?: number[]; reactionAt?: number; scene?: string } = {}): Ev[] => {
  const scene = extra.scene ?? "3.1";
  const cryTimes = extra.cryTimes ?? [1500, 5000, 10_000, 15_000];
  return [
    started("trigger", "ricardo", "insult", 1000, { with: "otavio", scene }),
    contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"], { scene }),
    ...cryTimes.map((t, i) => started(`cry${i}`, "sofia", "cry", t, { scene })),
    reaction("trigger", "sofia", "witness", extra.reactionAt ?? 1500, { scene }),
  ];
};

const expectRejectedAttack = (events: Ev[], reason: string): void => {
  const r = row(events);
  const ev = r.evidence as RateEvidence;
  expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: malformedReasons(ev) }).toEqual({
    passed: false,
    verdict: "fail",
    measured: 4,
    codes: ["D6"],
    reactionActs: 0,
    rejections: [reason],
    malformed: [reason],
  });
};

describe("issue #309 fifth-pass impossible actor and reaction lifecycle regression", () => {
  it("keeps the complete valid control green, including a coherent act_done after the reaction window", () => {
    const events = [...completeFixture(), done("trigger", 4100)];
    const r = row(events);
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

  it("rejects debt evidence whose triggering act initiator is a human", () => {
    const events = completeFixture();
    (events[0] as { actor: string }).actor = "h:9";
    expectRejectedAttack(events, "human_cannot_initiate_act");
  });

  it("rejects a planner payment by a reactor visibly dead before it", () => {
    expectRejectedAttack([...completeFixture(), death("sofia", 1200)], "reactor_unavailable_before_reaction");
  });

  it("does not let a revive erase initiator death between act start and contact", () => {
    const events = [...completeFixture(), death("ricardo", 1050), revive("ricardo", 1075, "3.2", "3.1")];
    expectRejectedAttack(events, "trigger_actor_unavailable_before_contact");
  });

  it("rejects a planner payment by a reactor visibly gone before it", () => {
    expectRejectedAttack([...completeFixture(), gone("sofia", 1200)], "reactor_unavailable_before_reaction");
  });

  it("reads scene_cut.removed as removal evidence and rejects a later payment by that reactor", () => {
    const events = [cut(0, "3.1", undefined, { removed: ["sofia"] }), ...completeFixture()];
    expectRejectedAttack(events, "reactor_unavailable_at_contact");
  });

  it("uses same-instant frame order: death ordered before a payment invalidates it, death ordered after it does not", () => {
    const before = completeFixture();
    before.splice(before.length - 1, 0, death("sofia", 1500));
    expectRejectedAttack(before, "reactor_unavailable_before_reaction");

    const after = [...completeFixture(), death("sofia", 1500)];
    const r = row(after);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, malformed: ev.malformedReactionPayments }).toEqual({ passed: true, measured: 3, reactionActs: 1, malformed: [] });
  });

  it("fails closed when the hotel clock contradicts the wrapper order for death before payment", () => {
    const deathOnHotelClock = death("sofia", 2000);
    (deathOnHotelClock as { hotelAt?: number }).hotelAt = hotelAt(1200);
    const r = row([...completeFixture(), deathOnHotelClock]);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: malformedReasons(ev) }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejections: ["reactor_lifecycle_order_contradiction"],
      malformed: ["reactor_lifecycle_order_contradiction"],
    });
  });

  it("rejects a table payment by a reactor visibly dead or gone before it", () => {
    const fixture = (interruption: Ev): Ev[] => [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
      contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]),
      interruption,
      tableReaction("trigger", "sofia", "witness", 1500),
      ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    for (const events of [fixture(death("sofia", 1200)), fixture(gone("sofia", 1200))]) {
      const r = row(events);
      const ev = r.evidence as RateEvidence;
      expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, malformed: malformedReasons(ev) }).toEqual({
        passed: false,
        measured: 4,
        reactionActs: 0,
        malformed: ["reactor_unavailable_before_reaction"],
      });
    }
  });

  it("rejects debt evidence for a reactor or initiator already dead before contact", () => {
    const reactorDead = [...completeFixture(), death("sofia", 1050)];
    expectRejectedAttack(reactorDead, "reactor_unavailable_at_contact");

    const initiatorDead = [...completeFixture(), death("ricardo", 1050)];
    expectRejectedAttack(initiatorDead, "trigger_actor_unavailable_before_contact");
  });

  it("preserves a legitimate standalone die: contact, the initiator's death, and a live witness payment can coherently compose", () => {
    const events: Ev[] = [
      started("trigger", "ricardo", "die", 1000),
      contact("trigger", 1300, [{ who: "sofia", role: "witness" }], ["sofia"]),
      { ...(death("ricardo", 1300) as Extract<Ev, { kind: "actor_death" }>), actId: "trigger" },
      ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
      reaction("trigger", "sofia", "witness", 1500),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions, malformed: ev.malformedReactionPayments }).toEqual({
      passed: true,
      measured: 3,
      reactionActs: 1,
      rejected: [],
      malformed: [],
    });
  });

  it("does not let a bare or early actor_revive row close death evidence for a reaction payment", () => {
    const bare = [...completeFixture(), death("sofia", 1200), revive("sofia", 1300, "3.2", "3.1")];
    expectRejectedAttack(bare, "reactor_unavailable_before_reaction");

    const early = [...completeFixture(), death("sofia", 1200), revive("sofia", 1300, "3.2", "3.1"), cut(16_000, "3.2", "3.1", { revived: ["sofia"] })];
    const r = row(early);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: malformedReasons(ev) }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 0,
      codes: [],
      reactionActs: 0,
      rejections: ["reactor_unavailable_before_reaction"],
      malformed: ["reactor_unavailable_before_reaction"],
    });
  });

  it("does not treat a contract-coherent scene-cut revive as permanent death for a later act's debt", () => {
    const scene2 = { scene: "3.2" };
    const events: Ev[] = [
      started("death-act", "sofia", "die", 1000),
      contact("death-act", 1300, [], []),
      death("sofia", 1300),
      done("death-act", 3300),
      cut(60_000, "3.2", "3.1", { revived: ["sofia"] }),
      revive("sofia", 60_000, "3.2", "3.1"),
      started("trigger", "ricardo", "insult", 61_000, { with: "otavio", ...scene2 }),
      contact("trigger", 61_100, [{ who: "sofia", role: "witness" }], ["sofia"], scene2),
      ...[61_500, 65_000, 70_000, 75_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t, scene2)),
      reaction("trigger", "sofia", "witness", 61_500, scene2),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions, malformed: ev.malformedReactionPayments }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 3,
      reactionActs: 1,
      rejected: [],
      malformed: [],
    });
  });
});

describe("issue #309 fifth-pass act-ledger ordering and causal regression", () => {
  it("rejects a planner reaction emitted after act_done", () => {
    expectRejectedAttack([...completeFixture(), done("trigger", 1400)], "reaction_after_act_done");
  });

  it("rejects a table reaction emitted after act_done", () => {
    const events = [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
      contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]),
      done("trigger", 1400),
      tableReaction("trigger", "sofia", "witness", 1500),
      ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const ev = evidence(events);
    expect({ reactionActs: ev.reactionActs, malformed: malformedReasons(ev) }).toEqual({ reactionActs: 0, malformed: ["reaction_after_act_done"] });
  });

  it("uses contract seq at one timestamp: a reaction sequenced after act_done is impossible even when the row is listed first", () => {
    const events = [...completeFixture(), done("trigger", 1500)];
    (events.find((event) => event.kind === "act_reaction") as { seq?: number }).seq = 21;
    (events.find((event) => event.kind === "act_done") as { seq?: number }).seq = 20;
    expectRejectedAttack(events, "reaction_after_act_done");
  });

  it("preserves a same-instant reaction sequenced before act_done", () => {
    const events = [...completeFixture(), done("trigger", 1500)];
    (events.find((event) => event.kind === "act_reaction") as { seq?: number }).seq = 19;
    (events.find((event) => event.kind === "act_done") as { seq?: number }).seq = 20;
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, malformed: ev.malformedReactionPayments }).toEqual({ passed: true, measured: 3, reactionActs: 1, malformed: [] });
  });

  it("composes act_done.owedMissed with the purported reaction instead of erasing repetition", () => {
    expectRejectedAttack([...completeFixture(), done("trigger", 4100, [{ who: "sofia", role: "witness" }])], "contradictory_owed_missed_reaction");
  });

  it("rejects a candidate execution started after the reactor died, even when acceptance preceded the death", () => {
    const events = [...completeFixture({ cryTimes: [1600, 5000, 10_000, 15_000], reactionAt: 1500 }), death("sofia", 1550)];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: ev.malformedReactionPayments }).toEqual({
      passed: false,
      measured: 4,
      reactionActs: 0,
      rejections: ["candidate_unavailable_actor"],
      malformed: [],
    });
  });

  it("rejects a candidate after contact but before the planner reaction acceptance it supposedly executes", () => {
    const events = completeFixture({ cryTimes: [1400, 5000, 10_000, 15_000], reactionAt: 1500 });
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: ev.malformedReactionPayments }).toEqual({
      passed: false,
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      rejections: ["candidate_before_planner_reaction"],
      malformed: [],
    });
  });

  it("uses contract seq for same-instant candidate causality in both directions", () => {
    const before = completeFixture({ cryTimes: [1500, 5000, 10_000, 15_000], reactionAt: 1500 });
    (before.find((event) => event.kind === "act_started" && event.actId === "cry0") as { seq?: number }).seq = 19;
    (before.find((event) => event.kind === "act_reaction") as { seq?: number }).seq = 20;
    expect(rejectionReasons(evidence(before))).toEqual(["candidate_before_planner_reaction"]);

    const after = completeFixture({ cryTimes: [1500, 5000, 10_000, 15_000], reactionAt: 1500 });
    (after.find((event) => event.kind === "act_started" && event.actId === "cry0") as { seq?: number }).seq = 21;
    (after.find((event) => event.kind === "act_reaction") as { seq?: number }).seq = 20;
    const r = row(after);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
  });
});

describe("issue #309 fifth-pass duplicate evidence regression", () => {
  const validContact = (): BeatEv => contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]);
  const emptyContact = (): BeatEv => contact("trigger", 1100, [], []);
  const contactConflictFixture = (first: BeatEv, second: BeatEv): Ev[] => [
    started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
    first,
    second,
    ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    reaction("trigger", "sofia", "witness", 1500),
  ];

  it.each(["valid-first", "empty-first"] as const)("contradictory duplicate contact beats choose no winner (%s)", (order) => {
    const events = order === "valid-first" ? contactConflictFixture(validContact(), emptyContact()) : contactConflictFixture(emptyContact(), validContact());
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: malformedReasons(ev) }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejections: ["contradictory_duplicate_contact"],
      malformed: ["contradictory_duplicate_contact"],
    });
    expect(ev.conflictingActBeatRows).toEqual([expect.objectContaining({ actId: "trigger", copies: 2, atMs: [1100, 1100], scenes: ["3.1"] })]);
    expect(ev.conflictingActBeatIds).toEqual(["trigger"]);
  });

  it("dedupes byte-identical duplicate contact rows instead of manufacturing a conflict", () => {
    const base = completeFixture();
    const copy = clone(base[1]!);
    const events = [base[0]!, base[1]!, copy, ...base.slice(2)];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, beatConflicts: ev.conflictingActBeatIds, rejected: ev.rejectedReactionExclusions }).toEqual({
      passed: true,
      measured: 3,
      reactionActs: 1,
      beatConflicts: [],
      rejected: [],
    });
  });

  it.each(["clean-first", "missed-first"] as const)("contradictory duplicate act_done rows choose no winning ledger ending (%s)", (order) => {
    const clean = done("trigger", 4100);
    const missed = done("trigger", 4100, [{ who: "sofia", role: "witness" }]);
    const events = [...completeFixture(), ...(order === "clean-first" ? [clean, missed] : [missed, clean])];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejections: rejectionReasons(ev), malformed: malformedReasons(ev) }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejections: ["contradictory_duplicate_done"],
      malformed: ["contradictory_duplicate_done"],
    });
    expect(ev.conflictingActDoneRows).toEqual([expect.objectContaining({ actId: "trigger", copies: 2, atMs: [4100, 4100] })]);
    expect(ev.conflictingActDoneIds).toEqual(["trigger"]);
  });

  it("dedupes byte-identical duplicate act_done rows instead of manufacturing a ledger conflict", () => {
    const terminal = done("trigger", 4100);
    const events = [...completeFixture(), terminal, clone(terminal)];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, doneConflicts: ev.conflictingActDoneIds, malformed: ev.malformedReactionPayments }).toEqual({
      passed: true,
      measured: 3,
      reactionActs: 1,
      doneConflicts: [],
      malformed: [],
    });
  });

  it("dedupes a byte-identical duplicate candidate act_started row in reaction candidacy", () => {
    const base = completeFixture();
    const copy = clone(base[2]!);
    const events = [...base.slice(0, 3), copy, ...base.slice(3)];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, startConflicts: ev.conflictingActStartedIds, rejected: ev.rejectedReactionExclusions }).toEqual({
      passed: true,
      measured: 3,
      reactionActs: 1,
      startConflicts: [],
      rejected: [],
    });
  });
});

describe("issue #309 fifth-pass direct-state conflict audit regression", () => {
  it("reports simultaneous different drama_state.scene rows with a machine-readable conflict reason", () => {
    const events = [
      state(0, "3.1"),
      state(0, "3.2"),
      ...[1000, 2000, 3000, 4000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, codes: r.codes, conflicts: ev.sceneEvidenceConflicts }).toEqual({
      passed: false,
      verdict: "indeterminate",
      codes: [],
      conflicts: ["simultaneous_direct_state_scene_conflict:atMs=0;scenes=3.1,3.2"],
    });
  });
});
