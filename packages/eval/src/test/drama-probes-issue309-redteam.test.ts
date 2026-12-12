import { describe, expect, it } from "vitest";
import { actRate, runDramaProbes } from "../probes/drama.js";
import { verdictOf } from "../probes/types.js";

type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
type ReactionEv = Extract<Ev, { kind: "act_reaction" }>;
type RateEvidence = {
  reactionActs: number;
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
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
const roleDeadline = (role: "target" | "witness"): number => (role === "target" ? 1500 : 3000);
const started = (actId: string, actor: string, verb: string, atMs: number, extra: Record<string, string | number | boolean> = {}): Ev =>
  ({ kind: "act_started", actId, verb, actor, intensity: 1, scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const reaction = (actId: string, who: string, atMs: number, extra: Record<string, string> = {}): ReactionEv =>
  ({ kind: "act_reaction", actId, who, role: "witness", reaction: "cmd:act", source: "planner", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
const tableReaction = (actId: string, who: string, atMs: number): Ev =>
  ({ kind: "act_reaction", actId, who, role: "witness", reaction: "gasp", source: "table", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs) });
const contact = (actId: string, atMs: number, owed: Array<[string, "target" | "witness"]> = [["sofia", "witness"]], extra: Record<string, string> = {}): Ev => ({
  kind: "act_beat",
  actId,
  beat: "contact",
  witnesses: owed.filter(([, role]) => role === "witness").map(([who]) => who),
  owed: owed.map(([who, role]) => ({ who, role, dueAt: hotelAt(atMs) + roleDeadline(role) })),
  scene: "3.1",
  room: "3",
  atMs,
  hotelAt: hotelAt(atMs),
  ...extra,
});
const cut = (atMs: number, scene: string, prev?: string): Ev => ({ kind: "scene_cut", atMs, scene, ...(prev === undefined ? {} : { prev }), revived: [], removed: [] });
const probes = (events: Ev[], durationMs = 60_000) => runDramaProbes({ events, actorIds: ["ricardo", "otavio", "sofia"], durationMs });
const rateRow = (events: Ev[], durationMs = 60_000) => probes(events, durationMs).find((row) => row.probe === "act-rate")!;
const evidenceOf = (row: ReturnType<typeof rateRow>): RateEvidence => row.evidence as RateEvidence;
const trigger = started("trigger", "ricardo", "shove", 1000, { with: "otavio" });
const owed = contact("trigger", 1100);

describe("issue #309 second-pass adversarial reaction eligibility", () => {
  it("never exempts targeted non-solo glares through cmd:act, so four repetitions remain an ordinary D6 failure", () => {
    const glares = [1500, 5000, 10_000, 15_000].map((atMs, i) => started(`glare${i}`, "sofia", "glare", atMs, { with: "otavio" }));
    const row = rateRow([trigger, owed, ...glares, reaction("trigger", "sofia", 1500)]);
    const ev = evidenceOf(row);
    expect({
      passed: row.passed,
      verdict: verdictOf(row),
      explicitVerdict: row.verdict ?? null,
      measured: row.measured,
      codes: row.codes,
      reactionActs: ev.reactionActs,
      sceneActs: ev.perScene["3.1"]?.acts,
      repeatedActs: ev.perScene["3.1"]?.perActor["sofia"]?.repeatedActs,
    }).toEqual({ passed: false, verdict: "fail", explicitVerdict: null, measured: 4, codes: ["D6"], reactionActs: 0, sceneActs: 5, repeatedActs: 4 });
    expect(ev.rejectedReactionExclusions).toEqual([{ actId: "glare0", triggeringActId: "trigger", who: "sofia", reason: "candidate_not_solo_act" }]);
  });

  it("still exempts one legitimate target-none solo cry, but not a solo verb carrying a forbidden target", () => {
    const valid = evidenceOf(rateRow([trigger, owed, started("cry", "sofia", "cry", 1500), reaction("trigger", "sofia", 1500)]));
    expect({ reactionActs: valid.reactionActs, sceneActs: valid.perScene["3.1"]?.acts, rejected: valid.rejectedReactionExclusions }).toEqual({ reactionActs: 1, sceneActs: 1, rejected: [] });

    const targetedSolo = evidenceOf(rateRow([trigger, owed, started("badcry", "sofia", "cry", 1500, { with: "otavio" }), reaction("trigger", "sofia", 1500)]));
    expect({ reactionActs: targetedSolo.reactionActs, sceneActs: targetedSolo.perScene["3.1"]?.acts, rejected: targetedSolo.rejectedReactionExclusions }).toEqual({
      reactionActs: 0,
      sceneActs: 2,
      rejected: [{ actId: "badcry", triggeringActId: "trigger", who: "sofia", reason: "candidate_not_solo_act" }],
    });
  });

  it("does not exempt through malformed command labels or non-planner/missing reaction sources", () => {
    const candidate = started("srcry", "sofia", "cry", 1500);
    const table = evidenceOf(rateRow([trigger, owed, candidate, { ...reaction("trigger", "sofia", 1500), source: "table" }]));
    expect({ reactionActs: table.reactionActs, reasons: table.rejectedReactionExclusions.map((x) => x.reason) }).toEqual({ reactionActs: 0, reasons: ["reaction_not_planner_source"] });

    const missingSource: Ev = { kind: "act_reaction", actId: "trigger", who: "sofia", role: "witness", reaction: "cmd:act", scene: "3.1", room: "3", atMs: 1500, hotelAt: hotelAt(1500) };
    const missing = evidenceOf(rateRow([trigger, owed, candidate, missingSource]));
    expect({ reactionActs: missing.reactionActs, reasons: missing.rejectedReactionExclusions.map((x) => x.reason) }).toEqual({ reactionActs: 0, reasons: ["reaction_not_planner_source"] });

    const lookalike = evidenceOf(rateRow([trigger, owed, candidate, { ...reaction("trigger", "sofia", 1500), reaction: "cmd:act:extra" }]));
    expect({ reactionActs: lookalike.reactionActs, rejected: lookalike.rejectedReactionExclusions, sceneActs: lookalike.perScene["3.1"]?.acts }).toEqual({ reactionActs: 0, rejected: [], sceneActs: 2 });
  });

  it("does not let one reaction erase a malformed duplicated act id", () => {
    const ev = evidenceOf(rateRow([
      trigger,
      owed,
      started("dupcry", "sofia", "cry", 1500),
      started("dupcry", "sofia", "cry", 10_000),
      reaction("trigger", "sofia", 1500),
    ]));
    expect({ reactionActs: ev.reactionActs, sceneActs: ev.perScene["3.1"]?.acts, rejected: ev.rejectedReactionExclusions }).toEqual({
      reactionActs: 0,
      sceneActs: 2,
      rejected: [{ actId: "dupcry", triggeringActId: "trigger", who: "sofia", reason: "duplicate_act_id" }],
    });
  });

  it("reports wrong-scene exemption attempts while preserving strict non-exemption", () => {
    const reactionScene = evidenceOf(rateRow([trigger, owed, started("ws", "sofia", "cry", 1500), reaction("trigger", "sofia", 1500, { scene: "3.2" })]));
    expect({ reactionActs: reactionScene.reactionActs, rejected: reactionScene.rejectedReactionExclusions }).toEqual({
      reactionActs: 0,
      rejected: [{ actId: "ws", triggeringActId: "trigger", who: "sofia", reason: "scene_mismatch" }],
    });

    const candidateScene = evidenceOf(rateRow([trigger, owed, started("cs", "sofia", "cry", 1500, { scene: "3.2" }), reaction("trigger", "sofia", 1500)]));
    expect({ reactionActs: candidateScene.reactionActs, rejected: candidateScene.rejectedReactionExclusions }).toEqual({
      reactionActs: 0,
      rejected: [{ actId: "cs", triggeringActId: "trigger", who: "sofia", reason: "scene_mismatch" }],
    });
  });

  it("does not let pre-contact reaction noise spend the debt a later valid cmd:act reaction pays", () => {
    const events = [trigger, tableReaction("trigger", "sofia", 1050), owed, started("paid", "sofia", "cry", 1500), reaction("trigger", "sofia", 1500)];
    const rows = probes(events);
    const rate = evidenceOf(rows.find((row) => row.probe === "act-rate")!);
    const latency = rows.find((row) => row.probe === "reaction-latency-p90-target")!.evidence as { beforeContact: Array<{ actId: string; who: string }> };
    expect({ reactionActs: rate.reactionActs, rejected: rate.rejectedReactionExclusions, beforeContact: latency.beforeContact }).toEqual({ reactionActs: 1, rejected: [], beforeContact: [{ actId: "trigger", who: "sofia" }] });

    const noisyCommand = evidenceOf(rateRow([trigger, reaction("trigger", "sofia", 1050), owed, started("paid", "sofia", "cry", 1500), reaction("trigger", "sofia", 1500)]));
    expect({ reactionActs: noisyCommand.reactionActs, reasons: noisyCommand.rejectedReactionExclusions.map((x) => x.reason) }).toEqual({ reactionActs: 1, reasons: ["outside_reaction_deadline"] });
  });

  it("keeps outside-opening evidence when the same act is otherwise validly reaction-excluded", () => {
    const events: Ev[] = [
      cut(0, "1.1"),
      started("trigger", "ricardo", "shove", 58_000, { with: "otavio", scene: "1.1" }),
      contact("trigger", 59_000, [["sofia", "witness"]], { scene: "1.1", room: "1" }),
      cut(60_000, "1.2", "1.1"),
      started("latecry", "sofia", "cry", 60_200, { scene: "1.1" }),
      reaction("trigger", "sofia", 60_200, { scene: "1.1" }),
    ];
    const row = rateRow(events, 120_000);
    const ev = evidenceOf(row);
    expect({
      passed: row.passed,
      verdict: row.verdict ?? null,
      measured: row.measured,
      codes: row.codes,
      reactionActs: ev.reactionActs,
      topOutside: ev.outsideOpeningsActIds,
      sceneOutside: ev.perScene["1.1"]?.outsideOpeningsActIds,
      sceneActs: ev.perScene["1.1"]?.acts,
      sofiaCounted: ev.perScene["1.1"]?.perActor["sofia"],
    }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 1,
      codes: [],
      reactionActs: 1,
      topOutside: ["latecry"],
      sceneOutside: ["latecry"],
      sceneActs: 1,
      sofiaCounted: undefined,
    });
  });
});

describe("issue #309 second-pass scene-opening reconstruction", () => {
  const reopenActs = (prefix: string, times: number[]): Ev[] => times.map((atMs, i) => started(`${prefix}${i}`, "sofia", "glare", atMs, { with: "otavio", scene: "7.1" }));
  const reopened = (events: Ev[]) => actRate({ events, actorIds: ["sofia"], durationMs: 150_000 }).perScene["7.1"];

  it("uses scene_cut.prev to reconstruct a quiet implicit first opening of a reopened scene", () => {
    const scene = reopened([cut(30_000, "7.2", "7.1"), cut(90_000, "7.1", "7.2"), ...reopenActs("q", [100_000, 110_000, 120_000, 130_000])]);
    expect(scene).toMatchObject({ acts: 4, windowMs: 90_000, judged: true, outsideOpeningsActIds: [] });
    expect(scene?.openings).toEqual([
      { fromMs: 0, toMs: 30_000, openedBy: "implicit-run-start", closedBy: "scene-cut" },
      { fromMs: 90_000, toMs: 150_000, openedBy: "explicit-cut", closedBy: "run-end" },
    ]);
    expect(scene?.perActor["sofia"]?.repetitionPerMinute).toBeCloseTo(4 / 1.5, 10);
  });

  it("keeps numerator and denominator inside the same reopened openings and exposes an act between them", () => {
    const scene = reopened([
      started("early", "sofia", "glare", 10_000, { with: "otavio", scene: "7.1" }),
      cut(30_000, "7.2", "7.1"),
      started("mid", "sofia", "glare", 50_000, { with: "otavio", scene: "7.1" }),
      cut(90_000, "7.1", "7.2"),
      ...reopenActs("late", [100_000, 110_000, 120_000]),
    ]);
    expect(scene).toMatchObject({ acts: 4, windowMs: 90_000, outsideOpeningsActIds: ["mid"] });
    expect(scene?.perActor["sofia"]).toMatchObject({ repeatedActs: 4 });
    expect(scene?.perActor["sofia"]?.repetitionPerMinute).toBeCloseTo(4 / 1.5, 10);
  });

  it("does not invent a quiet initial opening without prev, while a conflicting prev leaves contrary pre-cut acts outside", () => {
    const missing = reopened([cut(30_000, "7.2"), cut(90_000, "7.1"), ...reopenActs("m", [100_000])]);
    expect({ windowMs: missing?.windowMs, openings: missing?.openings }).toEqual({ windowMs: 60_000, openings: [{ fromMs: 90_000, toMs: 150_000, openedBy: "explicit-cut", closedBy: "run-end" }] });

    const conflicting = reopened([
      started("contrary", "sofia", "glare", 10_000, { with: "otavio", scene: "7.1" }),
      cut(30_000, "7.2", "7.9"),
      cut(90_000, "7.1", "7.2"),
      ...reopenActs("c", [100_000]),
    ]);
    expect({ windowMs: conflicting?.windowMs, openings: conflicting?.openings, outside: conflicting?.outsideOpeningsActIds }).toEqual({
      windowMs: 60_000,
      openings: [{ fromMs: 90_000, toMs: 150_000, openedBy: "explicit-cut", closedBy: "run-end" }],
      outside: ["contrary"],
    });
  });

  it("represents a zero-length opening exactly, judges nothing from it, and exposes acts stamped there", () => {
    const r = actRate({ events: [cut(0, "7.1"), cut(0, "7.2"), started("instant", "sofia", "glare", 0, { with: "otavio", scene: "7.1" })], actorIds: ["sofia"], durationMs: 60_000 });
    expect(r.perScene["7.1"]).toMatchObject({ acts: 0, windowMs: 0, judged: false, outsideOpeningsActIds: ["instant"] });
    expect(r.perScene["7.1"]?.openings).toEqual([{ fromMs: 0, toMs: 0, openedBy: "explicit-cut", closedBy: "scene-cut" }]);
    expect(r.outsideOpeningsActIds).toEqual(["instant"]);
  });
});
