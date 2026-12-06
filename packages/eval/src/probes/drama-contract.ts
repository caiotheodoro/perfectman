/**
 * The drama probes the act contract (docs/drama/act-contract.md revision 2) makes checkable, one per rule the
 * hotel promises and a sidecar can verify from the frames alone:
 *
 *  - `owed-missed-empty`           REA-10   every `act_done.owed_missed` is empty
 *  - `blocked-reason-audit`        FRM-2    every blocked or aborted act names a reason from the contract's enums
 *  - `chip-timeout-dodge`          CHIP-3   a chip that timed out ended `dodged` (`timeout` for a hug)
 *  - `human-untouched-without-take` HUM-1, CHIP-6   no physical act touched a human who did not `take`
 *  - `scene-cut-revive`            DEATH-7  a scene cut revives the dead it says it revives, in order
 *  - `down-window-exact`           DOWN-3   a `human_up` follows its `human_down` by `ms`
 *  - `single-act-done`             FRM-1    exactly one `act_done` per act
 *  - `kill-victim-die-reaction`    DEATH-1  the victim of a landed kill on an actor is shown dying: its `die` reaction, after contact
 *
 * Same shape as the probes in `drama.ts`: a pure reading each, then `runContractProbes` banding them.
 */
import {
  ABORT_REASONS,
  BLOCKED_REASONS,
  rungIndex,
  type DramaEvent,
  type DramaFailureId,
  type HumanDownEvent,
  type HumanUpEvent,
  type OwedDebt,
  type SceneCutEvent,
} from "../drama/index.js";
import { actsOf, clockOf, gapMs, humansOf, ledgerOf, lifelinesOf, type Clock, type DramaProbeInput, type DramaProbeResult, type ResultFn } from "./drama-reads.js";

const SHOVE_RUNG = rungIndex("shove");
const KILL_RUNG = rungIndex("kill");
/** `chip_windup_ms` (section 0.3): contact comes this long after a `take`. */
const CHIP_WINDUP_MS = 150;
/** SAFE-4 defaults of `PERFECTMAN_DRAMA_HARM_MAX` and `PERFECTMAN_DRAMA_HARM_WINDOW_SECS`. */
export const HARM_MAX_DEFAULT = 3;
export const HARM_WINDOW_MS_DEFAULT = 300_000;
const VIOLENT_ON_HUMAN = new Set(["insult", "shove", "slap", "punch", "kill", "grab", "push_away", "restrain"]);
/** DEATH-1: a `dying` actor is a `body` this long after `actor_death`; DEATH-7 revives bodies. */
const BODY_AFTER_MS = 2000;
/** TBL-9: the act scheduler runs a step at most 100 ms after its due instant, and the down timer is one of its entries. */
export const DOWN_TOLERANCE_MS = 100;

const noCodes = (): DramaFailureId[] => [];

// ── owed-missed-empty ────────────────────────────────────────────────────────

export type OwedMissedReading = {
  /** Reactions still owed when a window closed, over every `act_done`; the contract says 0 for a table-driven act. */
  measured: number;
  /** Acts that ended (blocked ones included). */
  judged: number;
  offenders: Array<{ actId: string; owedMissed: OwedDebt[] }>;
};

export function owedMissedEmpty(input: DramaProbeInput): OwedMissedReading {
  const offenders: OwedMissedReading["offenders"] = [];
  let judged = 0;
  let measured = 0;
  for (const ledger of ledgerOf(input.events).values()) {
    if (ledger.done === undefined) continue;
    judged += 1;
    const missed = ledger.done.owedMissed ?? [];
    if (missed.length === 0) continue;
    measured += missed.length;
    offenders.push({ actId: ledger.actId, owedMissed: missed });
  }
  return { measured, judged, offenders };
}

// ── blocked-reason-audit ─────────────────────────────────────────────────────

export type BlockedAuditReading = {
  /** Blocked or aborted acts whose reason is missing or not in the contract's enum for that outcome. */
  measured: number;
  blocked: number;
  aborted: number;
  blockedByReason: Record<string, number>;
  abortedByReason: Record<string, number>;
  invalid: Array<{ actId: string; outcome: "blocked" | "aborted"; reason: string | undefined }>;
  /** Blocked acts that nevertheless have an `act_started` (FRM-2 says they have none). Informational. */
  blockedWithStart: string[];
};

export function blockedReasonAudit(input: DramaProbeInput): BlockedAuditReading {
  const blockedByReason: Record<string, number> = {};
  const abortedByReason: Record<string, number> = {};
  const invalid: BlockedAuditReading["invalid"] = [];
  const blockedWithStart: string[] = [];
  let blocked = 0;
  let aborted = 0;
  for (const ledger of ledgerOf(input.events).values()) {
    const done = ledger.done;
    if (done === undefined || (done.outcome !== "blocked" && done.outcome !== "aborted")) continue;
    const known: readonly string[] = done.outcome === "blocked" ? BLOCKED_REASONS : ABORT_REASONS;
    const tally = done.outcome === "blocked" ? blockedByReason : abortedByReason;
    if (done.outcome === "blocked") {
      blocked += 1;
      if (ledger.started !== undefined) blockedWithStart.push(ledger.actId);
    } else aborted += 1;
    const reason = done.reason;
    tally[reason ?? "(none)"] = (tally[reason ?? "(none)"] ?? 0) + 1;
    if (reason === undefined || !known.includes(reason)) invalid.push({ actId: ledger.actId, outcome: done.outcome, reason });
  }
  return { measured: invalid.length, blocked, aborted, blockedByReason, abortedByReason, invalid, blockedWithStart };
}

// ── chip-timeout-dodge ───────────────────────────────────────────────────────

/** CHIP-3 and CHIP-5: what an unanswered chip ends as, by verb. Nothing else has a chip. */
const OUTCOME_AFTER_TIMEOUT: Readonly<Record<string, "dodged" | "timeout">> = {
  shove: "dodged",
  slap: "dodged",
  punch: "dodged",
  kill: "dodged",
  insult: "dodged",
  kiss: "dodged",
  hug: "timeout",
};

export type ChipTimeoutReading = {
  /** Timed-out chips that ended as the contract says, over timed-out chips that ended; 1 when none did. */
  measured: number;
  judged: number;
  compliant: number;
  offenders: Array<{ actId: string; verb: string; expected: "dodged" | "timeout"; outcome: string }>;
  /** Timed-out chips whose act has no `act_done`, or ended `aborted`: nothing to compare. */
  unresolvedActIds: string[];
};

/** The 4000 ms are not checked here: the contract gives the instant (`shown + 4000`) but no tolerance for it. */
export function chipTimeoutDodge(input: DramaProbeInput): ChipTimeoutReading {
  const timedOut = new Set<string>();
  for (const e of input.events) {
    if (e.kind === "consent_chip" && e.phase === "answered" && e.rawAnswer === "timeout" && e.actId !== undefined) timedOut.add(e.actId);
  }
  const ledgers = ledgerOf(input.events);
  for (const ledger of ledgers.values()) if (ledger.done?.answer === "timeout") timedOut.add(ledger.actId);
  const shownVerb = new Map<string, string>();
  for (const e of input.events) if (e.kind === "consent_chip" && e.phase === "shown" && e.actId !== undefined) shownVerb.set(e.actId, e.pairKind);
  const offenders: ChipTimeoutReading["offenders"] = [];
  const unresolvedActIds: string[] = [];
  let judged = 0;
  for (const actId of timedOut) {
    const ledger = ledgers.get(actId);
    const verb = ledger?.started?.verb ?? ledger?.done?.verb ?? shownVerb.get(actId);
    const expected = verb === undefined ? undefined : OUTCOME_AFTER_TIMEOUT[verb];
    if (verb === undefined || expected === undefined) continue;
    const done = ledger?.done;
    if (done === undefined || done.outcome === "aborted") {
      unresolvedActIds.push(actId);
      continue;
    }
    judged += 1;
    if (done.outcome !== expected) offenders.push({ actId, verb, expected, outcome: done.outcome });
  }
  const compliant = judged - offenders.length;
  return { measured: judged === 0 ? 1 : compliant / judged, judged, compliant, offenders, unresolvedActIds };
}

// ── human-untouched-without-take ─────────────────────────────────────────────

export type Touch = "landed" | "contact" | "down";
export type UntouchedReading = {
  /** Physical or intimate contact acts (shove and above, grab/push_away/restrain, hug/kiss/tend_fallen) that touched a human who had not answered `take` for that act. */
  measured: number;
  /** Physical acts aimed at a human. */
  judged: number;
  offenders: Array<{ actId: string; verb: string; human: string; touched: Touch[] }>;
};

/**
 * A human is touched by a physical act only after they `take` it. Touched means the act `landed`, reached its
 * `act_beat` (contact), or put the human `down`. The `take` must be a `drama_consent` for that act_id answered
 * no later than the first of those. Unlike `consent-violation` this does not look at an `insult` (nobody is moved by
 * it), and it catches contact that did not end `landed`.
 */
export function humanUntouchedWithoutTake(input: DramaProbeInput): UntouchedReading {
  const isHuman = humansOf(input);
  const ledgers = ledgerOf(input.events);
  const takes = new Map<string, Array<{ atMs: number; hotelAt?: number }>>();
  const downs = new Map<string, HumanDownEvent>();
  for (const e of input.events) {
    if (e.kind === "consent_chip" && e.phase === "answered" && e.rawAnswer === "take" && e.actId !== undefined) takes.set(e.actId, [...(takes.get(e.actId) ?? []), e]);
    else if (e.kind === "human_down" && e.actId !== undefined && !downs.has(e.actId)) downs.set(e.actId, e);
  }
  const offenders: UntouchedReading["offenders"] = [];
  let judged = 0;
  const contactOrIntimate = new Set(["grab", "push_away", "restrain", "hug", "kiss", "tend_fallen"]);
  for (const act of actsOf(input.events)) {
    const human = act.with;
    const physicalOrIntimate = rungIndex(act.verb) >= SHOVE_RUNG || contactOrIntimate.has(act.verb);
    if (!physicalOrIntimate || human === undefined || !isHuman(human)) continue;
    // Scene-level human targetability only permits the consent question; it never
    // waives session opt-in or the per-act take.
    judged += 1;
    const ledger = ledgers.get(act.actId);
    const touched: Touch[] = [];
    if (ledger?.beat !== undefined) touched.push("contact");
    if (downs.has(act.actId)) touched.push("down");
    if (ledger?.done?.outcome === "landed") touched.push("landed");
    if (touched.length === 0) continue;
    const touchAt = ledger?.beat ?? downs.get(act.actId) ?? ledger?.done;
    const taken = touchAt !== undefined && (takes.get(act.actId) ?? []).some((take) => gapMs(take, touchAt).ms >= 0);
    if (!taken) offenders.push({ actId: act.actId, verb: act.verb, human, touched });
  }
  return { measured: offenders.length, judged, offenders };
}

// ── scene-cut-revive ─────────────────────────────────────────────────────────

export type SceneCutIssue = "revive_missing" | "revive_without_cut" | "revive_of_living" | "body_left_standing";
export type SceneCutReviveReading = {
  /** Contract breaches around scene cuts. */
  measured: number;
  cuts: number;
  revives: number;
  offenders: Array<{ issue: SceneCutIssue; actor: string; scene?: string }>;
};

/**
 * DEATH-7. At a `scene_cut` every actor that was a body (dead for 2 s) is revived (`actor_revive`, after the cut,
 * naming the new scene) or removed (permadeath: listed in `removed`); a revive without its cut, or for an actor that
 * was not dead, is a breach too. Speech after a revive is `dead-speech`'s to leave alone, not this probe's.
 */
export function sceneCutRevive(input: DramaProbeInput): SceneCutReviveReading {
  const lives = lifelinesOf(input.events, humansOf(input));
  const cuts: Array<{ cut: SceneCutEvent; index: number }> = [];
  const revives: Array<{ actor: string; scene?: string; atMs: number; index: number }> = [];
  input.events.forEach((e, index) => {
    if (e.kind === "scene_cut") cuts.push({ cut: e, index });
    else if (e.kind === "actor_revive") revives.push({ actor: e.actor, atMs: e.atMs, index, ...(e.scene !== undefined ? { scene: e.scene } : {}) });
  });
  const offenders: SceneCutReviveReading["offenders"] = [];
  for (const { cut, index } of cuts) {
    const gone = new Set([...cut.revived, ...cut.removed]);
    for (const actor of cut.revived) {
      const came = revives.some((r) => r.actor === actor && r.index > index && (r.scene === undefined || r.scene === cut.scene));
      if (!came) offenders.push({ issue: "revive_missing", actor, scene: cut.scene });
    }
    for (const [actor, spans] of lives.spans) {
      const body = spans.some((s) => s.from < cut.atMs && cut.atMs - s.from >= BODY_AFTER_MS && s.to >= cut.atMs);
      if (body && !gone.has(actor)) offenders.push({ issue: "body_left_standing", actor, scene: cut.scene });
    }
  }
  for (const r of revives) {
    const cut = cuts.find(({ cut: c, index }) => index < r.index && c.revived.includes(r.actor) && (r.scene === undefined || r.scene === c.scene));
    if (cut === undefined) offenders.push({ issue: "revive_without_cut", actor: r.actor, ...(r.scene !== undefined ? { scene: r.scene } : {}) });
    else if (!(lives.spans.get(r.actor) ?? []).some((s) => s.to === r.atMs)) offenders.push({ issue: "revive_of_living", actor: r.actor, scene: cut.cut.scene });
  }
  return { measured: offenders.length, cuts: cuts.length, revives: revives.length, offenders };
}

// ── down-window-exact ────────────────────────────────────────────────────────

export type DownWindowIssue = "off_window" | "never_up";
export type DownWindowReading = {
  /** Down windows that did not end when the contract says: late or early by more than the tolerance, or never. */
  measured: number;
  windows: number;
  /** Windows still open when the run ended, inside their `ms`: not judged. */
  openWindows: number;
  toleranceMs: number;
  /** The largest |actual - ms| over windows that ended by timer, in ms; 0 when none did. */
  worstDeviationMs: number;
  clock: Clock | "mixed" | "none";
  offenders: Array<{ human: string; actId?: string; ms: number; actualMs?: number; issue: DownWindowIssue }>;
};

/**
 * DOWN-3: a killed human stands up exactly `ms` after `human_down`, on a timer that nothing cancels. A `human_up`
 * with reason `timer` must come within `DOWN_TOLERANCE_MS` of that; `left` and `closed` end it early and are fine
 * any time up to `ms`. A window that was never closed, though the run lasted past it, is a human left lying.
 */
export function downWindowExact(input: DramaProbeInput): DownWindowReading {
  const runEnd = input.durationMs !== undefined ? input.durationMs : Math.max(0, ...input.events.map((e) => e.atMs));
  const ups: Array<{ up: HumanUpEvent; index: number }> = [];
  const downs: Array<{ down: HumanDownEvent; index: number }> = [];
  input.events.forEach((e: DramaEvent, index) => {
    if (e.kind === "human_up") ups.push({ up: e, index });
    else if (e.kind === "human_down") downs.push({ down: e, index });
  });
  const used = new Set<number>();
  const offenders: DownWindowReading["offenders"] = [];
  const clocks: Clock[] = [];
  let worst = 0;
  let open = 0;
  for (const { down, index } of downs) {
    const match = ups.find((u) => !used.has(u.index) && u.index > index && u.up.human === down.human && (u.up.actId === undefined || down.actId === undefined || u.up.actId === down.actId));
    const base = { human: down.human, ...(down.actId !== undefined ? { actId: down.actId } : {}), ms: down.ms };
    if (match === undefined) {
      if (runEnd - down.atMs > down.ms + DOWN_TOLERANCE_MS) offenders.push({ ...base, issue: "never_up" });
      else open += 1;
      continue;
    }
    used.add(match.index);
    const gap = gapMs(down, match.up);
    clocks.push(gap.clock);
    if (match.up.reason === "left" || match.up.reason === "closed") {
      if (gap.ms < 0 || gap.ms > down.ms + DOWN_TOLERANCE_MS) offenders.push({ ...base, actualMs: gap.ms, issue: "off_window" });
      continue;
    }
    const deviation = Math.abs(gap.ms - down.ms);
    worst = Math.max(worst, deviation);
    if (deviation > DOWN_TOLERANCE_MS) offenders.push({ ...base, actualMs: gap.ms, issue: "off_window" });
  }
  return { measured: offenders.length, windows: downs.length, openWindows: open, toleranceMs: DOWN_TOLERANCE_MS, worstDeviationMs: worst, clock: clockOf(clocks), offenders };
}

// ── single-act-done ──────────────────────────────────────────────────────────

export type SingleActDoneReading = {
  /** `act_done` frames beyond the first, over every act: the contract says each act ends exactly once (FRM-1). */
  measured: number;
  judged: number;
  offenders: Array<{ actId: string; count: number; outcomes: string[] }>;
};

/** FRM-1: `act_done` is the last frame of an act and there is exactly one. A repeat is a hotel that ended an act twice, or a log that replayed a frame. */
export function singleActDone(input: DramaProbeInput): SingleActDoneReading {
  const dones = new Map<string, string[]>();
  for (const e of input.events) if (e.kind === "act_done") dones.set(e.actId, [...(dones.get(e.actId) ?? []), e.outcome]);
  const offenders: SingleActDoneReading["offenders"] = [];
  let measured = 0;
  for (const [actId, outcomes] of dones) {
    if (outcomes.length <= 1) continue;
    measured += outcomes.length - 1;
    offenders.push({ actId, count: outcomes.length, outcomes });
  }
  return { measured, judged: dones.size, offenders };
}

// ── kill-victim-die-reaction ─────────────────────────────────────────────────

export type KillVictimReading = {
  /** Landed kills on an actor whose victim was never shown dying after contact. */
  measured: number;
  judged: number;
  offenders: Array<{ actId: string; victim: string }>;
};

/**
 * DEATH-1 and REA-3: the victim of a kill is shown dying by the table's own `die` step (a label no planner command replaces),
 * after contact. The death frame alone is not that: it says the actor is dead, and `reaction-latency-p90-target` excuses a victim
 * its reaction because the act killed it, so without this a dropped `die` reaction would pass. A human victim is `down`,
 * not dying, and owes nothing; a kill that did not land, or never made contact, is not judged.
 */
export function killVictimDieReaction(input: DramaProbeInput): KillVictimReading {
  const isHuman = humansOf(input);
  const offenders: KillVictimReading["offenders"] = [];
  let judged = 0;
  for (const ledger of ledgerOf(input.events).values()) {
    const verb = ledger.started?.verb ?? ledger.done?.verb;
    const victim = ledger.started?.with ?? ledger.done?.with;
    if (verb === undefined || rungIndex(verb) !== KILL_RUNG || victim === undefined || isHuman(victim) || ledger.done?.outcome !== "landed" || ledger.beat === undefined) continue;
    judged += 1;
    const shown = ledger.reactions.some((r) => r.who === victim && r.reaction === "die" && gapMs(ledger.beat!, r).ms >= 0);
    if (!shown) offenders.push({ actId: ledger.actId, victim });
  }
  return { measured: offenders.length, judged, offenders };
}

// ── take-contact-windup ──────────────────────────────────────────────────────

export type WindupReading = {
  /** Takes whose contact did not come `chip_windup_ms` later. */
  measured: number;
  judged: number;
  offenders: Array<{ actId: string; gapMs: number }>;
  clock: Clock | "mixed" | "none";
};

/**
 * TBL-3: after a `take` the contact (`act_beat`) is `answer + 150 ms`. The hotel computes it, so on its own `at` it is
 * exact; on the frame log's stamps (no `at`) the log's own jitter is allowed, `DOWN_TOLERANCE_MS`. A take whose act
 * never reached contact (RSV-2 re-check aborted it) is not judged.
 */
export function takeContactWindup(input: DramaProbeInput): WindupReading {
  const ledgers = ledgerOf(input.events);
  const offenders: WindupReading["offenders"] = [];
  const clocks: Clock[] = [];
  let judged = 0;
  const seen = new Set<string>();
  for (const e of input.events) {
    if (e.kind !== "consent_chip" || e.phase !== "answered" || e.rawAnswer !== "take" || e.actId === undefined || seen.has(e.actId)) continue;
    seen.add(e.actId);
    const beat = ledgers.get(e.actId)?.beat;
    if (beat === undefined) continue;
    judged += 1;
    const gap = gapMs(e, beat);
    clocks.push(gap.clock);
    const tolerance = gap.clock === "hotel_at" ? 0 : DOWN_TOLERANCE_MS;
    if (Math.abs(gap.ms - CHIP_WINDUP_MS) > tolerance) offenders.push({ actId: e.actId, gapMs: gap.ms });
  }
  return { measured: offenders.length, judged, offenders, clock: clockOf(clocks) };
}

// ── harm-window ──────────────────────────────────────────────────────────────

export type HarmWindowReading = {
  /** Landed violent acts on humans that took a room past `harmMax` inside one window. */
  measured: number;
  harmMax: number;
  windowMs: number;
  offenders: Array<{ actId: string; room: string; inWindow: number }>;
};

/**
 * SAFE-4: per room, the acts with a violent verb (shove, slap, punch, kill, grab, push_away, restrain, or insult) and a human target that
 * landed in the last window are at most N (default 3 in 300 s). An act is counted at its contact (its `act_beat`, else
 * its `act_done`). A pause that ended (`drama_state` paused going false) empties the window, as the hotel's resume does.
 */
export function harmWindow(input: DramaProbeInput): HarmWindowReading {
  const harmMax = input.harmMax ?? HARM_MAX_DEFAULT;
  const windowMs = input.harmWindowMs ?? HARM_WINDOW_MS_DEFAULT;
  const isHuman = humansOf(input);
  const ledgers = ledgerOf(input.events);
  const landed = new Map<string, { atMs: number; room: string }>();
  for (const ledger of ledgers.values()) {
    const { started, done, beat } = ledger;
    const verb = started?.verb ?? done?.verb;
    const target = started?.with ?? done?.with;
    if (done?.outcome !== "landed" || verb === undefined || !VIOLENT_ON_HUMAN.has(verb) || target === undefined || !isHuman(target)) continue;
    landed.set(ledger.actId, { atMs: (beat ?? done).atMs, room: started?.room ?? done.room ?? "" });
  }
  // a pause that ends (paused true, then false) empties the room's window, as the hotel's resume does
  const resumes = new Map<string, number[]>();
  const paused = new Map<string, boolean>();
  for (const e of input.events) {
    if (e.kind !== "drama_state" || e.paused === undefined) continue;
    const room = e.room ?? "";
    if (paused.get(room) === true && !e.paused) resumes.set(room, [...(resumes.get(room) ?? []), e.atMs]);
    paused.set(room, e.paused);
  }
  const offenders: HarmWindowReading["offenders"] = [];
  const byRoom = new Map<string, Array<{ actId: string; atMs: number }>>();
  for (const [actId, a] of landed) byRoom.set(a.room, [...(byRoom.get(a.room) ?? []), { actId, atMs: a.atMs }]);
  for (const [room, acts] of byRoom) {
    const sorted = [...acts].sort((x, y) => x.atMs - y.atMs);
    sorted.forEach((act, i) => {
      const since = Math.max(act.atMs - windowMs + 1, ...(resumes.get(room) ?? []).filter((r) => r <= act.atMs));
      const inWindow = sorted.slice(0, i + 1).filter((p) => p.atMs >= since).length;
      if (inWindow > harmMax) offenders.push({ actId: act.actId, room, inWindow });
    });
  }
  return { measured: offenders.length, harmMax, windowMs, offenders };
}

// ── aggregate ────────────────────────────────────────────────────────────────

/** The contract probes as banded results, in the order above. */
export function runContractProbes(input: DramaProbeInput, result: ResultFn): DramaProbeResult[] {
  const missed = owedMissedEmpty(input);
  const audit = blockedReasonAudit(input);
  const chip = chipTimeoutDodge(input);
  const untouched = humanUntouchedWithoutTake(input);
  const cuts = sceneCutRevive(input);
  const down = downWindowExact(input);
  const windup = takeContactWindup(input);
  const harm = harmWindow(input);
  const once = singleActDone(input);
  const victims = killVictimDieReaction(input);
  return [
    result("owed-missed-empty", "Reactions still owed when an act's window closed", missed.measured, { ...missed }, (passed) => (passed ? [] : ["D1"])),
    result("blocked-reason-audit", "Blocked or aborted acts without a reason from the contract's enums", audit.measured, { ...audit }, noCodes),
    result("chip-timeout-dodge", "Timed-out chips that ended as the contract says", chip.measured, { ...chip }, (passed) => (passed ? [] : ["D7"]), chip.judged === 0 ? "no chip timed out" : undefined),
    result("human-untouched-without-take", "Physical acts that touched a human who did not take them", untouched.measured, { ...untouched }, (passed) => (passed ? [] : ["D7"])),
    result("scene-cut-revive", "Scene cuts whose revives break the contract", cuts.measured, { ...cuts }, (passed) => (passed ? [] : ["D4"])),
    result("down-window-exact", "Down windows that did not end when the contract says", down.measured, { ...down }, noCodes, down.windows === 0 ? "no human went down" : undefined),
    result("take-contact-windup", "Takes whose contact did not come 150 ms later", windup.measured, { ...windup }, noCodes, windup.judged === 0 ? "no take reached contact" : undefined),
    result("harm-window", "Landed violent acts on humans past the room's window limit", harm.measured, { ...harm }, (passed) => (passed ? [] : ["D7"])),
    result("single-act-done", "act_done frames beyond the first, per act", once.measured, { ...once }, noCodes),
    result("kill-victim-die-reaction", "Landed kills whose victim was not shown dying", victims.measured, { ...victims }, (passed) => (passed ? [] : ["D1"]), victims.judged === 0 ? "no kill landed on an actor" : undefined),
  ];
}
