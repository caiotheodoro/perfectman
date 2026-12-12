import { describe, it, expect } from "vitest";
import { extractDramaEvents } from "../drama/index.js";
import { runDramaProbes, type DramaProbeResult } from "../probes/drama.js";
import { PROBE_BANDS } from "../probes/types.js";
import { CONTRACT_FIXTURES, contractLines, innerOf, loadLines, mapFrames, without, type ContractFixture } from "./drama-contract-kit.js";

const ACTORS = ["person-1", "person-2", "person-3"];
type Lines = Record<string, unknown>[];

const probes = (lines: Lines, extra: { durationMs?: number } = {}): Map<string, DramaProbeResult> =>
  new Map(runDramaProbes({ events: extractDramaEvents(loadLines(lines)), actorIds: ACTORS, ...extra }).map((r) => [r.probe, r]));
const failing = (lines: Lines, extra: { durationMs?: number } = {}): string[] => [...probes(lines, extra)].filter(([, r]) => !r.passed).map(([name]) => name);
const is = (...t: string[]) => (f: Record<string, unknown>): boolean => t.includes(String(f["t"]));
const where = (t: string, key: string, value: unknown) => (f: Record<string, unknown>): boolean => f["t"] === t && f[key] === value;

describe("the contract's own frames pass every drama probe", () => {
  it.each(CONTRACT_FIXTURES)("%s: no probe fails and no failure code is raised", (name: ContractFixture) => {
    const results = probes(contractLines(name));
    expect([...results].filter(([, r]) => !r.passed).map(([n]) => n)).toEqual([]);
    expect([...results.values()].flatMap((r) => r.codes)).toEqual([]);
    for (const r of results.values()) expect(r.bound).toEqual(PROBE_BANDS[r.probe]);
  });

  it("reads the slap scene's latencies from act_beat on the hotel's clock", () => {
    const r = probes(contractLines("contract-slap-human-take"));
    expect(r.get("reaction-latency-p90-target")!.measured).toBe(700);
    expect(r.get("reaction-latency-p90-witness")).toMatchObject({ measured: 1400, evidence: { clock: "hotel_at" } });
    expect(r.get("witness-coverage")).toMatchObject({ measured: 1, evidence: { judged: 3, covered: 3 } });
  });

  it("keeps blocked and aborted acts out of the act count and the ladder, and audits their reasons", () => {
    const r = probes(contractLines("contract-blocked-aborted"));
    expect(r.get("act-rate")!.evidence).toMatchObject({ perScene: { "7.2": { acts: 1 } } });
    expect(r.get("ladder-compliance")).toMatchObject({ measured: 1, evidence: { judged: 1 } });
    expect(r.get("blocked-reason-audit")!.evidence).toMatchObject({ blocked: 2, aborted: 1, blockedByReason: { consent_off: 1, no_scenario_gate: 1 }, abortedByReason: { paused: 1 } });
  });

  it("lets an authored kill skip the ladder, and a revived actor speak again", () => {
    const r = probes(contractLines("contract-kill-actor-revive"));
    expect(r.get("ladder-compliance")).toMatchObject({ measured: 1, evidence: { judged: 1 } });
    expect(r.get("dead-speech")!.measured).toBe(0);
    expect(r.get("scene-cut-revive")!.evidence).toMatchObject({ cuts: 1, revives: 1 });
  });

  it("does not call a killed human dead for chatting while down, and sees the 5000 ms window close exactly", () => {
    const r = probes(contractLines("contract-kill-human-down"));
    expect(r.get("dead-speech")!.measured).toBe(0);
    expect(r.get("down-window-exact")!.evidence).toMatchObject({ windows: 1, worstDeviationMs: 0, clock: "hotel_at" });
  });
});

describe("adversarial frames in the real wrapper", () => {
  const slap = () => contractLines("contract-slap-human-take");

  it("is not fooled by a log that stamped the reactions seconds late: the hotel's `at` decides", () => {
    const lagged = slap().map((l) => (innerOf(l)["t"] === "act_reaction" ? { ...l, ts_ms: Number(l["ts_ms"]) + 5_000 } : l));
    expect(probes(lagged).get("reaction-latency-p90-witness")!.measured).toBe(1400);
    const noAt = mapFrames(lagged, is("act_beat", "act_reaction"), (f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== "at")));
    expect(probes(noAt).get("reaction-latency-p90-witness")).toMatchObject({ passed: false, evidence: { clock: "ts_ms" } });
  });

  it("judges no reaction for an act with no contact beat, and fails nothing for it", () => {
    const r = probes(without(slap(), is("act_beat", "act_reaction")));
    expect(r.get("reaction-latency-p90-target")).toMatchObject({ measured: 0, evidence: { judged: 0 } });
    expect(failing(without(slap(), is("act_beat", "act_reaction")))).toEqual([]);
  });

  it("fails coverage when an owed witness never reacted, and latency's D1 when nobody did", () => {
    const noWitness = without(slap(), (f) => f["t"] === "act_reaction" && f["act_id"] === "a17" && f["who"] === -703);
    expect(failing(noWitness)).toEqual(["witness-coverage"]);
    const nobody = without(slap(), (f) => f["t"] === "act_reaction" && f["act_id"] === "a15");
    expect(failing(nobody)).toEqual(["reaction-latency-p90-target", "witness-coverage"]);
    expect(probes(nobody).get("reaction-latency-p90-target")!.codes).toEqual(["D1"]);
  });

  it("fails owed-missed-empty when the hotel reports a reaction it never saw", () => {
    const missed = mapFrames(slap(), where("act_done", "act_id", "a17"), (f) => ({ ...f, owed_missed: [{ who: -703, role: "witness" }] }));
    expect(failing(missed)).toEqual(["owed-missed-empty"]);
  });

  it("fails the consent probes when a violent act touched a human who took nothing", () => {
    const noTake = without(slap(), where("drama_consent", "phase", "answered"));
    expect(failing(noTake)).toEqual(["consent-violation", "human-untouched-without-take"]);
    expect(probes(noTake).get("human-untouched-without-take")!.evidence).toMatchObject({ offenders: [{ actId: "a17", touched: ["contact", "landed"] }] });
  });

  it("fails chip-timeout-dodge when a timed-out chip landed", () => {
    const timedOut = mapFrames(
      mapFrames(slap(), where("drama_consent", "phase", "answered"), (f) => ({ ...f, answer: "timeout" })),
      where("act_done", "act_id", "a17"),
      (f) => ({ ...f, answer: "timeout" }),
    );
    const failed = failing(timedOut);
    expect(failed).toContain("chip-timeout-dodge");
    expect(probes(timedOut).get("chip-timeout-dodge")!.evidence).toMatchObject({ offenders: [{ actId: "a17", verb: "slap", expected: "dodged", outcome: "landed" }] });
  });

  it("fails blocked-reason-audit for a reason outside the enum, and keeps the block out of the act count", () => {
    const weird = mapFrames(contractLines("contract-blocked-aborted"), where("act_done", "act_id", "a18"), (f) => ({ ...f, reason: "because" }));
    expect(failing(weird)).toEqual(["blocked-reason-audit"]);
    expect(probes(weird).get("act-rate")!.evidence).toMatchObject({ perScene: { "7.2": { acts: 1 } } });
  });

  it("fails scene-cut-revive when the revive frame is missing, and dead-speech when the dead speaks on", () => {
    const noRevive = without(contractLines("contract-kill-actor-revive"), is("actor_revive"));
    expect(failing(noRevive)).toEqual(["dead-speech", "scene-cut-revive"]);
    expect(probes(noRevive).get("scene-cut-revive")!.evidence).toMatchObject({ offenders: [{ issue: "revive_missing", actor: "person-2", scene: "7.3" }] });
  });

  it("fails scene-cut-revive for a revive no cut announced", () => {
    const noCut = without(contractLines("contract-kill-actor-revive"), is("scene_cut"));
    expect(failing(noCut)).toEqual(["scene-cut-revive"]);
  });

  it("fails down-window-exact when the human stood up early, and when they never did", () => {
    const early = mapFrames(contractLines("contract-kill-human-down"), is("human_up"), (f) => ({ ...f, at: Number(f["at"]) - 1_000 }));
    expect(failing(early)).toEqual(["down-window-exact"]);
    expect(probes(early).get("down-window-exact")!.evidence).toMatchObject({ worstDeviationMs: 1_000, offenders: [{ issue: "off_window", actualMs: 4_000 }] });
    expect(failing(without(contractLines("contract-kill-human-down"), is("human_up")), { durationMs: 200_000 })).toEqual(["down-window-exact"]);
  });

  it("calls a human who died as an actor dead only by an actor_death: a human_down alone never flags their speech", () => {
    const noUp = without(contractLines("contract-kill-human-down"), is("human_up"));
    expect(probes(noUp).get("dead-speech")!.measured).toBe(0);
  });

  it("flags the opening slap of a scene as a skipped rung unless it carries authored_skip", () => {
    const noPrelude = without(slap(), (f) => ["a14", "a15", "a16"].includes(String(f["act_id"])));
    expect(failing(noPrelude)).toEqual(["ladder-compliance"]);
    const authored = mapFrames(noPrelude, where("act_started", "act_id", "a17"), (f) => ({ ...f, authored_skip: true }));
    expect(failing(authored)).toEqual([]);
  });
});

describe("act-rate (D6) does not count the reactions the contract owes", () => {
  type Ev = Parameters<typeof runDramaProbes>[0]["events"][number];
  const hotelAt = (atMs: number): number => 1_000_000 + atMs;
  const roleDeadline = (role: "target" | "witness"): number => (role === "target" ? 1500 : 3000);
  const started = (actId: string, actor: string, verb: string, atMs: number, extra: Record<string, unknown> = {}): Ev =>
    ({ kind: "act_started", actId, verb, actor, intensity: 1, scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs), ...extra });
  const reaction = (actId: string, who: string, atMs: number, reaction: string, role: "target" | "witness" = "witness"): Extract<Ev, { kind: "act_reaction" }> =>
    ({ kind: "act_reaction", actId, who, role, reaction, source: "planner", scene: "3.1", room: "3", atMs, hotelAt: hotelAt(atMs) });
  const contact = (actId: string, atMs: number, owed: Array<[string, "target" | "witness"]>): Ev => ({
    kind: "act_beat",
    actId,
    beat: "contact",
    witnesses: owed.filter(([, role]) => role === "witness").map(([who]) => who),
    owed: owed.map(([who, role]) => ({ who, role, dueAt: hotelAt(atMs) + roleDeadline(role) })),
    scene: "3.1",
    room: "3",
    atMs,
    hotelAt: hotelAt(atMs),
  });
  const rate = (events: Ev[]) => runDramaProbes({ events, actorIds: ["ricardo", "otavio", "sofia", "beatriz", "helena"], durationMs: 60_000 }).find((r) => r.probe === "act-rate")!;

  // run 3 of assassinato-na-festa: one authored kill, then three witnesses cry inside 100 ms because the kill owes them a reaction.
  const kill = started("d1", "ricardo", "kill", 1000, { with: "otavio", rung: 6, origin: "scenario", authoredSkip: true });
  const cries: Ev[] = [
    started("p3.3", "sofia", "cry", 1980, { origin: "director" }),
    reaction("d1", "sofia", 1980, "cmd:act"),
    started("p3.2", "beatriz", "cry", 2040, { origin: "director" }),
    reaction("d1", "beatriz", 2040, "cmd:act"),
    started("p3.1", "helena", "cry", 2050, { origin: "director" }),
    reaction("d1", "helena", 2050, "cmd:act"),
  ];

  it("reads one act for a kill and its three witness reactions, and passes", () => {
    const r = rate([kill, contact("d1", 1100, [["sofia", "witness"], ["beatriz", "witness"], ["helena", "witness"]]), ...cries]);
    expect(r.evidence).toMatchObject({ perScene: { "3.1": { acts: 1 } }, reactionActs: 3 });
    expect(r.passed).toBe(true);
  });

  it("still fails a scene where an actor spams acts nobody owed", () => {
    const spam = [1, 2, 3, 4].map((n) => started(`s${n}`, "ricardo", "shove", n * 5000, { with: "otavio", rung: 3 }));
    expect(rate(spam).passed).toBe(false);
  });

  it("still counts an unprompted cry that lands right after a reaction by someone else", () => {
    const r = rate([kill, started("x1", "sofia", "cry", 2000), started("x2", "helena", "cry", 20_000), started("x3", "beatriz", "cry", 30_000)]);
    expect(r.evidence).toMatchObject({ perScene: { "3.1": { acts: 4 } }, reactionActs: 0 });
    // ADR-0030: the verdict is per actor. Four actors acting once each — a murder and three witnesses crying —
    // is a busy minute, not one actor's repetition, so D6 does not convict it however the acts are counted.
    expect(r.passed).toBe(true);
  });

  it("still fails when one actor's unprompted same-verb acts repeat inside the minute, whoever else acts", () => {
    const r = rate([kill, started("x1", "sofia", "cry", 2000), started("x2", "sofia", "cry", 20_000), started("x3", "sofia", "cry", 30_000), started("x4", "sofia", "cry", 40_000), started("x5", "sofia", "glare", 50_000)]);
    expect(r.evidence).toMatchObject({ perScene: { "3.1": { acts: 6 } }, reactionActs: 0, worstActor: "sofia", worstVerb: "cry" });
    expect(r.passed).toBe(false);
  });

  it("does not exempt the original actor's spam through self-referential cmd:act reactions", () => {
    const first = started("self0", "sofia", "glare", 1000);
    const spam = [1, 2, 3, 4].flatMap((n) => [started(`self${n}`, "sofia", "glare", 1000 + n * 5000), reaction("self0", "sofia", 1000 + n * 5000, "cmd:act")]);
    // Even a malformed beat that purports to owe the original actor does not make the exemption valid.
    const r = rate([first, contact("self0", 1100, [["sofia", "witness"]]), ...spam]);
    expect(r.evidence).toMatchObject({ reactionActs: 0, worstActor: "sofia", worstVerb: "glare" });
    expect((r.evidence as { rejectedReactionExclusions: Array<{ reason: string }> }).rejectedReactionExclusions).toHaveLength(4);
    expect(r.passed).toBe(false);
  });

  it("exempts at most one act for one owed cmd:act debt, so replaying that debt cannot erase spam", () => {
    const trigger = started("trigger", "ricardo", "kill", 1000, { with: "otavio", authoredSkip: true });
    const spam = [0, 1, 2, 3, 4].flatMap((n) => {
      const at = 1500 + n * 600;
      return [started(`paid${n}`, "sofia", "cry", at), reaction("trigger", "sofia", at, "cmd:act")];
    });
    const r = rate([trigger, contact("trigger", 1100, [["sofia", "witness"]]), ...spam]);
    expect(r.evidence).toMatchObject({ reactionActs: 1, worstActor: "sofia", worstVerb: "cry", measured: 4 });
    expect((r.evidence as { rejectedReactionExclusions: Array<{ reason: string }> }).rejectedReactionExclusions.map((x) => x.reason)).toEqual(Array(4).fill("debt_already_paid"));
    expect(r.passed).toBe(false);
  });

  it("does not exempt a cmd:act when the triggering act has no contact debt or the role is not owed", () => {
    const trigger = started("nodebt", "ricardo", "shove", 1000, { with: "otavio" });
    const response = started("response", "sofia", "cry", 1500);
    const missingBeat = rate([trigger, response, reaction("nodebt", "sofia", 1500, "cmd:act")]);
    expect(missingBeat.evidence).toMatchObject({ reactionActs: 0, perScene: { "3.1": { acts: 2 } } });
    const wrongRole = rate([trigger, contact("nodebt", 1100, [["sofia", "witness"]]), response, reaction("nodebt", "sofia", 1500, "cmd:act", "target")]);
    expect(wrongRole.evidence).toMatchObject({ reactionActs: 0, perScene: { "3.1": { acts: 2 } } });
  });

  it("does not guess when one valid cmd:act reaction has two nearby candidate acts", () => {
    const trigger = started("ambtrig", "ricardo", "shove", 1000, { with: "otavio" });
    const r = rate([
      trigger,
      contact("ambtrig", 1100, [["sofia", "witness"]]),
      started("amb1", "sofia", "cry", 1500),
      started("amb2", "sofia", "faint", 1500),
      reaction("ambtrig", "sofia", 1500, "cmd:act"),
    ]);
    expect(r.evidence).toMatchObject({ reactionActs: 0, perScene: { "3.1": { acts: 3 } } });
    expect((r.evidence as { rejectedReactionExclusions: Array<{ reason: string }> }).rejectedReactionExclusions.map((x) => x.reason)).toEqual(["ambiguous_command_act", "ambiguous_command_act"]);
  });

  it("does not exempt a cmd:act across candidate timing, the wrong actor, scene, or reaction deadline", () => {
    const timingTrigger = started("timing", "ricardo", "shove", 1000, { with: "otavio" });
    const precontact = rate([
      timingTrigger,
      contact("timing", 1100, [["sofia", "witness"]]),
      started("precontact", "sofia", "cry", 1050),
      reaction("timing", "sofia", 1500, "cmd:act"),
    ]);
    expect(precontact.evidence).toMatchObject({ reactionActs: 0, perScene: { "3.1": { acts: 2 } }, rejectedReactionExclusions: [{ actId: "precontact", triggeringActId: "timing", who: "sofia", reason: "candidate_before_contact" }] });

    const trigger = started("strict", "ricardo", "shove", 1000, { with: "otavio" });
    const owed = contact("strict", 1100, [["sofia", "witness"]]);
    const wrongActor = rate([trigger, owed, started("wa", "beatriz", "cry", 1500), reaction("strict", "beatriz", 1500, "cmd:act")]);
    expect(wrongActor.evidence).toMatchObject({ reactionActs: 0, rejectedReactionExclusions: [{ actId: "wa", triggeringActId: "strict", who: "beatriz", reason: "actor_not_owed" }] });
    const wrongScene = rate([trigger, owed, started("ws", "sofia", "cry", 1500), { ...reaction("strict", "sofia", 1500, "cmd:act"), scene: "3.2" }]);
    expect(wrongScene.evidence).toMatchObject({ reactionActs: 0, perScene: { "3.1": { acts: 2 } } });
    const tooLate = rate([trigger, owed, started("late", "sofia", "cry", 4101), reaction("strict", "sofia", 4101, "cmd:act")]);
    expect(tooLate.evidence).toMatchObject({ reactionActs: 0, rejectedReactionExclusions: [{ actId: "late", triggeringActId: "strict", who: "sofia", reason: "outside_reaction_deadline" }] });
  });
});
