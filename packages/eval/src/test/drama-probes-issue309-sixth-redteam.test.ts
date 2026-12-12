import { describe, expect, it } from "vitest";
import { runDramaProbes } from "../probes/drama.js";

type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
type Role = Extract<Ev, { kind: "act_reaction" }>["role"];
type StartedEv = Extract<Ev, { kind: "act_started" }>;
type BeatEv = Extract<Ev, { kind: "act_beat" }>;
type ReactionEv = Extract<Ev, { kind: "act_reaction" }>;
type DoneEv = Extract<Ev, { kind: "act_done" }>;
type RateEvidence = {
  reactionActs: number;
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
  malformedReactionPayments: Array<{ actId: string; who: string; role: string; reaction: string; reason: string }>;
  conflictingActBeatIds: string[];
  conflictingActDoneIds: string[];
  paymentOrderConflicts: Array<{ actId: string; who: string; evidence: string; first: { reaction: string; seq?: number }; second: { reaction: string; seq?: number } }>;
  lifecycleOrderConflicts: Array<{ actor: string; evidence: string; lifecycle: { kind: string; seq?: number }; point: { kind: string; seq?: number } }>;
  conflictAffectedCandidateActIds: string[];
  conflictLowerBoundMeasured: number;
  sceneEvidenceConflicts: string[];
  outsideOpeningsActIds: string[];
};

const EPOCH = 1_000_000;
const hotelAt = (atMs: number): number => EPOCH + atMs;
const deadline = (role: Role): number => (role === "target" ? 1500 : 3000);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const started = (actId: string, actor: string, verb: string, atMs: number, extra: Record<string, unknown> = {}): StartedEv =>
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
const reaction = (actId: string, who: string, role: Role, atMs: number, extra: Record<string, unknown> = {}): ReactionEv =>
  ({ kind: "act_reaction", actId, who, role, reaction: "cmd:act", source: "planner", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const tableReaction = (actId: string, who: string, role: Role, atMs: number, label = "watch", extra: Record<string, unknown> = {}): ReactionEv =>
  ({ kind: "act_reaction", actId, who, role, reaction: label, source: "table", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const done = (actId: string, atMs: number, owedMissed: Array<{ who: string; role: Role }> = [], extra: Record<string, unknown> = {}): DoneEv =>
  ({ kind: "act_done", actId, outcome: "landed", verb: "insult", actor: "ricardo", with: "otavio", owedMissed, downgraded: [], scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const death = (actor: string, atMs: number, extra: Record<string, unknown> = {}): Ev => ({ kind: "actor_death", actor, cause: "die", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const revive = (actor: string, atMs: number, scene: string, prev: string, extra: Record<string, unknown> = {}): Ev => ({ kind: "actor_revive", actor, scene, prev, room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const gone = (actor: string, atMs: number, extra: Record<string, unknown> = {}): Ev => ({ kind: "actor_gone", actor, reason: "despawned", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const cut = (atMs: number, scene: string, prev: string, removed: string[], extra: Record<string, unknown> = {}): Ev =>
  ({ kind: "scene_cut", atMs, scene, prev, revived: [], removed, hotelAt: hotelAt(atMs), ...extra });
const state = (atMs: number, scene: string): Ev => ({ kind: "drama_state", atMs, scene, optIn: [] });

const actors = ["ricardo", "otavio", "sofia", "ana"];
const row = (events: Ev[], durationMs = 60_000) => runDramaProbes({ events, actorIds: actors, durationMs }).find((r) => r.probe === "act-rate")!;
const rejectionReasons = (ev: RateEvidence): string[] => ev.rejectedReactionExclusions.map((x) => x.reason);
const malformedReasons = (ev: RateEvidence): string[] => ev.malformedReactionPayments.map((x) => x.reason);

const completeFixture = (extra: { cryTimes?: number[]; reactionAt?: number } = {}): Ev[] => {
  const cryTimes = extra.cryTimes ?? [1500, 5000, 10_000, 15_000];
  return [
    started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
    contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]),
    ...cryTimes.map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    reaction("trigger", "sofia", "witness", extra.reactionAt ?? 1500),
  ];
};

const contactConflictFixture = (first: BeatEv, second: BeatEv, cryTimes = [1500, 5000, 10_000, 15_000]): Ev[] => [
  started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
  first,
  second,
  ...cryTimes.map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
  reaction("trigger", "sofia", "witness", 1500),
];
const validContact = (): BeatEv => contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]);
const emptyContact = (): BeatEv => contact("trigger", 1100, [], []);

const paymentFixture = (commandAtMs: number, commandSeq: number, tableAtMs: number, tableSeq: number): Ev[] => [
  started("trigger", "ricardo", "insult", 1000, { with: "otavio", seq: 1 }),
  contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"], { seq: 2 }),
  reaction("trigger", "sofia", "witness", commandAtMs, { seq: commandSeq }),
  tableReaction("trigger", "sofia", "witness", tableAtMs, "watch", { seq: tableSeq }),
  ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t, { seq: 20 + i })),
];

const lifecycleFixture = (interruption: Ev): Ev[] => [
  started("trigger", "ricardo", "insult", 1000, { with: "otavio", seq: 1 }),
  contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"], { seq: 2 }),
  ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t, { seq: 20 + i })),
  reaction("trigger", "sofia", "witness", 1500, { seq: 10 }),
  interruption,
];

describe("issue #309 sixth-pass contradictory act-ledger regression", () => {
  it.each(["valid-first", "empty-first"] as const)("makes decisive contradictory contact debt evidence indeterminate in either row order (%s)", (order) => {
    const events = order === "valid-first" ? contactConflictFixture(validContact(), emptyContact()) : contactConflictFixture(emptyContact(), validContact());
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), malformed: malformedReasons(ev), lower: ev.conflictLowerBoundMeasured, affected: ev.conflictAffectedCandidateActIds }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contradictory_duplicate_contact"],
      malformed: ["contradictory_duplicate_contact"],
      lower: 3,
      affected: ["cry0"],
    });
    expect(ev.conflictingActBeatIds).toEqual(["trigger"]);
  });

  it.each(["clean-first", "missed-first"] as const)("makes decisive contradictory done evidence indeterminate in either row order (%s)", (order) => {
    const clean = done("trigger", 4100);
    const missed = done("trigger", 4100, [{ who: "sofia", role: "witness" }]);
    const r = row([...completeFixture(), ...(order === "clean-first" ? [clean, missed] : [missed, clean])]);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), malformed: malformedReasons(ev), lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contradictory_duplicate_done"],
      malformed: ["contradictory_duplicate_done"],
      lower: 3,
    });
    expect(ev.conflictingActDoneIds).toEqual(["trigger"]);
  });

  it("does not treat room-only duplicate metadata disagreement as a decisive debt contradiction", () => {
    const first = validContact();
    const second = { ...clone(first), room: "legacy-copy" };
    const clean = done("trigger", 4100);
    const cleanCopy = { ...clone(clean), room: "legacy-copy" };
    const r = row([...contactConflictFixture(first, second), clean, cleanCopy]);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, beatConflicts: ev.conflictingActBeatIds, doneConflicts: ev.conflictingActDoneIds }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 3,
      codes: [],
      reactionActs: 1,
      beatConflicts: ["trigger"],
      doneConflicts: ["trigger"],
    });
  });

  it("keeps an ordinary D6 conviction when decisive contact contradiction cannot change the band verdict", () => {
    const events = contactConflictFixture(validContact(), emptyContact(), [1500, 5000, 10_000, 15_000, 20_000]);
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, lower: ev.conflictLowerBoundMeasured, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev) }).toEqual({
      passed: false,
      verdict: "fail",
      measured: 5,
      codes: ["D6"],
      lower: 4,
      reactionActs: 0,
      rejected: ["contradictory_duplicate_contact"],
    });
  });

  it("preserves byte-identical contact, candidate and done dedupe inside one valid pass composition", () => {
    const base = completeFixture();
    const contactCopy = clone(base[1]!);
    const candidateCopy = clone(base[2]!);
    const terminal = done("trigger", 4100);
    const terminalCopy = clone(terminal);
    const events = [base[0]!, base[1]!, contactCopy, base[2]!, candidateCopy, ...base.slice(3), terminal, terminalCopy];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, reactionActs: ev.reactionActs, beatConflicts: ev.conflictingActBeatIds, doneConflicts: ev.conflictingActDoneIds, rejected: ev.rejectedReactionExclusions }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 3,
      reactionActs: 1,
      beatConflicts: [],
      doneConflicts: [],
      rejected: [],
    });
  });
});

describe("issue #309 sixth-pass cross-order payment regression", () => {
  it("reproduces the verifier's seq-before-table/wrapper-after-command fixture as indeterminate with conflict audit", () => {
    const r = row(paymentFixture(1300, 10, 1400, 5));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), malformed: ev.malformedReactionPayments, lower: ev.conflictLowerBoundMeasured, affected: ev.conflictAffectedCandidateActIds }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contradictory_payment_order"],
      malformed: [],
      lower: 3,
      affected: ["cry0"],
    });
    expect(ev.paymentOrderConflicts).toEqual([
      expect.objectContaining({
        actId: "trigger",
        who: "sofia",
        evidence: "wrapperDeltaMs=100;hotelDeltaMs=100;sequenceDelta=-5",
        first: expect.objectContaining({ reaction: "cmd:act", seq: 10 }),
        second: expect.objectContaining({ reaction: "watch", seq: 5 }),
      }),
    ]);
  });

  it("does not silently choose the reverse wrapper/sequence winner either", () => {
    const r = row(paymentFixture(1400, 5, 1300, 10));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), conflicts: ev.paymentOrderConflicts.length }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contradictory_payment_order"],
      conflicts: 1,
    });
  });

  it.each([
    ["table-before-command", paymentFixture(1400, 10, 1300, 5), false, 4, ["D6"], 0, ["debt_already_paid"]],
    ["command-before-table", paymentFixture(1300, 5, 1400, 10), true, 3, [], 1, []],
  ] as const)("keeps the all-order-agreeing %s control", (_name, events, passed, measured, codes, reactionActs, rejected) => {
    const r = row([...events]);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), paymentConflicts: ev.paymentOrderConflicts }).toEqual({ passed, measured, codes, reactionActs, rejected, paymentConflicts: [] });
  });

  it("makes contradictory planner-acceptance/candidate order evidence indeterminate rather than an ordinary conviction", () => {
    const events = completeFixture({ reactionAt: 1400 });
    const candidate = events.find((event): event is StartedEv => event.kind === "act_started" && event.actId === "cry0")!;
    const planner = events.find((event): event is ReactionEv => event.kind === "act_reaction")!;
    candidate.seq = 5;
    planner.seq = 10;
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contract_clock_order_contradiction"],
      lower: 3,
    });
  });

  it("does not let a contradicted candidate disappear and leave a clean unique execution behind", () => {
    const events = completeFixture({ cryTimes: [1500, 5000, 10_000], reactionAt: 1400 });
    const conflicted = events.find((event): event is StartedEv => event.kind === "act_started" && event.actId === "cry0")!;
    const planner = events.find((event): event is ReactionEv => event.kind === "act_reaction")!;
    conflicted.seq = 5;
    planner.seq = 10;
    events.push(started("clean-pair", "sofia", "cry", 1600, { seq: 20 }));
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contract_clock_order_contradiction", "contract_clock_order_contradiction"],
      lower: 2,
    });
  });

  it("keeps an ordinary D6 conviction when payment-order contradiction cannot change the band verdict", () => {
    const events = [...paymentFixture(1300, 10, 1400, 5), started("cry4", "sofia", "cry", 20_000, { seq: 24 })];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, lower: ev.conflictLowerBoundMeasured, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev) }).toEqual({
      passed: false,
      verdict: "fail",
      measured: 5,
      codes: ["D6"],
      lower: 4,
      reactionActs: 0,
      rejected: ["contradictory_payment_order"],
    });
  });

  it.each(["command-first", "table-first"] as const)("preserves a same-instant payment tie with missing sequence evidence (%s)", (order) => {
    const command = reaction("trigger", "sofia", "witness", 1300);
    const table = tableReaction("trigger", "sofia", "witness", 1300);
    const payments = order === "command-first" ? [command, table] : [table, command];
    const events: Ev[] = [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
      contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]),
      ...payments,
      ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    const expected = order === "command-first"
      ? { passed: true, measured: 3, codes: [], reactionActs: 1, rejected: [] as string[] }
      : { passed: false, measured: 4, codes: ["D6"], reactionActs: 0, rejected: ["debt_already_paid"] };
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev) }).toEqual(expected);
    expect(ev.paymentOrderConflicts).toEqual([]);
  });

  it.each(["command-first", "table-first"] as const)("does not let input order break an impossible equal-seq distinct-payment tie (%s)", (order) => {
    const command = reaction("trigger", "sofia", "witness", 1300, { seq: 5 });
    const table = tableReaction("trigger", "sofia", "witness", 1300, "watch", { seq: 5 });
    const payments = order === "command-first" ? [command, table] : [table, command];
    const events: Ev[] = [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio", seq: 1 }),
      contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"], { seq: 2 }),
      ...payments,
      ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t, { seq: 20 + i })),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), conflicts: ev.paymentOrderConflicts.length }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["contradictory_payment_order"],
      conflicts: 1,
    });
    expect(ev.paymentOrderConflicts[0]?.evidence).toBe("wrapperDeltaMs=0;hotelDeltaMs=0;sequenceDelta=0;sequenceCollision=equal");
  });
});

describe("issue #309 sixth-pass lifecycle ordering regression", () => {
  it.each([
    ["actor_death", (seq: number) => death("sofia", 1600, { seq })],
    ["actor_gone", (seq: number) => gone("sofia", 1600, { seq })],
  ] as const)("fails closed and audits %s sequenced before payment but wrapper-stamped after it", (_kind, make) => {
    const r = row(lifecycleFixture(make(5)));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), malformed: malformedReasons(ev), lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["reactor_lifecycle_order_contradiction"],
      malformed: ["reactor_lifecycle_order_contradiction"],
      lower: 3,
    });
    expect(ev.lifecycleOrderConflicts).toEqual([expect.objectContaining({ actor: "sofia", evidence: "wrapperDeltaMs=-100;hotelDeltaMs=-100;sequenceDelta=5" })]);
  });

  it("applies the same cross-time sequence rule to scene_cut.removed without hiding it in scene semantics", () => {
    const r = row(lifecycleFixture(cut(61_000, "3.2", "3.1", ["sofia"], { seq: 5 })), 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect({ reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), lifecycleConflicts: ev.lifecycleOrderConflicts.length, affected: ev.conflictAffectedCandidateActIds }).toEqual({
      reactionActs: 0,
      rejected: ["reactor_lifecycle_order_contradiction"],
      lifecycleConflicts: 1,
      affected: ["cry0"],
    });
  });

  it("applies cross-time lifecycle sequence evidence to candidate execution as well as payment acceptance", () => {
    const r = row(lifecycleFixture(death("sofia", 1600, { seq: 15 })));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), malformed: ev.malformedReactionPayments, lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["candidate_lifecycle_order_contradiction"],
      malformed: [],
      lower: 3,
    });
    expect(ev.lifecycleOrderConflicts).toEqual([expect.objectContaining({ actor: "sofia", evidence: "wrapperDeltaMs=-100;hotelDeltaMs=-100;sequenceDelta=5" })]);
  });

  it("does not let a lifecycle-conflicted candidate disappear and leave a clean unique execution behind", () => {
    const events = lifecycleFixture(death("sofia", 1600, { seq: 15 })).filter((event) => !(event.kind === "act_started" && event.actId === "cry3"));
    events.push(started("clean-lifecycle-pair", "sofia", "cry", 1550, { seq: 12 }));
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["candidate_lifecycle_order_contradiction", "candidate_lifecycle_order_contradiction"],
      lower: 2,
    });
  });

  it("does not sort a contradictory death/revive pair into a convenient live state", () => {
    const scene2 = { scene: "3.2" };
    const events: Ev[] = [
      state(0, "3.1"),
      death("sofia", 0, { seq: 3 }),
      cut(1, "3.2", "3.1", [], { revived: ["sofia"] }),
      revive("sofia", 1, "3.2", "3.1", { seq: 2 }),
      started("trigger", "ricardo", "insult", 1000, { with: "otavio", seq: 1, ...scene2 }),
      contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"], { seq: 4, ...scene2 }),
      reaction("trigger", "sofia", "witness", 1500, { seq: 30, ...scene2 }),
      ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t, { seq: 40 + i, ...scene2 })),
    ];
    const r = row(events, 60_001);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), malformed: malformedReasons(ev), lower: ev.conflictLowerBoundMeasured }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 4,
      codes: [],
      reactionActs: 0,
      rejected: ["reactor_lifecycle_order_contradiction"],
      malformed: ["reactor_lifecycle_order_contradiction"],
      lower: 3,
    });
    expect(ev.lifecycleOrderConflicts).toEqual([expect.objectContaining({ actor: "sofia", evidence: "wrapperDeltaMs=-1;hotelDeltaMs=-1;sequenceDelta=1" })]);
  });

  it("honors sequence evidence in the narrow own-lethal-table-step exception", () => {
    const fixture = (deathSeq: number, reactionSeq: number): Ev[] => [
      started("trigger", "ricardo", "kill", 1000, { with: "sofia", seq: 1 }),
      contact("trigger", 1100, [{ who: "sofia", role: "target" }], [], { seq: 2 }),
      { ...(death("sofia", 1200, { seq: deathSeq }) as Extract<Ev, { kind: "actor_death" }>), actId: "trigger" },
      tableReaction("trigger", "sofia", "target", 1300, "die", { seq: reactionSeq }),
    ];
    const coherent = row(fixture(5, 10)).evidence as RateEvidence;
    expect(coherent.malformedReactionPayments).toEqual([]);

    const conflictedRow = row(fixture(15, 10));
    const conflicted = conflictedRow.evidence as RateEvidence;
    expect({ malformed: malformedReasons(conflicted), lifecycleConflicts: conflicted.lifecycleOrderConflicts.length }).toEqual({ malformed: ["reactor_lifecycle_order_contradiction"], lifecycleConflicts: 1 });
  });

  it.each([
    ["actor_death", (atMs: number) => death("sofia", atMs, { seq: 5 })],
    ["actor_gone", (atMs: number) => gone("sofia", atMs, { seq: 5 })],
  ] as const)("preserves ordinary wrapper-order %s-before-payment failure", (_kind, make) => {
    const r = row(lifecycleFixture(make(1200)));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev), lifecycleConflicts: ev.lifecycleOrderConflicts }).toEqual({
      passed: false,
      verdict: "fail",
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      rejected: ["reactor_unavailable_before_reaction"],
      lifecycleConflicts: [],
    });
  });

  it("uses sequence evidence for equal-time death/payment controls in both directions", () => {
    const before = lifecycleFixture(death("sofia", 1500, { seq: 5 }));
    const beforeRow = row(before);
    expect({ passed: beforeRow.passed, measured: beforeRow.measured, rejected: rejectionReasons(beforeRow.evidence as RateEvidence) }).toEqual({ passed: false, measured: 4, rejected: ["reactor_unavailable_before_reaction"] });

    const after = lifecycleFixture(death("sofia", 1500, { seq: 25 }));
    const afterRow = row(after);
    const afterEvidence = afterRow.evidence as RateEvidence;
    expect({ passed: afterRow.passed, measured: afterRow.measured, reactionActs: afterEvidence.reactionActs, rejected: afterEvidence.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
  });

  it("preserves exact simultaneous input-order ties when sequence evidence is missing", () => {
    const before = completeFixture();
    before.splice(before.length - 1, 0, death("sofia", 1500));
    const beforeRow = row(before);
    expect({ passed: beforeRow.passed, measured: beforeRow.measured, rejected: rejectionReasons(beforeRow.evidence as RateEvidence) }).toEqual({ passed: false, measured: 4, rejected: ["reactor_unavailable_before_reaction"] });

    const after = [...completeFixture(), death("sofia", 1500)];
    const afterRow = row(after);
    const afterEvidence = afterRow.evidence as RateEvidence;
    expect({ passed: afterRow.passed, measured: afterRow.measured, reactionActs: afterEvidence.reactionActs }).toEqual({ passed: true, measured: 3, reactionActs: 1 });
  });
});

describe("issue #309 sixth-pass scene-opening order regression", () => {
  it("exposes sequence-versus-wrapper cut/act contradictions instead of choosing the wrapper scene", () => {
    const fixture = (cutSeq: number, actSeqs: number[]): Ev[] => [
      ...actSeqs.map((seq, i) => started(`cry${i}`, "sofia", "cry", 10_000 + i * 1000, { seq })),
      cut(60_000, "3.2", "3.1", [], { seq: cutSeq }),
    ];
    const conflicted = row(fixture(5, [10, 11, 12]));
    const conflictedEvidence = conflicted.evidence as RateEvidence;
    expect({ verdict: conflicted.verdict ?? "fail", passed: conflicted.passed, conflicts: conflictedEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "indeterminate",
      passed: false,
      conflicts: expect.arrayContaining([expect.stringContaining("scene_order_conflict:actId=cry0;boundary=close")]),
    });

    const coherent = row(fixture(20, [10, 11, 12]));
    const coherentEvidence = coherent.evidence as RateEvidence;
    expect({ verdict: coherent.verdict ?? "pass", passed: coherent.passed, measured: coherent.measured, conflicts: coherentEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "pass",
      passed: true,
      measured: 3,
      conflicts: [],
    });
  });

  it("honors sequence order at exact terminal scene-cut boundaries in both directions", () => {
    const fixture = (cutSeq: number, actSeqs: number[]): Ev[] => [
      cut(60_000, "3.2", "3.1", [], { seq: cutSeq }),
      ...actSeqs.map((seq, i) => started(`cry${i}`, "sofia", "cry", 60_000, { seq })),
    ];
    const after = row(fixture(1, [5, 6, 7]));
    const afterEvidence = after.evidence as RateEvidence;
    expect({ verdict: after.verdict ?? "fail", passed: after.passed, measured: after.measured, outside: afterEvidence.outsideOpeningsActIds, conflicts: afterEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "indeterminate",
      passed: false,
      measured: 0,
      outside: ["cry0", "cry1", "cry2"],
      conflicts: [],
    });

    const before = row(fixture(10, [5, 6, 7]));
    const beforeEvidence = before.evidence as RateEvidence;
    expect({ verdict: before.verdict ?? "pass", passed: before.passed, measured: before.measured, outside: beforeEvidence.outsideOpeningsActIds, conflicts: beforeEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "pass",
      passed: true,
      measured: 3,
      outside: [],
      conflicts: [],
    });
  });

  it("does not retroactively certify a late first drama_state as run-start evidence", () => {
    const acts = [5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t));
    const late = row([...acts, state(30_000, "3.1"), state(70_000, "3.2")], 90_000);
    const lateEvidence = late.evidence as RateEvidence;
    expect({ verdict: late.verdict ?? "fail", passed: late.passed, conflicts: lateEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "indeterminate",
      passed: false,
      conflicts: ["late_first_direct_state_scene_evidence:atMs=30000;earliestActAtMs=5000;scene=3.1"],
    });

    const runStart = row([state(0, "3.1"), ...acts, state(70_000, "3.2")], 90_000);
    const runStartEvidence = runStart.evidence as RateEvidence;
    expect({ verdict: runStart.verdict ?? "pass", passed: runStart.passed, measured: runStart.measured, conflicts: runStartEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "pass",
      passed: true,
      measured: 2.5714,
      conflicts: [],
    });
  });
});
