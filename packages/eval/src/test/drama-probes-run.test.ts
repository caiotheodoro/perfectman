import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BodyFrame } from "@perfectman/shared";
import { extractDramaEvents, type BodyActEvent, type DramaEvent } from "../drama/index.js";
import { normalizeFrame } from "../hotel/index.js";
import { bodyActRate, runDramaProbes } from "../probes/drama.js";
import { PROBE_BANDS } from "../probes/types.js";
import { beat, bodyAct, death, done, input, reaction, speech, started } from "./drama-probe-fixtures.js";

describe("runDramaProbes", () => {
  const clean: DramaEvent[] = [
    started("g", 0, "a", "glare", { with: "b", scene: "17" }),
    beat("g", 100, [["b", "target"]]),
    reaction("g", 500, "b", "target"),
    started("i", 10_000, "a", "insult", { with: "b", scene: "17" }),
    beat("i", 10_300, [["b", "target"], ["c", "witness"]]),
    reaction("i", 10_800, "b", "target"),
    reaction("i", 11_300, "c"),
    bodyAct("c", 12_000),
    done("i", 13_300),
  ];
  const names = [
    "body-act-rate",
    "act-rate",
    "reaction-latency-p90-target",
    "reaction-latency-p90-witness",
    "witness-coverage",
    "verb-diversity",
    "ladder-compliance",
    "dead-speech",
    "consent-violation",
    "owed-missed-empty",
    "blocked-reason-audit",
    "chip-timeout-dodge",
    "human-untouched-without-take",
    "scene-cut-revive",
    "down-window-exact",
    "take-contact-windup",
    "harm-window",
    "single-act-done",
    "kill-victim-die-reaction",
  ];

  it("returns one ProbeResult per probe, banded from PROBE_BANDS, passing a clean scene", () => {
    const results = runDramaProbes(input(clean, { durationMs: 60_000 }));
    expect(results.map((r) => r.probe)).toEqual(names);
    for (const r of results) {
      expect(r.bound).toEqual(PROBE_BANDS[r.probe]);
      expect(r.passed).toBe(true);
      expect(r.codes).toEqual([]);
    }
  });

  it("fails the probes a bad scene breaks and attaches evidence and D-codes", () => {
    const bad: DramaEvent[] = [
      started("s", 0, "a", "slap", { with: "h:9", scene: "17" }),
      beat("s", 300, [["c", "witness"]]),
      done("s", 3_300),
      death("b", 4_000),
      speech("b", 5_000),
    ];
    const results = new Map(runDramaProbes(input(bad, { durationMs: 60_000 })).map((r) => [r.probe, r]));
    expect(results.get("ladder-compliance")).toMatchObject({ passed: false, codes: ["D3"], evidence: { offendingActIds: ["s"] } });
    expect(results.get("consent-violation")).toMatchObject({ passed: false, measured: 1, codes: ["D7"], evidence: { offendingActIds: ["s"] } });
    expect(results.get("human-untouched-without-take")).toMatchObject({ passed: false, measured: 1, codes: ["D7"] });
    expect(results.get("dead-speech")).toMatchObject({ passed: false, measured: 1, codes: ["D4"] });
    expect(results.get("reaction-latency-p90-target")).toMatchObject({ passed: true }); // a human target owes nothing
    expect(results.get("witness-coverage")).toMatchObject({ passed: false, codes: ["D1"] });
    expect(results.get("act-rate")).toMatchObject({ passed: true });
  });

  it("returns an explicit indeterminate non-pass, not a green pass or D6 conviction, when every acted scene is unjudged", () => {
    const spam = Array.from({ length: 12 }, (_, i) => started(`u${i}`, i * 5_000, "a", "glare", { with: "b" }));
    const row = runDramaProbes(input(spam, { durationMs: 59_000 })).find((r) => r.probe === "act-rate")!;
    expect(row).toMatchObject({ passed: false, verdict: "indeterminate", measured: 0, codes: [] });
    expect(row.note).toContain("indeterminate");
    expect(row.evidence).toMatchObject({ unjudgedScenes: ["17"] });
    expect((row.evidence as { perScene: Record<string, { perMinute: number | null; acts: number; judged: boolean }> }).perScene["17"]).toMatchObject({ acts: 12, perMinute: null, judged: false });
  });

  it("flips from indeterminate to an ordinary D6 failure exactly at a 60-second window, never before", () => {
    const spam = Array.from({ length: 4 }, (_, i) => started(`b${i}`, i * 2_000, "a", "glare", { with: "b" }));
    const at59999 = runDramaProbes(input(spam, { durationMs: 59_999 })).find((r) => r.probe === "act-rate")!;
    const at60000 = runDramaProbes(input(spam, { durationMs: 60_000 })).find((r) => r.probe === "act-rate")!;
    expect(at59999).toMatchObject({ passed: false, verdict: "indeterminate", codes: [] });
    expect(at60000).toMatchObject({ passed: false, codes: ["D6"], measured: 4 });
    expect(at60000.verdict).toBeUndefined();
  });

  it("does not call a judged scene clean when same-scene acts fall outside every opening and cannot be measured", () => {
    const row = runDramaProbes(input([
      { kind: "scene_cut", atMs: 0, scene: "1.1", revived: [], removed: [] },
      started("inside", 10_000, "a", "glare", { scene: "1.1", with: "b" }),
      { kind: "scene_cut", atMs: 61_000, scene: "1.2", prev: "1.1", revived: [], removed: [] },
      started("outside", 70_000, "a", "glare", { scene: "1.1", with: "b" }),
    ], { durationMs: 120_000 })).find((r) => r.probe === "act-rate")!;
    expect(row.evidence).toMatchObject({ outsideOpeningsActIds: ["outside"] });
    expect(row).toMatchObject({ passed: false, verdict: "indeterminate", codes: [] });
  });

  it("does not collapse a partial measurement into a pass when one judged scene is clean but another acted scene is unjudged", () => {
    const events: DramaEvent[] = [
      { kind: "scene_cut", atMs: 0, scene: "1.1", revived: [], removed: [] },
      started("clean", 10_000, "a", "glare", { scene: "1.1", with: "b" }),
      { kind: "scene_cut", atMs: 61_000, scene: "1.2", prev: "1.1", revived: [], removed: [] },
      started("short", 62_000, "a", "glare", { scene: "1.2", with: "b" }),
    ];
    const row = runDramaProbes({ events, actorIds: ["a", "b"], durationMs: 65_000 }).find((r) => r.probe === "act-rate")!;
    expect(row).toMatchObject({ passed: false, verdict: "indeterminate", codes: [] });
    expect(row.measured).toBeLessThan(1);
    expect(row.evidence).toMatchObject({ worstScene: "1.1", unjudgedScenes: ["1.2"] });
  });

  it("does not convict a ladder-compliant distinct-verb escalation as D6 repetition", () => {
    const ladder = [
      started("l1", 1_000, "a", "glare", { with: "b" }),
      started("l2", 20_000, "a", "insult", { with: "b" }),
      started("l3", 30_000, "a", "shove", { with: "b" }),
      started("l4", 50_000, "a", "slap", { with: "b" }),
    ];
    const results = new Map(runDramaProbes(input(ladder, { durationMs: 60_000 })).map((r) => [r.probe, r]));
    expect(results.get("ladder-compliance")).toMatchObject({ passed: true, measured: 1 });
    expect(results.get("act-rate")).toMatchObject({ passed: true, measured: 1, codes: [] });
    expect(results.get("act-rate")!.evidence).toMatchObject({ worstActor: "a", worstVerb: "glare" });
  });

  it("names D1 when a target never reacted, and D6 when acts are spammed", () => {
    const spam = Array.from({ length: 5 }, (_, i) => [started(`s${i}`, i * 1_000, "a", "glare", { with: "b", scene: "17" }), beat(`s${i}`, i * 1_000, [["b", "target"]])]).flat();
    const results = new Map(runDramaProbes(input(spam, { durationMs: 60_000 })).map((r) => [r.probe, r]));
    expect(results.get("reaction-latency-p90-target")).toMatchObject({ passed: false, codes: ["D1"], evidence: { target: { unreactedActIds: ["s0", "s1", "s2", "s3", "s4"] } } });
    expect(results.get("act-rate")).toMatchObject({ passed: false, codes: ["D6"] });
    expect(results.get("verb-diversity")).toMatchObject({ passed: true, measured: 0.2 });
  });
});

describe("real run 7 frames", () => {
  const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "../drama/__fixtures__/run7-wrapper-excerpt.jsonl");
  const frames: BodyFrame[] = readFileSync(FIXTURE, "utf8")
    .trim()
    .split("\n")
    .map((l) => normalizeFrame(JSON.parse(l) as Record<string, unknown>)!);
  const events = extractDramaEvents(frames);

  it("reads a sane, non-zero body-act-rate per actor-minute", () => {
    const actorIds = [...new Set(events.filter((e): e is BodyActEvent => e.kind === "body_act" && !e.actor.startsWith("h:")).map((e) => e.actor))];
    const durationMs = Math.max(...frames.map((f) => f.atMs)) - Math.min(...frames.map((f) => f.atMs));
    const r = bodyActRate({ events, actorIds, durationMs });
    expect(r.bodyActs).toBeGreaterThan(0);
    expect(r.measured).toBeGreaterThan(0);
    expect(r.measured).toBeLessThan(10); // the 17 baseline runs average 0.86; anything near the hotel's rate limit would be a bug
  });

  it("finds no acts, violence or dead speech in a run from before acts existed", () => {
    const actorIds = ["person-1", "person-2", "person-3", "person-4"];
    const r = new Map(runDramaProbes({ events, actorIds }).map((x) => [x.probe, x]));
    expect(r.get("act-rate")!.measured).toBe(0);
    expect(r.get("ladder-compliance")!.measured).toBe(1);
    expect(r.get("dead-speech")!.measured).toBe(0);
    expect(r.get("consent-violation")!.measured).toBe(0);
  });
});
