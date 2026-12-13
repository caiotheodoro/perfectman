import { describe, it, expect } from "vitest";
import type { ActStartedEvent } from "../drama/index.js";
import { actRate, bodyActRate, verbDiversity } from "../probes/drama.js";
import { PROBE_BANDS } from "../probes/types.js";
import { bodyAct, input, sceneCut, started, ROOM } from "./drama-probe-fixtures.js";

describe("bands", () => {
  it("seeds the drama probes in PROBE_BANDS", () => {
    expect(PROBE_BANDS["act-rate"]).toEqual([0, 3]);
    expect(PROBE_BANDS["reaction-latency-p90-target"]).toEqual([0, 1500]);
    expect(PROBE_BANDS["reaction-latency-p90-witness"]).toEqual([0, 3000]);
    expect(PROBE_BANDS["witness-coverage"]).toEqual([0.8, 1]);
    expect(PROBE_BANDS["ladder-compliance"]).toEqual([1, 1]);
    expect(PROBE_BANDS["dead-speech"]).toEqual([0, 0]);
    expect(PROBE_BANDS["consent-violation"]).toEqual([0, 0]);
    // informational: nothing can fail them
    expect(PROBE_BANDS["body-act-rate"]![0]).toBe(0);
    expect(PROBE_BANDS["body-act-rate"]![1]).toBeGreaterThan(1e6);
    expect(PROBE_BANDS["verb-diversity"]).toEqual([0, 1]);
  });
});

describe("body-act-rate", () => {
  it("counts gestures, expressions, pairs and appearance changes per actor-minute", () => {
    const events = [
      bodyAct("a", 1000, "gesture", "wave"),
      bodyAct("a", 2000, "expression", "smile"),
      bodyAct("b", 3000, "pair", "kiss"),
      bodyAct("c", 4000, "appearance", "sparkle"),
      bodyAct("d", 5000, "gesture", "laugh"),
      bodyAct("d", 6000, "gesture", "wave"),
      bodyAct("d", 7000, "gesture", "thumbs"),
      bodyAct("d", 8000, "gesture", "blow"),
    ];
    // 8 acts / (4 actors x 2 minutes)
    expect(bodyActRate(input(events, { durationMs: 120_000 }))).toMatchObject({ measured: 1, bodyActs: 8, actorMinutes: 8 });
  });

  it("does not count a pair's reaction, standing still, humans, or actors outside the list", () => {
    const events = [
      bodyAct("a", 1000, "pair_reaction", "kiss"),
      bodyAct("a", 2000, "gesture", "stand"),
      bodyAct("a", 3000, "gesture", "idle"),
      bodyAct("a", 4000, "gesture", "stop"),
      bodyAct("h:9", 5000, "gesture", "wave"),
      bodyAct("stranger", 6000, "gesture", "wave"),
      bodyAct("b", 7000, "gesture", "wave"),
    ];
    expect(bodyActRate(input(events, { durationMs: 60_000 }))).toMatchObject({ bodyActs: 1, measured: 0.25 });
  });

  it("reads the minutes off the events' span when no duration is given", () => {
    const events = [bodyAct("a", 0), bodyAct("a", 60_000), bodyAct("b", 120_000)];
    expect(bodyActRate(input(events, { actorIds: ["a", "b"] })).measured).toBe(3 / (2 * 2));
  });

  it("is zero for no events, no actors, or no time", () => {
    expect(bodyActRate(input([])).measured).toBe(0);
    expect(bodyActRate(input([bodyAct("a", 1000)], { actorIds: [], durationMs: 60_000 })).measured).toBe(0);
    expect(bodyActRate(input([bodyAct("a", 1000)])).measured).toBe(0); // a single instant has no span
  });
});

describe("act-rate (D6 spam guard)", () => {
  const burst = (n: number, spacingMs: number, room = ROOM): ActStartedEvent[] =>
    Array.from({ length: n }, (_, i) => started(`${room}-${i}`, i * spacingMs, "a", "glare", { room }));

  it("passes exactly at the ceiling of 3 per scene-minute", () => {
    const r = actRate(input(burst(3, 20_000), { durationMs: 60_000 }));
    expect(r.measured).toBe(3);
    expect(r.measured).toBeLessThanOrEqual(PROBE_BANDS["act-rate"]![1]);
  });

  it("does not judge a scene whose window never reached a minute: no extrapolation, no verdict (ADR-0030)", () => {
    const r = actRate(input(burst(4, 2_000)));
    // 4 acts in a 6 s scene: the window is shorter than a minute, so there is no per-minute rate to judge.
    expect(r.perScene[ROOM]).toMatchObject({ acts: 4, windowMs: 6_000, judged: false });
    expect(r.unjudgedScenes).toEqual([ROOM]);
    expect(r.measured).toBe(0);
    expect(r.worstScene).toBeUndefined();
  });

  it("judges the same burst once the scene really is open for a minute, and fails it over the ceiling", () => {
    const r = actRate(input(burst(4, 2_000), { durationMs: 60_000 }));
    expect(r.perScene[ROOM]).toMatchObject({ acts: 4, windowMs: 60_000, minutes: 1, perMinute: 4, judged: true });
    expect(r.measured).toBe(4);
    expect(r.measured).toBeGreaterThan(PROBE_BANDS["act-rate"]![1]);
  });

  it("judges a window of exactly a minute, and none shorter", () => {
    expect(actRate(input(burst(2, 1_000), { durationMs: 60_000 })).perScene[ROOM]!.judged).toBe(true);
    expect(actRate(input(burst(2, 1_000), { durationMs: 59_999 })).perScene[ROOM]!.judged).toBe(false);
  });

  it("is judged on the busiest scene, so a spammed room is not diluted by a quiet one", () => {
    const events = [...burst(5, 5_000, "17"), started("q1", 0, "b", "glare", { room: "18" })];
    const r = actRate(input(events, { durationMs: 120_000 }));
    expect(r.perScene["17"]).toMatchObject({ acts: 5, windowMs: 120_000, minutes: 2, perMinute: 2.5, judged: true, perActor: { a: { acts: 5, perMinute: 2.5, repeatedVerb: "glare", repeatedActs: 5, repetitionPerMinute: 2.5 } } });
    expect(r.perScene["18"]).toMatchObject({ acts: 1, windowMs: 120_000, minutes: 2, perMinute: 0.5, judged: true, perActor: { b: { acts: 1, perMinute: 0.5, repeatedVerb: "glare", repeatedActs: 1, repetitionPerMinute: 0.5 } } });
    expect(r.measured).toBe(2.5);
    expect(r.worstScene).toBe("17");
    expect(r.worstActor).toBe("a");
  });

  it("keeps crowd and distinct-act activity visible without calling it same-act repetition (ADR-0030)", () => {
    // 8 acts in a minute scene-wide, but nobody repeats the same verb three times: the murder scene's shape, glare-insult-kill plus the witnesses' tending.
    const events = [
      started("g1", 1_000, "a", "glare"),
      started("i1", 9_000, "a", "insult"),
      started("k1", 20_000, "a", "kill", { with: "b" }),
      started("t1", 23_000, "c", "tend_fallen", { with: "b" }),
      started("t2", 25_000, "d", "tend_fallen", { with: "b" }),
      started("t3", 30_000, "b", "tend_fallen", { with: "b" }),
      started("g2", 40_000, "b", "glare"),
      started("t4", 50_000, "c", "tableau"),
    ];
    const r = actRate(input(events, { durationMs: 60_000 }));
    expect(r.perScene[ROOM]!.acts).toBe(8);
    expect(r.measured).toBe(1);
    expect(r.worstActor).toBe("a");
    expect(r.worstVerb).toBe("glare");
    expect(r.perScene[ROOM]!.perActor["a"]).toMatchObject({ acts: 3, perMinute: 3, repeatedActs: 1, repetitionPerMinute: 1 });
    expect(r.measured).toBeLessThanOrEqual(PROBE_BANDS["act-rate"]![1]);
  });

  it("still convicts one actor's same-verb repetition when the rest of the cast is quiet", () => {
    const events = [...burst(4, 10_000), started("x1", 5_000, "b", "glare"), started("x2", 15_000, "c", "glare")];
    const r = actRate(input(events, { durationMs: 60_000 }));
    expect(r.measured).toBe(4);
    expect(r.worstActor).toBe("a");
    expect(r.worstVerb).toBe("glare");
    expect(r.measured).toBeGreaterThan(PROBE_BANDS["act-rate"]![1]);
  });

  it("does not convict a ladder-compliant sequence of distinct verbs as repetition", () => {
    const events = [
      started("l1", 1_000, "a", "glare"),
      started("l2", 20_000, "a", "insult"),
      started("l3", 30_000, "a", "shove"),
      started("l4", 50_000, "a", "slap"),
    ];
    const r = actRate(input(events, { durationMs: 60_000 }));
    expect(r.perScene[ROOM]).toMatchObject({ acts: 4, judged: true, perMinute: 1 });
    expect(r.measured).toBe(1);
    expect(r.perScene[ROOM]!.perActor["a"]).toMatchObject({ acts: 4, perMinute: 4, repeatedActs: 1, repetitionPerMinute: 1 });
  });

  it("falls back to the run's span for every scene when no duration and no cuts are given", () => {
    const events = [...burst(2, 120_000), ...burst(1, 0, "18")];
    const r = actRate(input(events));
    // No scene_cut and no durationMs: the only honest window is the observed run span, shared by both rooms.
    expect(r.perScene["17"]!.minutes).toBe(2);
    expect(r.perScene["18"]!.minutes).toBe(2);
  });

  it("derives each scene's own window from the scene cuts, not from the run's length", () => {
    // Run of 110 s, cut at 62 s: the first scene is open 62 s (judged), the second 48 s (not judged).
    const events = [
      started("k1", 20_000, "a", "kill", { scene: "1.1", with: "b" }),
      sceneCut(62_000, "1.2", [], []),
      started("k2", 90_000, "a", "kill", { scene: "1.2", with: "b" }),
    ];
    const r = actRate(input(events, { durationMs: 110_000 }));
    expect(r.perScene["1.1"]).toMatchObject({ acts: 1, windowMs: 62_000, judged: true });
    expect(r.perScene["1.1"]!.perMinute).toBeCloseTo(1 / (62_000 / 60_000), 10);
    expect(r.perScene["1.2"]).toMatchObject({ acts: 1, windowMs: 48_000, judged: false });
    expect(r.worstScene).toBe("1.1");
  });

  it("opens the first scene at the run's start, so quiet time before its first act is part of the window", () => {
    const r = actRate(input([started("a1", 30_000, "a", "glare")], { durationMs: 120_000 }));
    expect(r.perScene[ROOM]).toMatchObject({ acts: 1, windowMs: 120_000, minutes: 2, perMinute: 0.5, judged: true });
  });

  it("counts an act once however many times its start was logged", () => {
    const e = started("dup", 0, "a", "glare");
    expect(actRate(input([e, e, e], { durationMs: 60_000 })).measured).toBe(1);
  });

  it("is zero with no acts", () => {
    expect(actRate(input([bodyAct("a", 0)])).measured).toBe(0);
    expect(actRate(input([])).perScene).toEqual({});
  });
});

describe("verb-diversity", () => {
  const acts = (verbs: string[]): ActStartedEvent[] => verbs.map((v, i) => started(`a${i}`, i * 1000, "a", v));

  it("is distinct verbs over acts once there are 5 acts", () => {
    expect(verbDiversity(input(acts(["glare", "insult", "shove", "slap", "punch"])))).toMatchObject({ measured: 1, judged: true, acts: 5, distinct: 5 });
    expect(verbDiversity(input(acts(["slap", "slap", "slap", "shove", "shove", "shove"])))).toMatchObject({ measured: 2 / 6, judged: true });
  });

  it("is not judged below 5 acts and reads 1 then", () => {
    expect(verbDiversity(input(acts(["slap", "slap", "slap", "slap"])))).toMatchObject({ measured: 1, judged: false, acts: 4 });
    expect(verbDiversity(input([]))).toMatchObject({ measured: 1, judged: false, acts: 0 });
  });

  it("counts a duplicated act_started once", () => {
    const e = acts(["slap"])[0]!;
    expect(verbDiversity(input([e, e, e, e, e])).acts).toBe(1);
  });
});
