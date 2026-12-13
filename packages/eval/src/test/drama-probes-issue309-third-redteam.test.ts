import { describe, expect, it } from "vitest";
import { actRate, runDramaProbes } from "../probes/drama.js";

type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
type Role = Extract<Ev, { kind: "act_reaction" }>["role"];
type CutEv = Extract<Ev, { kind: "scene_cut" }>;
type StateEv = Extract<Ev, { kind: "drama_state" }>;
type ReviveEv = Extract<Ev, { kind: "actor_revive" }>;
type DeathEv = Extract<Ev, { kind: "actor_death" }>;
type RateEvidence = {
  reactionActs: number;
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
  malformedReactionPayments: Array<{ actId: string; who: string; role: string; reaction: string; reason: string }>;
  conflictingActStartedIds: string[];
  conflictingActStartedRows: Array<{ actId: string; copies: number; atMs: number[]; actors: string[]; scenes: string[]; verbs: string[] }>;
  sceneEvidenceConflicts: string[];
  outsideOpeningsActIds: string[];
  perScene: Record<string, {
    acts: number;
    windowMs: number;
    judged: boolean;
    openings: Array<{ fromMs: number; toMs: number; openedBy: string; closedBy: string }>;
    outsideOpeningsActIds: string[];
    perActor: Record<string, { repeatedActs: number; repetitionPerMinute: number | null }>;
  }>;
};

const EPOCH = 1_000_000;
const hotelAt = (atMs: number): number => EPOCH + atMs;
const roleDeadline = (role: Role): number => (role === "target" ? 1500 : 3000);
const started = (actId: string, actor: string, verb: string, atMs: number, extra: Record<string, unknown> = {}): Ev =>
  ({ kind: "act_started", actId, verb, actor, intensity: 1, scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const contact = (actId: string, atMs: number, owed: Array<{ who: string; role: Role; dueAt?: number }>, extra: Record<string, unknown> = {}): Ev => {
  const beatHotelAt = typeof extra["hotelAt"] === "number" ? extra["hotelAt"] : hotelAt(atMs);
  const completeOwed = owed.map((d) => ({ ...d, dueAt: d.dueAt ?? beatHotelAt + roleDeadline(d.role) }));
  return { kind: "act_beat", actId, beat: "contact", witnesses: owed.filter((d) => d.role === "witness").map((d) => d.who), owed: completeOwed, scene: "3.1", room: "3", atMs, hotelAt: beatHotelAt, ...extra };
};
const reaction = (actId: string, who: string, role: Role, atMs: number, extra: Record<string, unknown> = {}): Ev =>
  ({ kind: "act_reaction", actId, who, role, reaction: "cmd:act", source: "planner", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const cut = (atMs: number, scene: string, prev?: string): CutEv => ({ kind: "scene_cut", atMs, scene, ...(prev === undefined ? {} : { prev }), revived: [], removed: [] });
const state = (atMs: number, scene: string): StateEv => ({ kind: "drama_state", atMs, scene, optIn: [] });
const revive = (atMs: number, scene: string, prev: string): ReviveEv => ({ kind: "actor_revive", atMs, actor: "otavio", scene, prev });
const death = (atMs: number): DeathEv => ({ kind: "actor_death", atMs, actor: "otavio", cause: "kill" });
const legitimateReviveCut = (atMs: number, scene: string, prev?: string): CutEv => ({ ...cut(atMs, scene, prev), revived: ["otavio"] });

const row = (events: Ev[], durationMs = 60_000) => runDramaProbes({ events, actorIds: ["ricardo", "otavio", "sofia"], durationMs }).find((r) => r.probe === "act-rate")!;
const evidence = (events: Ev[], durationMs = 60_000): RateEvidence => row(events, durationMs).evidence as RateEvidence;
const reasons = (ev: RateEvidence): string[] => ev.rejectedReactionExclusions.map((x) => x.reason);

const owei = (who = "sofia", role: Role = "witness", dueAt?: number): { who: string; role: Role; dueAt?: number } => ({ who, role, ...(dueAt === undefined ? {} : { dueAt }) });
const targetlessVerbs = new Set(["die", "recoil", "freeze_gasp", "cry", "storm_off", "tableau", "faint", "slump", "kneel", "flee"]);
const owedShape = (triggerVerb: string, role: Role = "target", atMs = 1500): Ev[] => {
  const principal = role === "target" ? "sofia" : "otavio";
  return [
    started("trigger", "ricardo", triggerVerb, 1000, targetlessVerbs.has(triggerVerb) ? {} : { with: principal }),
    contact("trigger", 1100, [owei("sofia", role)]),
    reaction("trigger", "sofia", role, atMs),
    ...[1500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
  ];
};

describe("issue #309 third-pass REA-3 replaceability and debt integrity", () => {
  it.each(["shove", "slap", "punch", "kill", "hug", "kiss", "restrain", "grab", "push_away"] as const)("never accepts cmd:act as a replacement for the non-replaceable target label of %s", (verb) => {
    const r = row(owedShape(verb, "target"));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs }).toEqual({
      passed: false,
      verdict: "fail",
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
    });
    expect(reasons(ev)).toEqual(["reaction_label_not_replaceable"]);
    expect(ev.malformedReactionPayments).toEqual([{ actId: "trigger", who: "sofia", role: "target", reaction: "cmd:act", reason: "reaction_label_not_replaceable" }]);
  });

  it.each(["glare", "insult", "point", "plead"] as const)("still permits exactly one replaceable target-label command reaction for %s", (verb) => {
    const r = row(owedShape(verb, "target"));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
  });

  it.each(["glare", "insult", "shove", "slap", "punch", "kill", "die", "faint"] as const)("still permits one replaceable witness-label command reaction for %s", (verb) => {
    const r = row(owedShape(verb, "witness"));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
  });

  it.each(["hug", "kiss"] as const)("rejects an impossible %s witness debt despite the choreography's watch step", (verb) => {
    const r = row(owedShape(verb, "witness"));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, reasons: reasons(ev) }).toEqual({
      passed: false,
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      reasons: ["witness_debt_impossible_for_verb"],
    });
    expect(ev.malformedReactionPayments).toEqual([{ actId: "trigger", who: "sofia", role: "witness", reaction: "cmd:act", reason: "witness_debt_impossible_for_verb" }]);
  });

  it("fails closed when one actor is impossibly owed both target and witness roles for one act", () => {
    const events: Ev[] = [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
      contact("trigger", 1100, [owei("sofia", "target"), owei("sofia", "witness")]),
      ...[1500, 2100, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
      reaction("trigger", "sofia", "target", 1500),
      reaction("trigger", "sofia", "witness", 2100),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, reasons: reasons(ev) }).toEqual({
      passed: false,
      measured: 5,
      codes: ["D6"],
      reactionActs: 0,
      reasons: ["contradictory_duplicate_debt", "contradictory_duplicate_debt"],
    });
    expect(ev.malformedReactionPayments.map((x) => x.reason)).toEqual(["contradictory_duplicate_debt", "contradictory_duplicate_debt"]);
  });
});

describe("issue #309 third-pass debt deadlines and payment ordering", () => {
  const E = 1_000_000;
  const timedShape = (reactionAt: number, dueAt: number | undefined, extra: { omitReactionHotelAt?: boolean; omitBeatHotelAt?: boolean } = {}): Ev[] => {
    const beatHotelAt = E + 1100;
    const reactionHotelAt = E + reactionAt;
    return [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio", hotelAt: E + 1000 }),
      contact("trigger", 1100, [owei("sofia", "witness", dueAt)], extra.omitBeatHotelAt === true ? { hotelAt: undefined } : { hotelAt: beatHotelAt }),
      reaction("trigger", "sofia", "witness", reactionAt, extra.omitReactionHotelAt === true ? { hotelAt: undefined } : { hotelAt: reactionHotelAt }),
      started("cry0", "sofia", "cry", reactionAt, { hotelAt: reactionHotelAt }),
      ...[5000, 10_000, 15_000].map((t, i) => started(`cry${i + 1}`, "sofia", "cry", t, { hotelAt: E + t })),
    ];
  };

  it("uses a contract-consistent owed row's own dueAt: exact boundary is inclusive and one millisecond after it is expired", () => {
    const dueAt = E + 4100;
    const valid = evidence(timedShape(4100, dueAt));
    expect({ reactionActs: valid.reactionActs, rejected: valid.rejectedReactionExclusions }).toEqual({ reactionActs: 1, rejected: [] });

    const expired = evidence(timedShape(4101, dueAt));
    expect({ reactionActs: expired.reactionActs, reasons: reasons(expired) }).toEqual({ reactionActs: 0, reasons: ["outside_reaction_deadline"] });
  });

  it("rejects contradictory shorter or longer dueAt rows even when the reaction is inside the row's own timestamp", () => {
    const shorter = evidence(timedShape(2000, E + 2100));
    expect({ reactionActs: shorter.reactionActs, reasons: reasons(shorter) }).toEqual({ reactionActs: 0, reasons: ["contradictory_debt_deadline"] });
    const longer = evidence(timedShape(1500, E + 9999));
    expect({ reactionActs: longer.reactionActs, reasons: reasons(longer) }).toEqual({ reactionActs: 0, reasons: ["contradictory_debt_deadline"] });
  });

  it("fails closed on incomparable or impossible dueAt rows instead of treating them as proof", () => {
    const incomparable = evidence(timedShape(1500, E + 4100, { omitReactionHotelAt: true }));
    expect(reasons(incomparable)).toEqual(["debt_deadline_incomparable"]);
    const contradictory = evidence(timedShape(1500, E + 100));
    expect(reasons(contradictory)).toEqual(["contradictory_debt_deadline"]);
  });

  it.each([
    ["cmd:act:extra", "planner", "malformed_command_reaction"],
    ["cmd:act", "table", "reaction_not_planner_source"],
    ["not_the_table_label", "table", "invalid_table_reaction_label"],
  ] as const)("a malformed earlier payment lookalike (%s from %s) neither spends the debt nor disappears", (label, source, reason) => {
    const events: Ev[] = [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
      contact("trigger", 1100, [owei("sofia", "witness")]),
      reaction("trigger", "sofia", "witness", 1200, { reaction: label, source }),
      reaction("trigger", "sofia", "witness", 2500),
      ...[2500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({ passed: true, measured: 3, reactionActs: 1, rejected: [] });
    expect(ev.malformedReactionPayments).toEqual([{ actId: "trigger", who: "sofia", role: "witness", reaction: label, reason }]);
  });

  it.each([
    ["watch", "table"],
    ["cmd:face", "planner"],
  ] as const)("a valid earlier %s payment from %s does consume the one debt", (label, source) => {
    const events: Ev[] = [
      started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
      contact("trigger", 1100, [owei("sofia", "witness")]),
      reaction("trigger", "sofia", "witness", 1200, { reaction: label, source }),
      reaction("trigger", "sofia", "witness", 2500),
      ...[2500, 5000, 10_000, 15_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, measured: r.measured, reactionActs: ev.reactionActs, reasons: reasons(ev) }).toEqual({ passed: false, measured: 4, reactionActs: 0, reasons: ["debt_already_paid"] });
  });
});

describe("issue #309 third-pass duplicate act_started identity", () => {
  it("makes conflicting same-id timestamp repetition indeterminate instead of collapsing it to a clean pass", () => {
    const r = row([0, 1000, 2000, 3000].map((t) => started("spam", "sofia", "cry", t)));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, codes: r.codes, measured: r.measured, conflicts: ev.conflictingActStartedIds }).toEqual({
      passed: false,
      verdict: "indeterminate",
      codes: [],
      measured: 1,
      conflicts: ["spam"],
    });
    expect(ev.conflictingActStartedRows).toEqual([{ actId: "spam", copies: 4, atMs: [0, 1000, 2000, 3000], actors: ["sofia"], scenes: ["3.1"], verbs: ["cry"] }]);
  });

  it("dedupes only field-for-field identical accidental copies", () => {
    const a = started("same", "sofia", "cry", 1000);
    const b = started("same", "sofia", "cry", 1000);
    const r = row([a, b]);
    expect({ passed: r.passed, measured: r.measured, conflicts: (r.evidence as RateEvidence).conflictingActStartedIds }).toEqual({ passed: true, measured: 1, conflicts: [] });
  });

  it.each([
    ["actor", { actor: "otavio" }],
    ["scene", { scene: "3.2" }],
    ["verb", { verb: "faint" }],
  ] as const)("makes a same-id conflict in %s indeterminate", (field, patch) => {
    const r = row([started("dup", "sofia", "cry", 1000), { ...started("dup", "sofia", "cry", 1000), ...patch }]);
    const ev = r.evidence as RateEvidence;
    expect({ verdict: r.verdict, passed: r.passed, codes: r.codes, conflict: ev.conflictingActStartedRows[0] }).toMatchObject({ verdict: "indeterminate", passed: false, codes: [], conflict: { actId: "dup", copies: 2 } });
    expect(patch).toHaveProperty(field);
  });

  it("keeps duplicate audit when copies compose with openings and a reaction-exclusion attempt", () => {
    const events: Ev[] = [
      cut(0, "1.1"),
      started("trigger", "ricardo", "insult", 58_000, { with: "otavio", scene: "1.1" }),
      contact("trigger", 59_000, [owei("sofia", "witness")], { scene: "1.1" }),
      cut(60_000, "1.2", "1.1"),
      reaction("trigger", "sofia", "witness", 60_200, { scene: "1.1" }),
      started("dup", "sofia", "cry", 60_200, { scene: "1.1" }),
      started("dup", "sofia", "cry", 60_300, { scene: "1.1" }),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.conflictingActStartedRows).toEqual([{ actId: "dup", copies: 2, atMs: [60_200, 60_300], actors: ["sofia"], scenes: ["1.1"], verbs: ["cry"] }]);
    expect(ev.outsideOpeningsActIds).toContain("dup");
    expect(reasons(ev)).toContain("duplicate_act_id");
  });
});

describe("issue #309 third-pass direct initial-scene evidence", () => {
  const glares = [100_000, 110_000, 120_000, 130_000].map((t, i) => started(`g${i}`, "sofia", "glare", t, { with: "otavio", scene: "7.1" }));
  const reopenedEvents = (prefix: Ev[] = []) => [...prefix, cut(30_000, "7.2"), cut(90_000, "7.1"), ...glares];

  it("uses run-start drama_state.scene to reconstruct a quiet initial opening of a reused scene id", () => {
    const r = row(reopenedEvents([state(0, "7.1")]), 150_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, window: ev.perScene["7.1"]?.windowMs }).toEqual({ passed: true, verdict: "pass", measured: 2.6667, window: 90_000 });
    expect(ev.perScene["7.1"]?.openings).toEqual([
      { fromMs: 0, toMs: 30_000, openedBy: "implicit-run-start", closedBy: "scene-cut" },
      { fromMs: 90_000, toMs: 150_000, openedBy: "explicit-cut", closedBy: "run-end" },
    ]);
  });

  it("treats consistent actor_revive.prev as corroboration and conflicting prev evidence as indeterminate", () => {
    const consistent = evidence([state(0, "7.1"), death(20_000), legitimateReviveCut(30_000, "7.2"), revive(30_000, "7.2", "7.1"), cut(90_000, "7.1"), ...glares], 150_000);
    expect({ window: consistent.perScene["7.1"]?.windowMs, conflicts: consistent.sceneEvidenceConflicts }).toEqual({ window: 90_000, conflicts: [] });

    const r = row([state(0, "7.1"), death(20_000), legitimateReviveCut(30_000, "7.2"), revive(30_000, "7.2", "7.9"), cut(90_000, "7.1"), ...glares], 150_000);
    const conflicting = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict, codes: r.codes, window: conflicting.perScene["7.1"]?.windowMs, conflicts: conflicting.sceneEvidenceConflicts.length }).toEqual({
      passed: false,
      verdict: "indeterminate",
      codes: [],
      window: 60_000,
      conflicts: 1,
    });
  });

  it("makes a revive prev row with a missing or wrong cut scene indeterminate rather than treating it as clean evidence", () => {
    const missing = row([state(0, "7.1"), death(20_000), legitimateReviveCut(30_000, "7.2"), { kind: "actor_revive", atMs: 30_000, actor: "otavio", prev: "7.1" }, cut(90_000, "7.1"), ...glares], 150_000);
    const missingEvidence = missing.evidence as RateEvidence;
    expect({ verdict: missing.verdict, conflicts: missingEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "indeterminate",
      conflicts: ["initial_scene_evidence_malformed:actor_revive.scene=missing expected=7.2"],
    });

    const wrong = row([state(0, "7.1"), death(20_000), legitimateReviveCut(30_000, "7.2"), revive(30_000, "7.8", "7.1"), cut(90_000, "7.1"), ...glares], 150_000);
    const wrongEvidence = wrong.evidence as RateEvidence;
    expect({ verdict: wrong.verdict, conflicts: wrongEvidence.sceneEvidenceConflicts }).toEqual({
      verdict: "indeterminate",
      conflicts: ["initial_scene_evidence_malformed:actor_revive.scene=7.8 expected=7.2"],
    });
  });

  it("does not choose between mutually conflicting run-start drama_state rows", () => {
    const r = row([state(0, "7.1"), { ...state(1000, "7.8"), seq: 5 }, { ...state(0, "7.1"), seq: 10 }, cut(30_000, "7.2"), cut(90_000, "7.1"), ...glares], 150_000);
    const ev = r.evidence as RateEvidence;
    expect({ verdict: r.verdict, conflicts: ev.sceneEvidenceConflicts.length, window: ev.perScene["7.1"]?.windowMs }).toEqual({ verdict: "indeterminate", conflicts: 1, window: 60_000 });
  });

  it("keeps a quiet direct-evidence opening conservative at sub-minute and exact-minute total durations", () => {
    const shape = (): Ev[] => [state(0, "7.1"), cut(30_000, "7.2"), cut(50_000, "7.1"), started("x", "sofia", "cry", 55_000, { scene: "7.1" })];
    const short = actRate({ events: shape(), actorIds: ["sofia"], durationMs: 79_999 });
    expect(short.perScene["7.1"]).toMatchObject({ windowMs: 59_999, judged: false });
    const exact = actRate({ events: shape(), actorIds: ["sofia"], durationMs: 80_000 });
    expect(exact.perScene["7.1"]).toMatchObject({ windowMs: 60_000, judged: true });
  });
});
