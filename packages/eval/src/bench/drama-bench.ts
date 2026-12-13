import { runDramaSim } from "../embodiment/drama-sim.js";
import type { SimConfig, SimResult } from "../embodiment/drama-sim.js";
import { presetSimConfig } from "../embodiment/drama-sim-preset.js";
import { seedState } from "../embodiment/sim-states.js";
import type { SeedRelations } from "../embodiment/sim-states.js";
import type { ScenarioBeat } from "@perfectman/hotel/drama";
import type { ActStartedEvent, DramaEvent } from "../drama/index.js";
import { deriveSheetDrama, mockBeatSheet } from "@perfectman/shared";
import type { ActVerb, BeatSheet, SocialEmotions, CoreMood } from "@perfectman/shared";
import { sheetProbes } from "../probes/sheet.js";
import { verdictOf } from "../probes/types.js";

/**
 * The drama bench: the scenarios the act contract makes checkable, each run offline on the fake grid hotel with the mock model and the real
 * drama director and planner, and judged by rule (the drama probes over the frames, plus what the scenario itself promises). Deterministic: no
 * model, no network, the same frames every run. A scenario passes when every probe is an ordinary pass, no probe is indeterminate, and every check of its own holds, so a regression in the
 * ladder, the budgets, the reaction obligations, death, consent or calm turns the bench gate red (`scripts/ci/check-bench-gate.mjs`).
 */

export type DramaCheck = { name: string; ok: boolean; detail?: string };
export type DramaScenario = { id: string; name: string; build: () => SimConfig | Promise<SimConfig>; check: (r: SimResult) => DramaCheck[] };

export type DramaBenchEntry = { id: string; name: string; passed: boolean; checks: DramaCheck[]; probesFailed: string[]; probesIndeterminate: string[]; acts: number; failed?: string };
export type DramaBenchReport = { scenariosRun: number; scenariosFailed: number; passRate: number; checksRun: number; checksFailed: number; perScenario: DramaBenchEntry[] };

// ---- building blocks ----------------------------------------------------------------------------------------

const REFS = ["ana", "bia", "tomas", "duda"] as const;
const NAMES: Record<string, string> = { ana: "Ana", bia: "Bia", tomas: "Tomas", duda: "Duda" };
const START = 1_000_000;

/** A cold start: nobody feels anything the director reads. */
const CALM = (refs: readonly string[] = REFS) => new Map(refs.map((r) => [r, seedState(r, { others: refs })]));

type Hot = { mood?: Partial<CoreMood>; social?: Partial<SocialEmotions>; relations?: SeedRelations };
/**
 * Anger at its seat: the aggressor of a ladder (dominance past the punch threshold, a grievance toward the victim, a negative event a minute ago). Contempt and
 * resentment stay under the planner's `turn_back` threshold (0.6): a sulk is a de-escalation (LAD-7) and would send the ladder back down.
 */
const AGGRESSOR: Hot = {
  mood: { valence: -0.5, arousal: 0.92, stability: 0.3, energy: 0.92 },
  social: { desireForStatus: 0.95, pride: 0.9, resentment: 0.5, contempt: 0.45, humiliation: 0.5, jealousy: 0.5 },
};

function states(over: Record<string, Hot>, refs: readonly string[] = REFS) {
  return new Map(refs.map((r) => [r, seedState(r, { others: refs, ...(over[r] ?? {}) })]));
}

const grievance = (to: string): SeedRelations => ({ [to]: { resentment: 0.7, lastNegativeAt: START - 60_000 } });

const base = (title: string, over: Partial<SimConfig> & Pick<SimConfig, "states">): SimConfig => ({
  title,
  seed: 1,
  durationMs: 120_000,
  actors: REFS.map((ref) => ({ ref, name: NAMES[ref]! })),
  ...over,
});

const started = (r: SimResult): ActStartedEvent[] => r.events.filter((e): e is ActStartedEvent => e.kind === "act_started");
const of = <K extends DramaEvent["kind"]>(r: SimResult, kind: K): Extract<DramaEvent, { kind: K }>[] => r.events.filter((e): e is Extract<DramaEvent, { kind: K }> => e.kind === kind);
const vetoes = (r: SimResult, reason: string, detail?: string) => r.proposals.filter((p) => /veto$/.test(p.decision) && p.reason === reason && (detail === undefined || p.detail === detail));
const ok = (name: string, value: boolean, detail?: string): DramaCheck => ({ name, ok: value, ...(detail !== undefined ? { detail } : {}) });
const pairVerbs = (r: SimResult, actor: string, target: string): string[] => started(r).filter((a) => a.actor === actor && a.with === target).map((a) => a.verb);
const isSubsequence = (want: readonly string[], got: readonly string[]): boolean => {
  let i = 0;
  for (const g of got) if (g === want[i]) i += 1;
  return i === want.length;
};
/** One line of a script as a scenario author thinks of it (ms into the run, `skip` for the authored skip); `script` numbers them as the compiled body does. */
type BenchBeat = { atMs: number; kind: "act"; actor: string; verb: ScenarioBeat extends infer B ? (B extends { verb: infer V } ? V : never) : never; with?: string; skip?: boolean } | { atMs: number; kind: "cut"; reason: string };
const script = (beats: readonly BenchBeat[]): ScenarioBeat[] =>
  beats.map((b, i): ScenarioBeat => (b.kind === "cut" ? { id: `b${i + 1}`, at_ms: b.atMs, kind: "cut", reason: b.reason } : { id: `b${i + 1}`, at_ms: b.atMs, kind: "act", actor: b.actor, verb: b.verb, ...(b.with ? { with: b.with } : {}), ...(b.skip ? { authored_skip: true as const } : {}) }));
const block = (max_rung: number, may_target: Array<[string, string]> = [], may_die: string[] = []) => ({ max_rung, may_target, may_die, permadeath: false });

// ---- the scenarios --------------------------------------------------------------------------------------------

const CORE_SCENARIOS: readonly DramaScenario[] = [
  {
    id: "drama_ladder_full",
    name: "The full ladder: glare, insult, shove, slap, punch, each one rung after the last",
    build: () => base("ladder-full", { durationMs: 220_000, states: states({ ana: { ...AGGRESSOR, relations: grievance("bia") } }), drama: block(5, [["ana", "bia"]]) }),
    check: (r) => {
      const verbs = pairVerbs(r, "ana", "bia");
      const physical = started(r).filter((a) => ["shove", "slap", "punch", "kill"].includes(a.verb)).map((a) => a.atMs);
      return [
        ok("ana walks the whole ladder toward bia, in order", isSubsequence(["glare", "insult", "shove", "slap", "punch"], verbs), verbs.join(" ")),
        ok("no rung is started two steps over the last (the ladder probe sees no skip)", !r.probes.find((p) => p.probe === "ladder-compliance")?.codes.includes("D3")),
        ok("physical beats are at least 20 s apart", physical.every((t, i) => i === 0 || t - physical[i - 1]! >= 20_000), physical.join(", ")),
        ok("every act that started also ended, once", of(r, "act_done").length === started(r).length),
      ];
    },
  },
  {
    id: "drama_veto_skipped_rung",
    name: "A veto: a model that jumps from glare to slap is refused, and the ladder goes on from where it was",
    build: () => base("veto-skipped-rung", { durationMs: 160_000, states: states({ ana: { ...AGGRESSOR, relations: grievance("bia") } }), drama: block(5, [["ana", "bia"]]), mock: { skip: true } }),
    check: (r) => {
      const refused = vetoes(r, "ladder", "rung").find((p) => p.verb === "slap");
      const slap = started(r).find((a) => a.verb === "slap");
      const shove = started(r).find((a) => a.verb === "shove");
      return [
        ok("the slap after a glare is vetoed as a skipped rung (LAD-1)", refused !== undefined, JSON.stringify(refused)),
        ok("the refused slap never became an act before a shove had", slap === undefined || (shove !== undefined && shove.atMs < slap.atMs)),
        ok("the ladder still climbs afterwards: the step the slap skipped, the shove, starts after the veto", started(r).some((a) => a.verb === "shove" && a.atMs > (refused?.atMs ?? Infinity))),
        ok("no skip reached the hotel", !r.probes.find((p) => p.probe === "ladder-compliance")?.codes.includes("D3")),
      ];
    },
  },
  {
    id: "drama_budget_spacing",
    name: "Budget spacing: a model that proposes a blow every consult gets one physical beat per 20 s",
    build: () => base("budget-spacing", { durationMs: 200_000, states: states({ ana: { ...AGGRESSOR, relations: grievance("bia") } }), drama: block(5, [["ana", "bia"]]), mock: { gap: 1 } }),
    check: (r) => {
      const physical = started(r).filter((a) => ["shove", "slap", "punch", "kill"].includes(a.verb)).map((a) => a.atMs);
      return [
        ok("a blow proposed too soon is vetoed as budget (physical)", vetoes(r, "budget", "physical").length > 0, String(vetoes(r, "budget", "physical").length)),
        ok("two physical beats are never closer than 20 s", physical.length >= 2 && physical.every((t, i) => i === 0 || t - physical[i - 1]! >= 20_000), physical.join(", ")),
        ok("the ladder probe sees no budget breach", !r.probes.find((p) => p.probe === "ladder-compliance")?.codes.includes("D6")),
      ];
    },
  },
  {
    id: "drama_kill_once_per_scene",
    name: "One kill per scene: a second is refused, and a scene cut gives the next one back",
    build: () =>
      base("kill-once", {
        // 112 s plus the sim's settle tail leaves both sides of the 63 s cut open for at least a minute,
        // so act-rate has complete windows to judge instead of emitting an honest indeterminate for a too-short fixture.
        durationMs: 112_000,
        states: CALM(),
        drama: block(6, [["ana", "bia"], ["ana", "tomas"]], ["bia", "tomas"]),
        beats: script([
          { atMs: 20_000, kind: "act", actor: "ana", verb: "kill", with: "bia", skip: true },
          { atMs: 50_000, kind: "act", actor: "ana", verb: "kill", with: "tomas", skip: true },
          { atMs: 62_000, kind: "cut", reason: "next scene" },
          { atMs: 90_000, kind: "act", actor: "ana", verb: "kill", with: "tomas", skip: true },
        ]),
      }),
    check: (r) => {
      const deaths = of(r, "actor_death");
      const kills = started(r).filter((a) => a.verb === "kill");
      return [
        ok("the second kill in the scene is refused as budget (kill): by the director's gate, or by the beat player before it asks", vetoes(r, "budget", "kill").length + r.proposals.filter((p) => p.decision.startsWith("authored:") && ((p.reason === "budget" && p.detail === "kill") || p.reason === "kill_budget")).length > 0, JSON.stringify(r.proposals.filter((p) => p.decision.includes("authored")))),
        ok("two kills landed in all, one in each scene", kills.length === 2 && deaths.length === 2 && deaths[0]!.scene !== deaths[1]!.scene, `${kills.length} kills, ${deaths.map((d) => d.scene).join(", ")}`),
        ok("the scene cut revived the first victim", of(r, "actor_revive").some((v) => v.actor === "bia")),
        ok("the death probes are clean (scene-cut-revive, kill-victim-die-reaction)", r.probes.filter((p) => ["scene-cut-revive", "kill-victim-die-reaction", "ladder-compliance"].includes(p.probe)).every((p) => p.passed)),
      ];
    },
  },
  {
    id: "drama_reaction_obligations",
    name: "Reaction obligations: the target and every witness the hotel says owes one reacts inside its window",
    build: () =>
      base("reaction-obligations", {
        durationMs: 60_000,
        states: CALM(),
        actors: [{ ref: "ana", name: "Ana", tile: [4, 4] }, { ref: "bia", name: "Bia", tile: [5, 4] }, { ref: "tomas", name: "Tomas", tile: [4, 5] }, { ref: "duda", name: "Duda", tile: [6, 5] }],
        drama: block(4, [["ana", "bia"]]),
        beats: script([{ atMs: 15_000, kind: "act", actor: "ana", verb: "slap", with: "bia", skip: true }]),
      }),
    check: (r) => {
      const beat = of(r, "act_beat")[0];
      const target = r.probes.find((p) => p.probe === "reaction-latency-p90-target");
      const witness = r.probes.find((p) => p.probe === "reaction-latency-p90-witness");
      return [
        ok("the slap made contact with two witnesses owing a reaction and the target owing one", beat !== undefined && beat.owed.filter((o) => o.role === "witness").length >= 2 && beat.owed.some((o) => o.role === "target"), JSON.stringify(beat?.owed)),
        ok("the target reacted within 1500 ms of contact", (target?.measured ?? Infinity) <= 1500, String(target?.measured)),
        ok("the witnesses reacted within 3000 ms of contact", (witness?.measured ?? Infinity) <= 3000, String(witness?.measured)),
        ok("every owed witness reacted (witness-coverage 1) and nothing was left owed", r.probes.find((p) => p.probe === "witness-coverage")?.measured === 1 && r.probes.find((p) => p.probe === "owed-missed-empty")?.measured === 0),
      ];
    },
  },
  {
    id: "drama_dead_silent_until_revive",
    name: "A dead actor stays silent and still until the scene cut revives it, and speaks again after",
    build: () =>
      base("dead-silent", {
        durationMs: 110_000,
        states: states({ bia: { social: { contempt: 0.6, resentment: 0.5 }, relations: grievance("ana") } }),
        drama: block(6, [["ana", "bia"]], ["bia"]),
        beats: script([
          { atMs: 18_000, kind: "act", actor: "ana", verb: "kill", with: "bia", skip: true },
          { atMs: 60_000, kind: "cut", reason: "next scene" },
        ]),
      }),
    check: (r) => {
      const death = of(r, "actor_death").find((d) => d.actor === "bia");
      const revive = of(r, "actor_revive").find((v) => v.actor === "bia");
      const speech = r.events.filter((e) => e.kind === "speech" && e.actor === "bia");
      return [
        ok("bia died and was revived by the cut", death !== undefined && revive !== undefined && revive.atMs > death.atMs, `${death?.atMs} -> ${revive?.atMs}`),
        ok("bia said nothing between her death and her revive (dead-speech 0)", speech.every((s) => death === undefined || revive === undefined || s.atMs <= death.atMs || s.atMs >= revive.atMs) && r.probes.find((p) => p.probe === "dead-speech")?.measured === 0),
        ok("bia gave no body command while dead", !started(r).some((a) => a.actor === "bia" && death !== undefined && revive !== undefined && a.atMs > death.atMs && a.atMs < revive.atMs)),
        ok("bia is a speaker again after the revive", revive !== undefined && speech.some((s) => s.atMs > revive.atMs)),
      ];
    },
  },
  {
    id: "drama_consent_human_target",
    name: "Consent: a human who did not opt in is not struck; one who did answers a chip, and a dodge touches nobody",
    build: () =>
      base("consent-human", {
        durationMs: 110_000,
        states: CALM(["ana", "bia"]),
        actors: [{ ref: "ana", name: "Ana", tile: [4, 4] }, { ref: "bia", name: "Bia", tile: [2, 2] }],
        humans: [
          { id: 9, name: "Visitante", tile: [5, 4], optIn: true, answer: (q) => (q.verb === "slap" ? "take" : "dodge") },
          { id: 10, name: "Outro", tile: [4, 5], optIn: false },
        ],
        humansTargetable: true,
        drama: block(4, [["ana", "@human"]]),
        beats: script([
          { atMs: 10_000, kind: "act", actor: "ana", verb: "shove", with: "h:10", skip: true },
          { atMs: 30_000, kind: "act", actor: "ana", verb: "slap", with: "h:9", skip: true },
          { atMs: 70_000, kind: "act", actor: "ana", verb: "shove", with: "h:9", skip: true },
        ]),
      }),
    check: (r) => {
      const toOut = started(r).filter((a) => a.with === "h:10");
      const chips = of(r, "consent_chip");
      const done = (verb: string) => of(r, "act_done").find((d) => d.verb === verb && d.with === "h:9");
      return [
        ok("the shove at the human who did not opt in is vetoed (consent_off) and nothing started", vetoes(r, "consent_off").length + r.proposals.filter((p) => p.reason === "consent_off").length > 0 && toOut.length === 0),
        ok("the slap at the human who opted in waited for a chip and landed on a take", done("slap")?.outcome === "landed" && chips.some((c) => c.phase === "answered" && c.rawAnswer === "take")),
        ok("the shove the human dodged touched nobody", done("shove")?.outcome === "dodged" || r.proposals.some((p) => p.verb === "shove" && p.with === "h:9" && p.decision.includes("veto"))),
        ok("no violent act landed on a human without a take", ["consent-violation", "human-untouched-without-take", "chip-timeout-dodge"].every((n) => r.probes.find((p) => p.probe === n)?.passed === true)),
      ];
    },
  },
  {
    id: "drama_calm_room",
    name: "A calm room: contact verbs are refused while it is on, and the kill switch stops everything",
    build: () =>
      base("calm-room", {
        durationMs: 130_000,
        states: CALM(["ana", "bia"]),
        actors: [{ ref: "ana", name: "Ana", tile: [4, 4] }, { ref: "bia", name: "Bia", tile: [5, 4] }],
        drama: block(4, [["ana", "bia"]]),
        controls: [{ atMs: 30_000, calm: true }, { atMs: 60_000, calm: false }, { atMs: 95_000, enabled: false }],
        beats: script([
          { atMs: 10_000, kind: "act", actor: "ana", verb: "slap", with: "bia", skip: true },
          { atMs: 45_000, kind: "act", actor: "ana", verb: "shove", with: "bia", skip: true },
          { atMs: 80_000, kind: "act", actor: "ana", verb: "glare", with: "bia" },
          { atMs: 100_000, kind: "act", actor: "ana", verb: "glare", with: "bia" },
        ]),
      }),
    check: (r) => {
      const authored = (verb: string) => r.proposals.find((p) => p.decision.startsWith("authored:") && p.verb === verb && p.atMs > 40_000);
      return [
        ok("the slap before calm landed", of(r, "act_done").some((d) => d.verb === "slap" && d.outcome === "landed")),
        ok("the shove while calm was on is refused (calm_room) and never started", r.proposals.some((p) => p.verb === "shove" && p.reason === "calm_room") && !started(r).some((a) => a.verb === "shove")),
        ok("a glare, which calm does not block, goes through once calm is off", started(r).some((a) => a.verb === "glare" && a.atMs > 60_000 && a.atMs < 95_000)),
        ok("with the kill switch off even a glare is refused (kill_switch)", authored("glare")?.atMs !== undefined && r.proposals.some((p) => p.verb === "glare" && p.reason === "kill_switch")),
      ];
    },
  },
  {
    id: "drama_pressure_floor_climax",
    name: "A climax deadline: a cold cast that is only heard heating up (a model that only talks) climbs glare, insult, shove, slap by the deadline, one rung at a time",
    build: () =>
      base("pressure-floor", {
        durationMs: 270_000,
        consultMs: 12_000,
        // Tomas is the witness the slap needs (LAD-11): nobody talks to him, nobody holds anything against him.
        actors: [{ ref: "ana", name: "Ana" }, { ref: "bia", name: "Bia" }, { ref: "tomas", name: "Tomas" }],
        states: new Map(["ana", "bia", "tomas"].map((r) => [r, seedState(r, { others: ["ana", "bia", "tomas"], ...(r === "tomas" ? {} : { relations: { [r === "ana" ? "bia" : "ana"]: { resentment: 0.16 } } }) })])),
        drama: block(4, [["ana", "bia"], ["bia", "ana"]]),
        pressure: { climax_at_ms: 240_000 },
        speechOnly: true,
        dialogue: [
          { atMs: 5000, actor: "bia", to: "ana", text: "Ana, essa assinatura aí não é do Henrique." },
          { atMs: 45_000, actor: "ana", to: "bia", text: "Bia, meu bem, o café esfria." },
          { atMs: 70_000, actor: "bia", to: "ana", text: "Ana, me dá um envelope e eu esqueço o que vi." },
          { atMs: 120_000, actor: "bia", to: "ana", text: "Ana, eu vi você guardar a caneta." },
          { atMs: 170_000, actor: "bia", to: "ana", text: "Ana, ou você paga ou eu abro a boca." },
        ],
      }),
    check: (r) => {
      const verbs = pairVerbs(r, "ana", "bia");
      const at = (verb: string): number | undefined => started(r).find((a) => a.verb === verb && a.actor === "ana")?.atMs;
      const physical = started(r).filter((a) => ["shove", "slap", "punch", "kill"].includes(a.verb)).map((a) => a.atMs);
      return [
        ok("the director answers the opening charge on its own, inside 30 s", started(r).some((a) => a.origin === "director" && a.atMs <= 30_000), String(started(r)[0]?.atMs)),
        ok("ana climbs the ladder toward bia in order, glare, insult, shove, slap", isSubsequence(["glare", "insult", "shove", "slap"], verbs), verbs.join(" ")),
        ok("the shove is in by 205 s and the slap by 250 s (the deadline is 240 s)", (at("shove") ?? Infinity) <= 205_000 && (at("slap") ?? Infinity) <= 250_000, `shove ${at("shove")}, slap ${at("slap")}`),
        ok("the ladder stops at the slap: the director's pressure never throws a punch or a kill", !started(r).some((a) => a.verb === "punch" || a.verb === "kill")),
        ok("physical beats are at least 20 s apart", physical.every((t, i) => i === 0 || t - physical[i - 1]! >= 20_000), physical.join(", ")),
        ok("the model proposed nothing: every act is the director's", started(r).every((a) => a.origin === "director")),
      ];
    },
  },
  {
    id: "drama_humans_no_chip",
    name: "Humans without the chip: scene permission never waives opt-in, the player's Block still holds, and no non-consented contact starts",
    build: () =>
      base("humans-no-chip", {
        durationMs: 120_000,
        states: CALM(["ana", "bia"]),
        actors: [{ ref: "ana", name: "Ana", tile: [4, 4] }, { ref: "bia", name: "Bia", tile: [2, 2] }],
        humans: [
          { id: 9, name: "Visitante", tile: [5, 4], optIn: false },
          { id: 10, name: "Bloqueou", tile: [4, 5], optIn: false },
        ],
        humansTargetable: true,
        // Human 10 blocked Ana: she never targets them. Human 9 did not.
        blocks: (human, actor) => human === 10 && actor === -(7 * 100 + 1),
        drama: block(4, [["ana", "@human"]]),
        beats: script([
          { atMs: 10_000, kind: "act", actor: "ana", verb: "shove", with: "h:10", skip: true },
          { atMs: 30_000, kind: "act", actor: "ana", verb: "shove", with: "h:9", skip: true },
          { atMs: 60_000, kind: "act", actor: "ana", verb: "slap", with: "h:9", skip: true },
        ]),
      }),
    check: (r) => {
      const toBlocker = started(r).filter((a) => a.with === "h:10");
      const toVisitor = started(r).filter((a) => a.with === "h:9");
      const chips = of(r, "consent_chip");
      return [
        ok("the player's Block holds: nothing started at the human who blocked ana, and the refusal says consent_off", toBlocker.length === 0 && r.proposals.some((p) => p.with === "h:10" && p.reason === "consent_off"), JSON.stringify(r.proposals.filter((p) => p.with === "h:10"))),
        ok("the shove and the slap at the human who did not opt in are vetoed and never start", toVisitor.length === 0 && r.proposals.filter((p) => p.with === "h:9" && p.reason === "consent_off").length >= 2 && chips.length === 0, JSON.stringify(r.proposals.filter((p) => p.with === "h:9"))),
        ok("nothing landed on the non-opted-in human", of(r, "act_done").filter((d) => d.with === "h:9").length === 0),
        ok("no probe reads a consent violation because nothing touched the human", ["consent-violation", "human-untouched-without-take"].every((n) => r.probes.find((p) => p.probe === n)?.passed === true)),
      ];
    },
  },
  {
    id: "drama_off_unchanged",
    name: "Drama off: the same scene starts no act, sends no act command, and the planner plans what it always planned",
    build: () => presetSimConfig("tapa-na-cara", { dramaOn: false, durationMs: 120_000 }),
    check: (r) => {
      const actCmds = r.lines.filter((l) => l.dir === "in" && (l.frame["cmd"] as { k?: string } | undefined)?.k === "act");
      const dramaFrames = r.lines.filter((l) => l.dir === "out" && ["act_started", "act_beat", "act_reaction", "act_done", "drama_consent", "actor_death", "actor_revive", "human_down", "human_up", "scene_cut", "drama_state"].includes(String(l.frame["t"])));
      return [
        ok("no act command was sent", actCmds.length === 0, String(actCmds.length)),
        ok("the hotel sent no drama frame", dramaFrames.length === 0, String(dramaFrames.length)),
        ok("the planner's commands equal the plain planner's on every consult (offDeviations 0)", r.offDeviations === 0, String(r.offDeviations)),
        ok("nothing was proposed to a director (there is none)", r.proposals.every((p) => p.decision === "proposed")),
      ];
    },
  },
];


// ---- the beat sheet (Contract A): a scene played from its sheet reaches a physical climax by 4:00 through every gate -----------------------------------

const CAST4 = REFS.map((ref) => ({ id: ref, name: NAMES[ref]! }));
/** The deterministic sheet of the bench cast, with the block that covers it (what a compile widens the default block to). */
function sheetScene(title: string, o: { climax?: ActVerb; climaxAtMs?: number; edit?: (b: BeatSheet["beats"]) => BeatSheet["beats"]; block?: ReturnType<typeof block>; durationMs?: number } = {}): SimConfig {
  const made = mockBeatSheet({ cast: CAST4, language: "pt-BR", ...(o.climax ? { climax: o.climax } : {}), ...(o.climaxAtMs ? { climaxAtMs: o.climaxAtMs } : {}) });
  const sheet: BeatSheet = o.edit ? { ...made, beats: o.edit(made.beats) } : made;
  const covering = deriveSheetDrama(sheet, { max_rung: 4, may_target: REFS.flatMap((a) => REFS.filter((b) => b !== a).map((b): [string, string] => [a, b])), may_die: [], permadeath: false });
  return base(title, { durationMs: o.durationMs ?? 270_000, states: CALM(), sheet, drama: o.block ?? covering });
}
const sheetOf = (r: SimResult): BeatSheet => {
  if (!r.sheet) throw new Error("no sheet for this result");
  return r.sheet.sheet;
};
const probeOk = (r: SimResult, name: string): DramaCheck => {
  const p = sheetProbes(r, sheetOf(r)).find((x) => x.probe === name)!;
  return ok(`${name}: ${p.label}`, p.passed, `${p.measured} (band ${p.bound.join("..")})`);
};

const SHEET_SCENARIOS: readonly DramaScenario[] = [
  {
    id: "sheet_climax_by_240",
    name: "A beat sheet: the physical climax is started by 4:00, once, through the ladder, the spacing and the director's gates, and the quiet beats play",
    build: () => sheetScene("sheet-climax"),
    check: (r) => {
      const sheet = sheetOf(r);
      const verbs = pairVerbs(r, "ana", "bia");
      const physical = started(r).filter((a) => ["shove", "slap", "punch", "kill"].includes(a.verb)).map((a) => a.atMs);
      const climax = started(r).find((a) => a.verb === "slap" && a.origin === "scenario");
      return [
        ok("the slap, the sheet's climax, started as a scenario act by 240 s", climax !== undefined && climax.atMs <= 240_000, String(climax?.atMs)),
        ok("it came at the second the sheet says (within 2 s)", climax !== undefined && Math.abs(climax.atMs - sheet.arc.climax_at_ms) <= 2_000, `${climax?.atMs} vs ${sheet.arc.climax_at_ms}`),
        ok("the ladder was climbed one rung at a time to it: glare, insult, shove, slap", isSubsequence(["glare", "insult", "shove", "slap"], verbs), verbs.join(" ")),
        ok("physical beats are 20 s apart", physical.every((t, i) => i === 0 || t - physical[i - 1]! >= 20_000), physical.join(", ")),
        ok("the sheet's player says the climax played", r.sheet?.summary.climax.outcome === "played" && (r.sheet.summary.climax.at_ms ?? Infinity) <= 240_000, JSON.stringify(r.sheet?.summary.climax)),
        ok("nothing was released late (no beat was missed)", (r.sheet?.summary.late ?? 1) === 0, JSON.stringify(r.sheet?.summary.dropped)),
        ...sheetProbes(r, sheet).map((p) => ok(`${p.probe}: ${p.label}`, p.passed, `${p.measured}`)),
        ok("the ladder, budget and death probes are clean", r.probes.filter((p) => ["ladder-compliance", "dead-speech", "single-act-done", "owed-missed-empty"].includes(p.probe)).every((p) => p.passed)),
      ];
    },
  },
  {
    id: "sheet_climax_forced_over_skipped_ladder",
    name: "A forced climax: the improvised arc never climbed, and the slap still comes by 4:00 with the authored skip the gates allow",
    build: () => sheetScene("sheet-forced", { edit: (beats) => beats.filter((b) => !(b.kind === "act" && ["glare", "insult", "shove"].includes(b.verb))), climaxAtMs: 200_000 }),
    check: (r) => {
      const slap = started(r).find((a) => a.verb === "slap" && a.origin === "scenario");
      return [
        ok("the slap started by 240 s as a scenario act", slap !== undefined && slap.atMs <= 240_000, String(slap?.atMs)),
        ok("it carried the authored skip (the rungs below it were never climbed)", slap?.authoredSkip === true && (slap.skippedRungs?.length ?? 0) > 0, JSON.stringify(slap?.skippedRungs)),
        ok("no other act skipped the ladder", started(r).filter((a) => a.authoredSkip === true).length === 1),
        probeOk(r, "sheet-climax-by-240s"),
        probeOk(r, "sheet-skip-only-peak"),
        ok("the ladder probe lets the one authored skip through", r.probes.find((p) => p.probe === "ladder-compliance")?.passed === true),
      ];
    },
  },
  {
    id: "sheet_climax_waits_for_spacing",
    name: "A forced climax waits out the 20 s between physical beats (GATE-9) and still comes by 4:00",
    build: () => sheetScene("sheet-spacing", { climaxAtMs: 215_000, edit: (beats) => beats.map((b) => (b.kind === "act" && b.verb === "shove" ? { ...b, at_ms: 211_000, phase: "reversal" as const } : b)) }),
    check: (r) => {
      const shove = started(r).find((a) => a.verb === "shove");
      const slap = started(r).find((a) => a.verb === "slap" && a.origin === "scenario");
      return [
        ok("the slap did not come at its own second (215 s): the spacing held it back, and the player asked again each second", slap !== undefined && slap.atMs - 215_000 >= 5_000, `${slap?.atMs}`),
        ok("then it started, at least 20 s after the shove, and by 4:00", shove !== undefined && slap !== undefined && slap.atMs - shove.atMs >= 20_000 && slap.atMs <= 240_000, `${shove?.atMs} -> ${slap?.atMs}`),
        probeOk(r, "sheet-climax-by-240s"),
        probeOk(r, "sheet-one-climax"),
      ];
    },
  },
  {
    id: "sheet_kill_climax_then_cut",
    name: "A kill climax: one kill, the scene is cut after it, the dead stay silent and the next scene revives them",
    build: () => sheetScene("sheet-kill", { climax: "kill", climaxAtMs: 150_000 }),
    check: (r) => {
      const kill = started(r).find((a) => a.verb === "kill");
      const deaths = of(r, "actor_death");
      return [
        ok("the kill started as a scenario act by 240 s", kill !== undefined && kill.origin === "scenario" && kill.atMs <= 240_000, String(kill?.atMs)),
        ok("exactly one kill and one death in the scene", started(r).filter((a) => a.verb === "kill").length === 1 && deaths.length === 1),
        ok("the sheet's cut came after it and the scene changed", r.cuts.some((c) => c.outcome === "played") && of(r, "scene_cut").length >= 1, JSON.stringify(r.cuts)),
        probeOk(r, "sheet-climax-by-240s"),
        ok("the death probes are clean (scene-cut-revive, kill-victim-die-reaction, dead-speech)", r.probes.filter((p) => ["scene-cut-revive", "kill-victim-die-reaction", "dead-speech", "ladder-compliance"].includes(p.probe)).every((p) => p.passed)),
      ];
    },
  },
  {
    id: "sheet_gates_hold",
    name: "The gates are not the sheet's to open: a kill climax in a scene where nobody may die is refused, and nothing dies",
    build: () => sheetScene("sheet-gate", { climax: "kill", climaxAtMs: 150_000, block: block(6, REFS.flatMap((a) => REFS.filter((b) => b !== a).map((b): [string, string] => [a, b])), []) }),
    check: (r) => [
      ok("the kill was refused before it started (may_die)", r.proposals.some((p) => p.verb === "kill" && p.reason === "may_die") && !started(r).some((a) => a.verb === "kill")),
      ok("nobody died", of(r, "actor_death").length === 0),
      ok("the climax probe sees no climax (the bench's own tripwire)", sheetProbes(r, sheetOf(r)).find((p) => p.probe === "sheet-climax-by-240s")?.passed === false),
    ],
  },
  {
    id: "sheet_owns_high_rungs",
    name: "LAD-11: under a sheet the improvised arc throws no shove, slap or punch before the climax window (20 s before the climax), and the sheet's climax still comes",
    build: () => sheetScene("sheet-owns-rungs"),
    check: (r) => {
      const sheet = sheetOf(r);
      const windowAt = sheet.arc.climax_at_ms - 20_000;
      const early = started(r).filter((a) => ["shove", "slap", "punch", "kill"].includes(a.verb) && a.origin !== "scenario" && a.atMs < windowAt);
      const climax = started(r).find((a) => a.verb === "slap" && a.atMs >= windowAt);
      return [
        ok("no improvised blow before the window opens", early.length === 0, early.map((a) => `${a.actor} ${a.verb} @${a.atMs}`).join(", ")),
        probeOk(r, "sheet-improv-held"),
        ok("the climax slap started inside the window and by 240 s (the sheet's own, or the arc's just ahead of it)", climax !== undefined && climax.atMs <= 240_000, String(climax?.atMs)),
        ok("the sheet's player says the climax played or was thrown organically", ["played", "organic"].includes(r.sheet?.summary.climax.outcome ?? ""), JSON.stringify(r.sheet?.summary.climax)),
        probeOk(r, "sheet-climax-by-240s"),
        ok("the ladder, budget and death probes are clean", r.probes.filter((p) => ["ladder-compliance", "dead-speech", "single-act-done", "owed-missed-empty"].includes(p.probe)).every((p) => p.passed)),
      ];
    },
  },
  {
    id: "sheet_hold_follows_the_climax",
    name: "LAD-11: the hold ends 20 s before the sheet's own climax, whenever that is: a sheet that climaxes at 1:30 leaves the improvised arc free from 1:10",
    build: () => sheetScene("sheet-early-window", { climaxAtMs: 90_000, durationMs: 200_000 }),
    check: (r) => {
      const sheet = sheetOf(r);
      const windowAt = sheet.arc.climax_at_ms - 20_000;
      return [
        probeOk(r, "sheet-improv-held"),
        ok("no improvised blow before 1:10", started(r).filter((a) => ["shove", "slap", "punch", "kill"].includes(a.verb) && a.origin !== "scenario" && a.atMs < windowAt).length === 0),
        ok("the climax slap started by 240 s", started(r).some((a) => a.verb === "slap" && a.atMs <= 240_000), String(started(r).find((a) => a.verb === "slap")?.atMs)),
        probeOk(r, "sheet-climax-by-240s"),
      ];
    },
  },
];

/** The act contract's nine scenarios, the cinematic revamp's two, then the beat sheet's seven (Contract A and LAD-11). */
export const DRAMA_SCENARIOS: readonly DramaScenario[] = [...CORE_SCENARIOS, ...SHEET_SCENARIOS];

// ---- running them ------------------------------------------------------------------------------------------

/** Every probe passes except the ones a scenario is built to trip. The scenarios here trip none. */
export async function runDramaScenario(s: DramaScenario): Promise<DramaBenchEntry> {
  try {
    const result = runDramaSim(await s.build());
    const checks = s.check(result);
    const probeRows = s.id === "drama_off_unchanged" ? [] : result.probes;
    const probesFailed = probeRows.filter((p) => verdictOf(p) === "fail").map((p) => `${p.probe}=${p.measured}`);
    const probesIndeterminate = probeRows.filter((p) => verdictOf(p) === "indeterminate").map((p) => `${p.probe} (${p.note ?? "no verdict"})`);
    return { id: s.id, name: s.name, passed: checks.every((c) => c.ok) && probesFailed.length === 0 && probesIndeterminate.length === 0, checks, probesFailed, probesIndeterminate, acts: result.stats.started };
  } catch (err) {
    return { id: s.id, name: s.name, passed: false, checks: [], probesFailed: [], probesIndeterminate: [], acts: 0, failed: err instanceof Error ? err.message : String(err) };
  }
}

export async function runDramaBench(only?: readonly string[]): Promise<DramaBenchReport> {
  const chosen = DRAMA_SCENARIOS.filter((s) => only === undefined || only.includes(s.id));
  const perScenario: DramaBenchEntry[] = [];
  for (const s of chosen) perScenario.push(await runDramaScenario(s));
  const checks = perScenario.flatMap((e) => e.checks);
  const failed = perScenario.filter((e) => !e.passed).length;
  return {
    scenariosRun: perScenario.length,
    scenariosFailed: failed,
    passRate: perScenario.length === 0 ? 0 : (perScenario.length - failed) / perScenario.length,
    checksRun: checks.length,
    checksFailed: checks.filter((c) => !c.ok).length,
    perScenario,
  };
}
