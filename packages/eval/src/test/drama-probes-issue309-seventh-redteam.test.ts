import { describe, expect, it } from "vitest";
import { extractDramaEvents } from "../drama/index.js";
import { runDramaProbes } from "../probes/drama.js";
import { wire } from "./drama-contract-kit.js";

type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
type Role = Extract<Ev, { kind: "act_reaction" }>["role"];
type StartedEv = Extract<Ev, { kind: "act_started" }>;
type BeatEv = Extract<Ev, { kind: "act_beat" }>;
type ReactionEv = Extract<Ev, { kind: "act_reaction" }>;
type CutEv = Extract<Ev, { kind: "scene_cut" }>;
type StateEv = Extract<Ev, { kind: "drama_state" }>;
type ReviveEv = Extract<Ev, { kind: "actor_revive" }>;
type DeathEv = Extract<Ev, { kind: "actor_death" }>;
type RateEvidence = {
  reactionActs: number;
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
  sceneEvidenceConflicts: string[];
  outsideOpeningsActIds: string[];
  unjudgedScenes: string[];
  perScene: Record<string, {
    acts: number;
    windowMs: number;
    judged: boolean;
    openings: Array<{ fromMs: number; toMs: number; openedBy: string; closedBy: string }>;
    outsideOpeningsActIds: string[];
  }>;
};

const EPOCH = 1_000_000;
const hotelAt = (atMs: number): number => EPOCH + atMs;
const deadline = (role: Role): number => (role === "target" ? 1500 : 3000);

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
const cut = (atMs: number, scene: string, prev?: string, extra: Record<string, unknown> = {}): CutEv =>
  ({ kind: "scene_cut", atMs, scene, ...(prev === undefined ? {} : { prev }), revived: [], removed: [], hotelAt: hotelAt(atMs), ...extra });
const state = (atMs: number, scene: string, extra: Record<string, unknown> = {}): StateEv => ({ kind: "drama_state", atMs, scene, optIn: [], hotelAt: hotelAt(atMs), ...extra });
const revive = (actor: string, atMs: number, scene: string, prev: string, extra: Record<string, unknown> = {}): ReviveEv =>
  ({ kind: "actor_revive", actor, atMs, scene, prev, hotelAt: hotelAt(atMs), ...extra });
const death = (actor: string, atMs: number, extra: Record<string, unknown> = {}): DeathEv => ({ kind: "actor_death", actor, atMs, cause: "kill", scene: "3.1", hotelAt: hotelAt(atMs), ...extra });

const actors = ["ricardo", "otavio", "sofia", "ana"];
const row = (events: Ev[], durationMs = 60_000) => runDramaProbes({ events, actorIds: actors, durationMs }).find((r) => r.probe === "act-rate")!;
const rejectionReasons = (ev: RateEvidence): string[] => ev.rejectedReactionExclusions.map((x) => x.reason);

const causalityFixture = (candidateFirst: boolean): Ev[] => {
  const candidate = started("cry0", "sofia", "cry", 1400);
  const acceptance = reaction("trigger", "sofia", "witness", 1400);
  return [
    started("trigger", "ricardo", "insult", 1000, { with: "otavio" }),
    contact("trigger", 1100, [{ who: "sofia", role: "witness" }], ["sofia"]),
    ...(candidateFirst ? [candidate, acceptance] : [acceptance, candidate]),
    ...[5000, 10_000, 15_000].map((t, i) => started(`cry${i + 1}`, "sofia", "cry", t)),
  ];
};

describe("issue #309 seventh-pass exact simultaneous input-order causality", () => {
  it("does not treat an act input-before planner acceptance at the same instant as execution of that acceptance", () => {
    const r = row(causalityFixture(true));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "fail", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: rejectionReasons(ev) }).toEqual({
      passed: false,
      verdict: "fail",
      measured: 4,
      codes: ["D6"],
      reactionActs: 0,
      rejected: ["candidate_before_planner_reaction"],
    });
  });

  it("keeps the reversed input order as the valid simultaneous execution control", () => {
    const r = row(causalityFixture(false));
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, codes: r.codes, reactionActs: ev.reactionActs, rejected: ev.rejectedReactionExclusions }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 3,
      codes: [],
      reactionActs: 1,
      rejected: [],
    });
  });

  it.each(["act-before-reaction", "reaction-before-act"] as const)("extraction preserves simultaneous wire order %s", (order) => {
    const act = wire({ t: "act_started", act_id: "cry0", verb: "cry", actor: -701, intensity: 1, scene: "3.1", at: EPOCH + 1400 }, 1400);
    const planner = wire({ t: "act_reaction", act_id: "trigger", who: -702, role: "witness", reaction: "cmd:act", source: "planner", at: EPOCH + 1400 }, 1400);
    const frames = order === "act-before-reaction" ? [act, planner] : [planner, act];
    expect(extractDramaEvents(frames).map((event) => event.kind)).toEqual(order === "act-before-reaction" ? ["act_started", "act_reaction"] : ["act_reaction", "act_started"]);
  });
});

describe("issue #309 seventh-pass direct state evidence boundaries", () => {
  it("does not retroactively open time zero from a late first drama_state in a no-cut stream", () => {
    const events: Ev[] = [
      state(30_000, "3.1"),
      ...[40_000, 50_000, 60_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
      state(70_000, "3.2"),
    ];
    const r = row(events, 90_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, unjudged: ev.unjudgedScenes, openings: ev.perScene["3.1"]?.openings }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 0,
      unjudged: ["3.1"],
      openings: [{ fromMs: 30_000, toMs: 70_000, openedBy: "direct-state-transition", closedBy: "direct-state-transition" }],
    });
  });

  it("keeps a legitimate late-resume direct-state control measurable from its own stamp forward", () => {
    const events: Ev[] = [state(30_000, "3.1"), ...[40_000, 50_000, 60_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t))];
    const r = row(events, 100_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, conflicts: ev.sceneEvidenceConflicts, openings: ev.perScene["3.1"]?.openings }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 2.5714,
      conflicts: [],
      openings: [{ fromMs: 30_000, toMs: 100_000, openedBy: "direct-state-transition", closedBy: "run-end" }],
    });
  });

  it("does not let a late pre-cut state stretch a reused scene back to time zero", () => {
    const events: Ev[] = [
      state(30_000, "3.1"),
      cut(60_000, "3.2", "3.1"),
      cut(100_000, "3.1", "3.2"),
      ...[105_000, 110_000, 115_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", openings: ev.perScene["3.1"]?.openings, windowMs: ev.perScene["3.1"]?.windowMs }).toEqual({
      passed: false,
      verdict: "indeterminate",
      openings: [
        { fromMs: 30_000, toMs: 60_000, openedBy: "direct-state-transition", closedBy: "scene-cut" },
        { fromMs: 100_000, toMs: 120_000, openedBy: "explicit-cut", closedBy: "run-end" },
      ],
      windowMs: 50_000,
    });
  });
});

describe("issue #309 seventh-pass initial-scene and revive closure", () => {
  const reusedActs = (): Ev[] => [105_000, 110_000, 115_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t));

  it("does not choose one of several contradictory pre-cut act scenes as the quiet initial opening", () => {
    const events: Ev[] = [
      started("pre-a", "sofia", "cry", 1000),
      { ...started("pre-b", "sofia", "cry", 2000), scene: "3.2" },
      cut(60_000, "3.3"),
      cut(100_000, "3.1", "3.3"),
      ...reusedActs(),
    ];
    const r = row(events, 150_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.sceneEvidenceConflicts).toEqual(expect.arrayContaining([expect.stringContaining("initial_scene_act_scene_conflict:scenes=3.1,3.2")]));
    expect(ev.perScene["3.1"]?.openings).toEqual([{ fromMs: 100_000, toMs: 150_000, openedBy: "explicit-cut", closedBy: "run-end" }]);
  });

  it("keeps unanimous pre-cut act-scene evidence as the weaker quiet-opening fallback", () => {
    const events: Ev[] = [
      started("pre-a", "sofia", "cry", 1000),
      started("pre-b", "sofia", "cry", 2000),
      cut(60_000, "3.3"),
      cut(100_000, "3.1", "3.3"),
      ...reusedActs(),
    ];
    const r = row(events, 150_000);
    const ev = r.evidence as RateEvidence;
    expect(ev.sceneEvidenceConflicts).toEqual([]);
    expect(ev.perScene["3.1"]?.openings).toEqual([
      { fromMs: 0, toMs: 60_000, openedBy: "implicit-run-start", closedBy: "scene-cut" },
      { fromMs: 100_000, toMs: 150_000, openedBy: "explicit-cut", closedBy: "run-end" },
    ]);
  });

  it("makes decisive state/cut sequence contradictions indeterminate with machine-readable audit", () => {
    const r = row([state(40_000, "3.1", { seq: 10 }), cut(60_000, "3.2", "3.1", { seq: 5 }), cut(100_000, "3.1", "3.2", { seq: 6 }), ...reusedActs()], 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(r.passed).toBe(false);
    expect(ev.sceneEvidenceConflicts.some((detail) => detail.startsWith("scene_state_cut_order_conflict"))).toBe(true);
  });

  it("rejects a bare unlisted revive without prior death/body evidence as initial-scene corroboration", () => {
    const r = row([cut(60_000, "3.2", "3.1"), revive("ana", 61_000, "3.2", "3.1"), cut(100_000, "3.1", "3.2"), ...reusedActs()], 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.sceneEvidenceConflicts).toEqual(expect.arrayContaining([
      expect.stringContaining("initial_scene_revive_actor_not_listed:actor=ana"),
      expect.stringContaining("initial_scene_revive_without_prior_death:actor=ana"),
    ]));
  });

  it("detects sequence-misordered revive evidence even when wrapper order puts it between cuts", () => {
    const events: Ev[] = [
      death("ana", 50_000, { seq: 1 }),
      cut(60_000, "3.2", "3.1", { seq: 2, revived: ["ana"] }),
      revive("ana", 61_000, "3.2", "3.1", { seq: 10 }),
      cut(100_000, "3.1", "3.2", { seq: 6 }),
      ...reusedActs(),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.sceneEvidenceConflicts.some((detail) => detail.startsWith("scene_revive_cut_order_conflict"))).toBe(true);
  });

  it("keeps a legitimate listed post-death revive control clean", () => {
    const events: Ev[] = [
      state(0, "3.1"),
      death("ana", 50_000),
      cut(60_000, "3.2", "3.1", { revived: ["ana"] }),
      revive("ana", 61_000, "3.2", "3.1"),
      cut(100_000, "3.1", "3.2"),
      ...reusedActs(),
    ];
    const r = row(events, 150_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, conflicts: ev.sceneEvidenceConflicts }).toEqual({ passed: true, verdict: "pass", measured: 1.6364, conflicts: [] });
  });
});

describe("issue #309 seventh-pass ordered direct transitions across cuts", () => {
  const transitionBase = (laterCut?: Ev): Ev[] => [
    state(0, "3.1"),
    cut(30_000, "3.2", "3.1"),
    state(60_000, "3.3"),
    ...[35_000, 45_000, 55_000].map((t, i) => ({ ...started(`cry${i}`, "sofia", "cry", t), scene: "3.2" })),
    ...(laterCut === undefined ? [] : [laterCut]),
  ];

  it("closes a cut opening at an ordered direct drama_state transition before the next cut", () => {
    const r = row(transitionBase(), 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ verdict: r.verdict ?? "pass", passed: r.passed, openings: ev.perScene["3.2"]?.openings, judged: ev.perScene["3.2"]?.judged }).toEqual({
      verdict: "indeterminate",
      passed: false,
      openings: [{ fromMs: 30_000, toMs: 60_000, openedBy: "explicit-cut", closedBy: "direct-state-transition" }],
      judged: false,
    });
  });

  it("reconciles corroborating later-cut prev evidence with that direct transition", () => {
    const r = row(transitionBase(cut(100_000, "3.4", "3.3")), 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ verdict: r.verdict ?? "pass", passed: r.passed }).toEqual({ verdict: "indeterminate", passed: false });
    expect(ev.perScene["3.2"]?.openings).toEqual([{ fromMs: 30_000, toMs: 60_000, openedBy: "explicit-cut", closedBy: "direct-state-transition" }]);
    expect(ev.sceneEvidenceConflicts).toEqual([]);
  });

  it("does not silently absorb a later-cut prev contradiction as a maximal interval", () => {
    const events: Ev[] = [
      state(0, "3.1"),
      cut(30_000, "3.2", "3.1"),
      ...[35_000, 45_000, 55_000].map((t, i) => ({ ...started(`cry${i}`, "sofia", "cry", t), scene: "3.2" })),
      cut(100_000, "3.4", "3.3"),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.sceneEvidenceConflicts.some((detail) => detail.startsWith("scene_cut_prev_conflict"))).toBe(true);
  });

  it("passes the inverse legitimate ordered-transition control before the first cut", () => {
    const events: Ev[] = [
      state(0, "3.1"),
      state(30_000, "3.2"),
      ...[40_000, 50_000, 60_000].map((t, i) => ({ ...started(`cry${i}`, "sofia", "cry", t), scene: "3.2" })),
      cut(100_000, "3.3", "3.2"),
    ];
    const r = row(events, 160_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, conflicts: ev.sceneEvidenceConflicts, openings: ev.perScene["3.2"]?.openings }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 2.5714,
      conflicts: [],
      openings: [{ fromMs: 30_000, toMs: 100_000, openedBy: "direct-state-transition", closedBy: "scene-cut" }],
    });
  });
});

describe("issue #309 seventh-pass first-cut prev reconciliation and sequence directions", () => {
  it("closes initial-scene reconstruction when first-cut prev contradicts ordered direct state evidence", () => {
    const events: Ev[] = [
      state(0, "3.1"),
      cut(30_000, "3.2", "3.9"),
      cut(100_000, "3.1", "3.2"),
      ...[105_000, 110_000, 115_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ verdict: r.verdict, passed: r.passed, windowMs: ev.perScene["3.1"]?.windowMs, conflicts: ev.sceneEvidenceConflicts }).toEqual({
      verdict: "indeterminate",
      passed: false,
      windowMs: 20_000,
      conflicts: expect.arrayContaining([expect.stringContaining("initial_scene_evidence_conflict:scene_cut.prev=3.9,ordered_scene_evidence=3.1")]),
    });
  });

  it("keeps the coherent first-cut prev/direct-state control free of scene-evidence conflicts", () => {
    const events: Ev[] = [
      state(0, "3.1"),
      cut(30_000, "3.2", "3.1"),
      cut(100_000, "3.1", "3.2"),
      ...[105_000, 115_000, 125_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events, 150_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, conflicts: ev.sceneEvidenceConflicts, windowMs: ev.perScene["3.1"]?.windowMs }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 2.25,
      conflicts: [],
      windowMs: 80_000,
    });
  });

  it("also exposes the inverse wrapper-after/sequence-before state-cut contradiction", () => {
    const events: Ev[] = [
      cut(60_000, "3.2", "3.1", { seq: 5 }),
      state(80_000, "3.1", { seq: 1 }),
      cut(100_000, "3.1", "3.2", { seq: 6 }),
      ...[105_000, 110_000, 115_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.sceneEvidenceConflicts.some((detail) => detail.startsWith("scene_state_cut_order_conflict"))).toBe(true);
  });

  it("keeps a coherent sequence-ordered post-death revive control clean", () => {
    const events: Ev[] = [
      state(0, "3.1"),
      death("ana", 50_000, { seq: 1 }),
      cut(60_000, "3.2", "3.1", { seq: 2, revived: ["ana"] }),
      revive("ana", 61_000, "3.2", "3.1", { seq: 4 }),
      cut(100_000, "3.1", "3.2", { seq: 6 }),
      ...[105_000, 110_000, 115_000].map((t, i) => started(`cry${i}`, "sofia", "cry", t)),
    ];
    const r = row(events, 150_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, conflicts: ev.sceneEvidenceConflicts }).toEqual({ passed: true, verdict: "pass", measured: 1.6364, conflicts: [] });
  });
});

describe("issue #309 seventh-pass exact scene-opening boundaries and sceneless audit", () => {
  const boundaryFixture = (actBeforeCut: boolean): Ev[] => {
    const boundaryAct = { ...started("boundary", "sofia", "cry", 60_000), scene: "3.1" } as Ev;
    const reopen = cut(60_000, "3.1", "3.2");
    return [
      cut(30_000, "3.2", "3.1"),
      ...(actBeforeCut ? [boundaryAct, reopen] : [reopen, boundaryAct]),
      ...[70_000, 80_000].map((t, i) => started(`late${i}`, "sofia", "cry", t)),
    ];
  };

  it("does not count an old-scene act input-before the reopening cut at the exact boundary", () => {
    const r = row(boundaryFixture(true), 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, outside: ev.outsideOpeningsActIds, acts: ev.perScene["3.1"]?.acts }).toEqual({
      passed: false,
      verdict: "indeterminate",
      measured: 1.3333,
      outside: ["boundary"],
      acts: 2,
    });
  });

  it("keeps the reversed exact-boundary input order as the valid control", () => {
    const r = row(boundaryFixture(false), 120_000);
    const ev = r.evidence as RateEvidence;
    expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, outside: ev.outsideOpeningsActIds, acts: ev.perScene["3.1"]?.acts }).toEqual({
      passed: true,
      verdict: "pass",
      measured: 2,
      outside: [],
      acts: 3,
    });
  });

  it.each([
    ["act-before-close-cut", true],
    ["close-cut-before-act", false],
  ] as const)("uses decisive input order at the exact closing boundary: %s", (_label, actBeforeClose) => {
    const boundaryAct = started("closeBoundary", "sofia", "cry", 90_000);
    const closeCut = cut(90_000, "3.2", "3.1");
    const events: Ev[] = [
      ...[30_000, 60_000].map((t, i) => started(`early${i}`, "sofia", "cry", t)),
      ...(actBeforeClose ? [boundaryAct, closeCut] : [closeCut, boundaryAct]),
    ];
    const r = row(events, 120_000);
    const ev = r.evidence as RateEvidence;
    if (actBeforeClose) {
      expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, outside: ev.outsideOpeningsActIds }).toEqual({ passed: true, verdict: "pass", measured: 2, outside: [] });
    } else {
      expect({ passed: r.passed, verdict: r.verdict ?? "pass", measured: r.measured, outside: ev.outsideOpeningsActIds }).toEqual({ passed: false, verdict: "indeterminate", measured: 1.3333, outside: ["closeBoundary"] });
    }
  });

  it("emits a machine-readable conflict for sceneless revision-2 acts in a cut path", () => {
    const sceneless = [0, 10_000, 20_000].map((t, i) => {
      const event = started(`sceneless${i}`, "sofia", "cry", t);
      delete event.scene;
      return event;
    });
    const r = row([...sceneless, cut(30_000, "3.2", "3.1")], 60_000);
    const ev = r.evidence as RateEvidence;
    expect(r.verdict).toBe("indeterminate");
    expect(ev.sceneEvidenceConflicts).toContain("missing_current_contract_scene_evidence_with_cut:actIds=sceneless0,sceneless1,sceneless2");
  });
});
