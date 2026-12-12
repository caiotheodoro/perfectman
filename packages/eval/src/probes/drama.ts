/**
 * Drama probes: deterministic checks over `DramaEvent[]` (see `drama/events.ts`), no LLM.
 *
 * Each probe is a pure function of a `DramaProbeInput` and returns its measured value plus the
 * evidence behind it (offending act ids, counts), so a human or a judge can trace a verdict to
 * events. Bands live in `PROBE_BANDS` (calibration-pending seeds, like every band there) and
 * `runDramaProbes` wraps the readings in the same `ProbeResult` shape the other probes use.
 *
 * Time is run-relative milliseconds, as `DramaEvent.atMs` is. A scene is the contract's `scene`
 * (`<run>.<n>`), not a room: the ladder, the 20 s spacing and the kill budget reset at a scene cut.
 * Reaction deadlines run from the contact (`act_beat`) and what is owed is `act_beat.owed`, never
 * inferred from the verb or the target; latency reads prefer the hotel's own `at` and fall back to the
 * frame log's stamp for legacy/incomplete streams, and say which in their evidence. A numerator-erasing
 * reaction exemption is stricter: it requires complete revision-2 debt and clock evidence.
 */
import { verbTable } from "@perfectman/hotel";
import { ACT_TARGET_MODE, type ActTargetMode, type ActVerb } from "@perfectman/shared";
import { rungIndex, type ActStartedEvent, type DramaEvent, type DramaFailureId } from "../drama/index.js";
import { runContractProbes } from "./drama-contract.js";
import {
  actsOf,
  clockOf,
  firstReactionAfter,
  gapMs,
  humansOf,
  killedByAct,
  ledgerOf,
  lifelinesOf,
  ratio,
  sceneOf,
  spanMs,
  type Clock,
  type DramaProbeInput,
  type DramaProbeResult,
  type ResultFn,
} from "./drama-reads.js";
import { checkProbe, PROBE_BANDS } from "./types.js";

export type { DramaProbeInput, DramaProbeResult } from "./drama-reads.js";

const MINUTE_MS = 60_000;
/** A scene whose window never reached this long is not judged for a per-minute rate: shorter windows are evidence, never extrapolated (ADR-0030). */
const MIN_SCENE_MS = MINUTE_MS;
const MIN_ACTS_FOR_DIVERSITY = 5;
/** What a target that never reacted counts as in the latency percentile: finite, so it survives JSON, and far past any band. */
export const UNREACTED_MS = 1e9;
/** REA-1: how long after contact a target, and a witness, may take to react. */
const TARGET_DEADLINE_MS = 1500;
const WITNESS_DEADLINE_MS = 3000;
const KILL_RUNG = rungIndex("kill");
const SHOVE_RUNG = rungIndex("shove");
const INSULT_VERB = "insult";
/** The ladder a scene starts from: calm, one step under the first rung that is a glare. */
const SCENE_START_RUNG = 0;
/** At most one physical beat (shove and above) per scene per this long. */
const BEAT_SPACING_MS = 20_000;
const MAX_KILLS_PER_SCENE = 1;
/** Gestures that are the body at rest, not a body act (the baseline leaves them out too). */
const REST_GESTURES = new Set(["stand", "idle", "stop"]);

// ── body-act-rate ────────────────────────────────────────────────────────────

export type BodyActRateReading = { measured: number; bodyActs: number; actorMinutes: number };

/**
 * Body acts (gestures, expressions, pairs, appearance changes) per actor-minute. Informational: read
 * before/after against the baseline aggregate (`bodyActsPerActorMinute`), which credits every actor
 * the whole run and leaves out standing, idling and stopping.
 */
export function bodyActRate(input: DramaProbeInput): BodyActRateReading {
  const actors = new Set(input.actorIds);
  let bodyActs = 0;
  for (const e of input.events) {
    if (e.kind !== "body_act" || e.act === "pair_reaction" || !actors.has(e.actor)) continue;
    if (e.act === "gesture" && REST_GESTURES.has(e.name)) continue;
    bodyActs += 1;
  }
  const actorMinutes = (actors.size * (input.durationMs ?? spanMs(input.events))) / MINUTE_MS;
  return { measured: ratio(bodyActs, actorMinutes), bodyActs, actorMinutes };
}

// ── act-rate ─────────────────────────────────────────────────────────────────

export type SceneOpening = {
  fromMs: number;
  toMs: number;
  openedBy: "explicit-cut" | "implicit-run-start" | "implicit-legacy" | "direct-state-transition";
  closedBy: "scene-cut" | "run-end" | "direct-state-transition";
};

export type ActorActRate = {
  /** All counted acts by this actor in the scene, including distinct verbs; activity evidence, not the D6 numerator. */
  acts: number;
  /** Total activity rate for context; `null` whenever the scene is unjudged, never an extrapolation. */
  perMinute: number | null;
  /** The verb this actor repeated most often in the scene. D6's numerator is this same-verb count. */
  repeatedVerb: string | undefined;
  repeatedActs: number;
  /** Same-verb repetitions per minute for this actor; `null` whenever the scene is unjudged. */
  repetitionPerMinute: number | null;
};

export type SceneActRate = {
  acts: number;
  /** Total ms this scene id was open, accumulated over every opening of it; reopened scenes are not collapsed to one interval. */
  windowMs: number;
  minutes: number;
  /** The highest same-verb repetition rate of one actor in this scene: the reading D6 judges (ADR-0030). Null when unjudged. */
  perMinute: number | null;
  /** False when the accumulated window never reached a minute: no per-minute rate is extrapolated from it (ADR-0030). */
  judged: boolean;
  /** Every open interval accumulated into `windowMs`. Numerator and denominator are restricted to acts inside these openings. */
  openings: SceneOpening[];
  /** Acts carrying this scene id but stamped outside every opening of it. They are evidence of a malformed/unaligned stream and are never counted. */
  outsideOpeningsActIds: string[];
  /** Acts and same-verb repetition broken down by actor. A crowd acting once each is activity, not repetition. */
  perActor: Record<string, ActorActRate>;
};
export type ActRateReading = {
  /** Same-verb acts started per minute by the busiest actor of the busiest judged scene. Zero when no scene can be judged. */
  measured: number;
  worstScene: string | undefined;
  worstActor: string | undefined;
  worstVerb: string | undefined;
  perScene: Record<string, SceneActRate>;
  /** Scenes with acts whose accumulated openings were shorter than a minute, or whose openings could not be established. */
  unjudgedScenes: string[];
  /** Acts left out of the rate because they paid a reaction another act owed. */
  reactionActs: number;
  /** Nearby `cmd:act` reactions that did not prove a live owed debt and therefore exempted nothing. */
  rejectedReactionExclusions: Array<{ actId: string; triggeringActId: string; who: string; reason: string }>;
  /** Invalid or malformed rows that looked like debt payments. They are audit evidence only and never spend a debt. */
  malformedReactionPayments: Array<{ actId: string; who: string; role: string; reaction: string; reason: string }>;
  /** Act ids whose repeated `act_started` rows are not field-for-field identical. Their true count is unknowable, so the probe is indeterminate. */
  conflictingActStartedIds: string[];
  /** Audit detail for those ids, retained even when a copy is reaction-excluded or outside a scene opening. */
  conflictingActStartedRows: Array<{ actId: string; copies: number; atMs: number[]; actors: string[]; scenes: string[]; verbs: string[] }>;
  /** Act ids whose repeated contact beats are not field-for-field identical. They never silently choose a winning contact row. */
  conflictingActBeatIds: string[];
  /** Audit detail for contradictory contact rows. Byte-identical accidental copies are deduped and are not listed. */
  conflictingActBeatRows: Array<{ actId: string; copies: number; atMs: number[]; scenes: string[]; owedShapes: string[]; witnessShapes: string[] }>;
  /** Act ids whose repeated done rows are not field-for-field identical. They never silently choose a winning ledger ending. */
  conflictingActDoneIds: string[];
  /** Audit detail for contradictory done rows. Byte-identical accidental copies are deduped and are not listed. */
  conflictingActDoneRows: Array<{ actId: string; copies: number; atMs: number[]; outcomes: string[]; owedMissedShapes: string[] }>;
  /** Conflicting direct evidence about the quiet initial scene, when present. */
  sceneEvidenceConflicts: string[];
  /** Pairwise contradictions between wrapper, hotel-clock and FRM-4 sequence order for valid rows competing to spend one debt. */
  paymentOrderConflicts: Array<{
    actId: string;
    who: string;
    first: { reaction: string; source?: string; atMs: number; hotelAt?: number; seq?: number };
    second: { reaction: string; source?: string; atMs: number; hotelAt?: number; seq?: number };
    evidence: string;
  }>;
  /** Lifecycle/death/removal rows whose order relative to a payment or candidate is contradicted by the independent order evidence. */
  lifecycleOrderConflicts: Array<{
    actor: string;
    point: { kind: string; actId?: string; atMs: number; hotelAt?: number; seq?: number };
    lifecycle: { kind: string; atMs: number; hotelAt?: number; seq?: number };
    evidence: string;
  }>;
  /** Candidate acts whose exclusion depends on resolving contradictory ledger/order evidence. They are never counted as valid exclusions, but bound the counterfactual range. */
  conflictAffectedCandidateActIds: string[];
  /** Lowest same-verb rate possible if every conflict-affected otherwise-nearby candidate were exempted. Exposed only as an uncertainty bound, never as the measurement. */
  conflictLowerBoundMeasured: number;
  /** Acts stamped outside every opening of the scene id they carry. */
  outsideOpeningsActIds: string[];
};

/** Longest an owed reaction's `act_started` may sit beside its `act_reaction` row (the planner logs both in the same tick). */
const REACTION_ACT_WINDOW_MS = 500;

/** True only when the verb table says the act is solo (`target: "none"`) and the start row carries no forbidden target. */
const TARGET_MODE_BY_VERB: Readonly<Partial<Record<string, ActTargetMode>>> = ACT_TARGET_MODE;

function isSoloReactionAct(act: ActStartedEvent): boolean {
  return TARGET_MODE_BY_VERB[act.verb] === "none" && act.with === undefined;
}

/** REA-3's replaceable table labels. Every other label is a state change or the target's half of a contact and cannot be replaced. */
const REPLACEABLE_REACTION_LABELS = new Set(["look_back", "watch", "freeze_gasp", "surprised"]);
/** REA-3 command kinds. The wire label is exactly `cmd:<k>`; suffixes such as `cmd:act:extra` are malformed lookalikes. */
const QUALIFYING_COMMAND_KINDS = new Set(["face", "expression", "action", "sit", "walk", "move_room", "appearance", "act"]);

/** The verb's published table entry, when the verb is in the vocabulary at all. */
function tableVerbEntry(verb: string): (ReturnType<typeof verbTable>["verbs"][ActVerb]) | undefined {
  return Object.prototype.hasOwnProperty.call(verbTable().verbs, verb) ? verbTable().verbs[verb as ActVerb] : undefined;
}

/** The single reaction label the published verb table assigns this verb/role, when the table is unambiguous. */
function tableReactionLabel(verb: string, role: "target" | "witness"): { label?: string; ambiguous: boolean } {
  const entry = tableVerbEntry(verb);
  const steps = entry?.roles[role === "target" ? "target" : "witnesses"] ?? [];
  const labels = [...new Set(steps.map((step) => step.reaction).filter((label): label is string => typeof label === "string" && label !== ""))];
  return { label: labels.length === 1 ? labels[0] : undefined, ambiguous: labels.length !== 1 };
}


type OrderWitness = { atMs: number; hotelAt?: number; seq?: unknown };
type OrderRelation = "before" | "after" | "tie" | "conflict";

function sequenceOf(event: unknown): number | undefined {
  const seq = event !== null && typeof event === "object" ? (event as { seq?: unknown }).seq : undefined;
  return typeof seq === "number" && Number.isSafeInteger(seq) ? seq : undefined;
}

function orderDeltas(a: OrderWitness, b: OrderWitness): { frameDelta: number; hotelDelta: number; seqDelta: number } {
  const hotelDelta = a.hotelAt !== undefined && b.hotelAt !== undefined && Number.isSafeInteger(a.hotelAt) && Number.isSafeInteger(b.hotelAt) ? b.hotelAt - a.hotelAt : 0;
  const frameDelta = b.atMs - a.atMs;
  const aSeq = sequenceOf(a);
  const bSeq = sequenceOf(b);
  const seqDelta = aSeq !== undefined && bSeq !== undefined ? bSeq - aSeq : 0;
  return { frameDelta, hotelDelta, seqDelta };
}

function sequenceIdentityConflict(a: OrderWitness, b: OrderWitness): boolean {
  const aSeq = sequenceOf(a);
  const bSeq = sequenceOf(b);
  return aSeq !== undefined && aSeq === bSeq && canonicalJson(a) !== canonicalJson(b);
}

/** Positive deltas mean `a` precedes `b`. Missing dimensions are absent evidence, never zeros that contradict a present dimension. */
function orderRelation(a: OrderWitness, b: OrderWitness): OrderRelation {
  // FRM-4 sequence numbers are connection-frame identities as well as ordering evidence. Two field-for-field distinct
  // rows cannot share one sequence number; only an exact accidental repetition may. Do not let input order break that tie.
  if (sequenceIdentityConflict(a, b)) return "conflict";
  const deltas = orderDeltas(a, b);
  const present = [deltas.frameDelta, deltas.hotelDelta, deltas.seqDelta].filter((delta) => delta !== 0);
  if (present.some((delta) => delta < 0) && present.some((delta) => delta > 0)) return "conflict";
  if (present.some((delta) => delta > 0)) return "before";
  if (present.some((delta) => delta < 0)) return "after";
  return "tie";
}

function orderEvidence(a: OrderWitness, b: OrderWitness): string {
  const deltas = orderDeltas(a, b);
  return `wrapperDeltaMs=${deltas.frameDelta};hotelDeltaMs=${deltas.hotelDelta};sequenceDelta=${deltas.seqDelta}${sequenceIdentityConflict(a, b) ? ";sequenceCollision=equal" : ""}`;
}

function strictOrderInversion(a: OrderWitness, b: OrderWitness): boolean {
  return orderRelation(a, b) === "conflict";
}

/**
 * Order relation with the original simultaneous log order included as evidence. Wrapper, hotel-clock and
 * FRM-4 sequence evidence are stronger; input order is consulted only on an exact tie of those dimensions.
 * Byte-identical repeated rows remain a tie because their positions genuinely do not distinguish two facts.
 */
function inputAwareOrderRelation(a: OrderWitness & object, b: OrderWitness & object, positions: ReadonlyMap<object, number>): OrderRelation {
  const relation = orderRelation(a, b);
  if (relation !== "tie") return relation;
  if (canonicalJson(a) === canonicalJson(b)) return "tie";
  const aPos = positions.get(a);
  const bPos = positions.get(b);
  if (aPos === undefined || bPos === undefined || aPos === bPos) return "tie";
  return aPos < bPos ? "before" : "after";
}

function eventOrderPositions(ordered: readonly DramaEvent[]): Map<object, number> {
  const positions = new Map<object, number>();
  ordered.forEach((event, index) => {
    if (!positions.has(event)) positions.set(event, index);
  });
  return positions;
}

/**
 * Acts that are a reaction the contract proves it owes. A `cmd:act` reaction exempts exactly one nearby act only when the
 * referenced triggering act's contact beat lists this reactor as an owed target/witness, the reaction is inside that role's
 * contractual deadline, the candidate act did not start before that contact, the debt has not already been paid by an earlier
 * contractually plausible reaction, the actor is not the original actor, every row agrees on the scene, and exactly one nearby
 * candidate is a targetless solo-table verb, and the reaction row is exactly the planner-sourced `cmd:act` frame REA-3
 * describes. A malformed look-alike (`cmd:act:...`, a table/missing source, a duplicated act id, or a targeted/unknown/non-solo
 * candidate) never becomes eligible: when the actual solo act is absent the stream is incomplete for this exemption and nothing is erased.
 * Missing or ambiguous contract data exempts nothing: an owed reaction is mandatory (D1), but an unproven heuristic
 * reaction must not erase repetition (D6).
 */
function reactionActIds(
  acts: readonly ActStartedEvent[],
  events: readonly DramaEvent[],
  isHuman: (ref: string) => boolean,
): {
  excluded: Set<string>;
  rejected: ActRateReading["rejectedReactionExclusions"];
  malformed: ActRateReading["malformedReactionPayments"];
  paymentOrderConflicts: ActRateReading["paymentOrderConflicts"];
  lifecycleOrderConflicts: ActRateReading["lifecycleOrderConflicts"];
} {
  type ReactionEvent = Extract<DramaEvent, { kind: "act_reaction" }>;
  type PaymentAssessment = { valid: boolean; spends: boolean; relevant: boolean; reason: string };

  const ledgers = ledgerOf(events);
  const ordered = orderedEvents(events);
  const orderPositions = eventOrderPositions(ordered);
  const orderPosition = (event: DramaEvent): number => orderPositions.get(event) ?? -1;
  const rows = ordered.flatMap((event, index) => (event.kind === "act_reaction" ? [{ event, index }] : []));
  // ADR-0030 dedupes accidental exact log repetition. Count distinct field-for-field shapes, not raw rows:
  // byte-identical copies are one candidate; differing copies remain duplicate/conflicting identity evidence.
  const actIdShapes = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.kind !== "act_started") continue;
    actIdShapes.set(e.actId, (actIdShapes.get(e.actId) ?? new Set<string>()).add(canonicalJson(e)));
  }
  const deadlineOf = (role: "target" | "witness"): number => (role === "target" ? TARGET_DEADLINE_MS : WITNESS_DEADLINE_MS);
  const actorDebtKey = (actId: string, who: string): string => `${actId}\0${who}`;
  /** Direct visible evidence that `later` follows `earlier`; contradictory order evidence is not a silent win for either direction. */
  const visiblyAfter = (later: DramaEvent, earlier: DramaEvent): boolean => {
    if (strictOrderInversion(earlier, later)) return false;
    const relation = orderRelation(earlier, later);
    return relation === "before" || (relation === "tie" && orderPosition(later) > orderPosition(earlier));
  };
  /** SCENE-4/DEATH-7 revive evidence usable for reaction lifecycle: the cut must list this actor as revived, carry the
   * same scene transition, and be visibly ordered no later than the revive. A bare or early actor_revive row is malformed
   * contract evidence and cannot close a death span for a numerator-erasing exemption. */
  const contractCoherentRevive = (event: Extract<DramaEvent, { kind: "actor_revive" }>): boolean =>
    event.scene !== undefined &&
    event.prev !== undefined &&
    events.some(
      (cut) =>
        cut.kind === "scene_cut" &&
        cut.scene === event.scene &&
        cut.prev === event.prev &&
        cut.revived.includes(event.actor) &&
        !visiblyAfter(cut, event) &&
        !strictOrderInversion(cut, event),
    );
  const legitimateRevives = new Set(events.filter((event): event is Extract<DramaEvent, { kind: "actor_revive" }> => event.kind === "actor_revive" && contractCoherentRevive(event)));
  const lifecycleEvents = events.filter((event) => event.kind !== "actor_revive" || legitimateRevives.has(event));
  const lives = lifelinesOf(lifecycleEvents, isHuman);
  // Contract lifecycle frames carry the hotel clock too. Evaluate lifelines on both clocks rather than letting a
  // hostile stream make death/removal invisible by moving only one timestamp; exact log repetition changes neither.
  const hotelClockEvents = lifecycleEvents.flatMap((event) =>
    event.hotelAt !== undefined && Number.isSafeInteger(event.hotelAt) ? [{ ...event, atMs: event.hotelAt }] : [],
  );
  const hotelClockLives = lifelinesOf(hotelClockEvents, isHuman);
  /** Whether a candidate act can be execution of this accepted planner reaction. Equality is possible in one tick; strict precedence is not. */
  const candidateBeforeReaction = (candidate: ActStartedEvent, reaction: ReactionEvent): boolean => inputAwareOrderRelation(candidate, reaction, orderPositions) === "before";
  /** Visible death/removal of `who` strictly between two frames. Unlike reactor state, an initiator's interruption
   * cannot be healed before contact: FRM-3/FRM-1 would have aborted the act, so a later contact row is impossible even
   * when a revive row also exists. Contradictory clocks only make this fail closed because both directions are visible. */
  const lifecycleInterruptBetween = (who: string, start: DramaEvent, end: DramaEvent): { interrupt: boolean; conflict: boolean } => {
    let interrupt = false;
    let conflict = false;
    for (const event of events) {
      const interrupts =
        (event.kind === "actor_death" && event.actor === who) ||
        (event.kind === "actor_gone" && event.actor === who) ||
        (event.kind === "scene_cut" && event.removed.includes(who)) ||
        (event.kind === "act_done" && event.outcome === "landed" && event.verb !== undefined && rungIndex(event.verb) === KILL_RUNG && event.with === who);
      if (!interrupts) continue;
      const startRelation = orderRelation(start, event);
      const endRelation = orderRelation(event, end);
      if (startRelation === "conflict" || endRelation === "conflict") {
        interrupt = true;
        conflict = true;
        recordLifecycleOrderConflict(who, startRelation === "conflict" ? start : end, event);
        continue;
      }
      if (visiblyAfter(event, start) && visiblyAfter(end, event)) interrupt = true;
    }
    return { interrupt, conflict };
  };
  const lifecycleOrderConflicts: ActRateReading["lifecycleOrderConflicts"] = [];
  const lifecycleConflictKeys = new Set<string>();
  const eventOrderSummary = (event: DramaEvent): { kind: string; actId?: string; atMs: number; hotelAt?: number; seq?: number } => ({
    kind: event.kind,
    ...("actId" in event && typeof event.actId === "string" ? { actId: event.actId } : {}),
    atMs: event.atMs,
    ...(event.hotelAt !== undefined ? { hotelAt: event.hotelAt } : {}),
    ...(sequenceOf(event) !== undefined ? { seq: sequenceOf(event)! } : {}),
  });
  const recordLifecycleOrderConflict = (who: string, point: DramaEvent, lifecycle: DramaEvent): void => {
    const key = `${who}\0${orderPosition(point)}\0${orderPosition(lifecycle)}`;
    if (lifecycleConflictKeys.has(key)) return;
    lifecycleConflictKeys.add(key);
    lifecycleOrderConflicts.push({
      actor: who,
      point: eventOrderSummary(point),
      lifecycle: eventOrderSummary(lifecycle),
      evidence: orderEvidence(lifecycle, point),
    });
  };
  /** Lifecycle state immediately before this event. Wrapper order is used only when the independent hotel clock and
   * FRM-4 sequence do not contradict it; exact simultaneous rows without sequence evidence keep the historic input-order
   * tie rule. A death/removal whose sequence contradicts a later wrapper stamp is not invisible merely because the
   * wrapper timestamps differ: the contradiction is audited and the purported live payment fails closed. */
  const unavailableBefore = (who: string, point: DramaEvent): { unavailable: boolean; conflict: boolean } => {
    const pointIndex = orderPosition(point);
    let dead = lives.deadAt(who, point.atMs - 0.5);
    let gone = lives.goneAt(who, point.atMs - 0.5);
    let conflict = false;
    const applicable: DramaEvent[] = [];
    const relevantLifecycle = (event: DramaEvent): boolean =>
      (event.kind === "actor_death" && event.actor === who) ||
      (event.kind === "actor_revive" && legitimateRevives.has(event) && event.actor === who) ||
      (event.kind === "actor_gone" && event.actor === who) ||
      (event.kind === "scene_cut" && event.removed.includes(who)) ||
      (event.kind === "act_done" && event.outcome === "landed" && event.verb !== undefined && rungIndex(event.verb) === KILL_RUNG && event.with === who);
    for (const event of ordered) {
      if (event === point || !relevantLifecycle(event)) continue;
      const relation = orderRelation(event, point);
      if (relation === "conflict") {
        conflict = true;
        recordLifecycleOrderConflict(who, point, event);
        continue;
      }
      const beforePoint = relation === "before" || (relation === "tie" && orderPosition(event) < pointIndex);
      if (beforePoint) applicable.push(event);
    }
    // Ordering contradictions between lifecycle rows themselves are decisive too: a death/revive pair can both be
    // consistently before the payment while contradicting one another, in which case no input-order fallback may decide
    // whether the actor was live. Audit the pair and fail closed rather than silently sorting it into a convenient state.
    for (let left = 0; left < applicable.length; left += 1) {
      for (let right = left + 1; right < applicable.length; right += 1) {
        const a = applicable[left]!;
        const b = applicable[right]!;
        if (orderRelation(a, b) !== "conflict") continue;
        conflict = true;
        recordLifecycleOrderConflict(who, a, b);
      }
    }
    applicable.sort((a, b) => {
      const relation = orderRelation(a, b);
      if (relation === "before") return -1;
      if (relation === "after") return 1;
      return orderPosition(a) - orderPosition(b);
    });
    for (const event of applicable) {
      if (event.kind === "actor_death" && event.actor === who) dead = true;
      else if (event.kind === "actor_revive" && legitimateRevives.has(event) && event.actor === who) dead = false;
      else if (event.kind === "actor_gone" && event.actor === who) gone = true;
      else if (event.kind === "scene_cut" && event.removed.includes(who)) gone = true;
      else if (event.kind === "act_done" && event.outcome === "landed" && event.verb !== undefined && rungIndex(event.verb) === KILL_RUNG && event.with === who) dead = true;
    }
    const hotelDeadOrGone = point.hotelAt !== undefined && Number.isSafeInteger(point.hotelAt) && hotelClockLives.unavailableAt(who, point.hotelAt);
    return { unavailable: dead || gone || hotelDeadOrGone || conflict, conflict };
  };

  /**
   * Whether this row is a contractual payment of the debt it names. This deliberately validates more than the old
   * same-actor/in-window shape: a table row must carry the exact label the verb table assigns that role; a planner row
   * must be an exact qualifying `cmd:<k>` and the table label it replaces must be replaceable. A row that fails here is
   * audit evidence, never a payment, so a malformed lookalike cannot spend a debt before a later valid row.
   */
  const assessPayment = (r: ReactionEvent): PaymentAssessment => {
    const invalid = (reason: string, relevant = false): PaymentAssessment => ({ valid: false, spends: false, relevant, reason });
    const ledger = ledgers.get(r.actId);
    const trigger = ledger?.started;
    const beat = ledger?.beat;
    if (ledger === undefined || trigger === undefined || beat === undefined) return invalid("missing_contact_debt");
    // FRM-1 permits one ordered contact beat and exactly one done. Exact repetitions are accidental log duplication,
    // but any differing copy contradicts the identity of the contact/debt/end evidence. Neither first nor later row may win silently.
    const beatRows = ledger.beats.length > 0 ? ledger.beats : [beat];
    if (new Set(beatRows.map((row) => decisiveActBeatKey(row))).size !== 1) return invalid("contradictory_duplicate_contact", true);
    if (ledger.dones.length > 1 && new Set(ledger.dones.map((row) => decisiveActDoneKey(row))).size !== 1) return invalid("contradictory_duplicate_done", true);
    // A numerator-erasing exemption is revision-2 evidence: the contract scene must be explicit on every row used
    // here. The room fallback exists for pre-contract measurement only and must not launder a missing scene id.
    if (trigger.scene === undefined || beat.scene === undefined || r.scene === undefined || trigger.scene !== r.scene || beat.scene !== r.scene) return invalid("scene_mismatch", true);
    if (trigger.actor === r.who) return invalid("original_actor_not_owed", true);
    // The triggering frame itself must be a possible contract act/contact. This is validation of contradictory evidence,
    // not inference of a debt: no reaction can be owed by an act shape the hotel could never have started, by a human,
    // by an actor already dead/gone, or by a non-contact revision-2 beat row. Wire ids make humans positive and actors
    // negative; humans may be principals/witnesses but are never sidecar-driven act initiators.
    if (isHuman(trigger.actor)) return invalid("human_cannot_initiate_act", true);
    const triggerStartAvailability = unavailableBefore(trigger.actor, trigger);
    if (triggerStartAvailability.unavailable) return invalid(triggerStartAvailability.conflict ? "trigger_lifecycle_order_contradiction" : "unavailable_trigger_actor", true);
    // Contact is the instant REA-2 computes the witness set and creates the debt. A principal or reactor already dead/gone
    // then cannot truthfully appear in that evidence, even if a later revive makes the payment itself temporally possible.
    const triggerContactAvailability = unavailableBefore(trigger.actor, beat);
    const triggerInterruption = lifecycleInterruptBetween(trigger.actor, trigger, beat);
    if (triggerContactAvailability.unavailable || triggerInterruption.interrupt) {
      return invalid(triggerContactAvailability.conflict || triggerInterruption.conflict ? "trigger_lifecycle_order_contradiction" : "trigger_actor_unavailable_before_contact", true);
    }
    const reactorContactAvailability = unavailableBefore(r.who, beat);
    if (reactorContactAvailability.unavailable) return invalid(reactorContactAvailability.conflict ? "reactor_lifecycle_order_contradiction" : "reactor_unavailable_at_contact", true);
    if (isHuman(r.who)) return invalid("human_cannot_owe_reaction", true);
    // DEATH-2/REA-10: a reactor that is already dead, gone or removed cannot accept a planner command or execute a
    // later table step. The one contract-legitimate exception is the target's own table `die` step: the hotel emits
    // actor_death and then that lethal reaction at the same instant for the same act. A legitimate revive otherwise closes
    // the death span, so this does not freeze actors forever.
    const ownLethalTableStep =
      r.source === "table" &&
      r.reaction === "die" &&
      tableReactionLabel(trigger.verb, r.role).label === "die" &&
      events.some((event) => {
        if (event.kind !== "actor_death" || event.actor !== r.who || event.actId !== r.actId) return false;
        const relation = orderRelation(event, r);
        return relation === "before" || relation === "tie";
      });
    const reactorPaymentAvailability = unavailableBefore(r.who, r);
    if (!ownLethalTableStep && reactorPaymentAvailability.unavailable) return invalid(reactorPaymentAvailability.conflict ? "reactor_lifecycle_order_contradiction" : "reactor_unavailable_before_reaction", true);
    const triggerTargetMode = TARGET_MODE_BY_VERB[trigger.verb];
    if (triggerTargetMode === "required" && trigger.with === undefined) return invalid("trigger_target_required_missing", true);
    if (triggerTargetMode === "none" && trigger.with !== undefined) return invalid("trigger_target_forbidden_present", true);
    if (trigger.with !== undefined && trigger.with === trigger.actor) return invalid("trigger_target_is_actor", true);
    if (beat.beat !== "contact") return invalid("non_contact_beat_evidence", true);
    const rowsForActor = beat.owed.filter((d) => d.who === r.who);
    const debt = rowsForActor.find((d) => d.role === r.role);
    if (debt === undefined) return invalid("actor_not_owed", true);
    // REA-10 keys an obligation by (act_id, who). A target row plus a witness row for one actor, or any repeated row,
    // is internally impossible. Fail closed: no command-payment ambiguity may be resolved in the actor's favor.
    if (rowsForActor.length !== 1 || new Set(rowsForActor.map((d) => d.role)).size !== 1) return invalid("contradictory_duplicate_debt", true);

    // FRM-1 makes act_done the final act frame. A reaction after it is impossible, and REA-10's owed_missed key is
    // (act_id, who): if the done row still says this reactor missed the debt, the stream contradicts the purported payment.
    const done = ledger.done;
    if (done !== undefined) {
      if (strictOrderInversion(done, r)) return invalid("contract_clock_order_contradiction", true);
      if (visiblyAfter(r, done)) return invalid("reaction_after_act_done", true);
      if ((done.owedMissed ?? []).some((missed) => missed.who === r.who)) return invalid("contradictory_owed_missed_reaction", true);
    }

    // An owed row is authoritative for conditional membership, but it is not license to accept evidence contradicted
    // by the very same act frame or by unconditional verb-table rules. In particular the choreography of hug/kiss has a
    // witness `watch` step while their owed table says witness_ms:null/witness_when:"never"; that witness debt cannot exist.
    const entry = tableVerbEntry(trigger.verb);
    if (r.role === "witness") {
      if (trigger.with === r.who) return invalid("witness_debtor_is_target_principal", true);
      if (!beat.witnesses.includes(r.who)) return invalid("witness_not_in_witness_set", true);
      if (entry !== undefined && (entry.owed.witness_ms === null || entry.owed.witness_when === "never")) return invalid("witness_debt_impossible_for_verb", true);
    } else {
      if (entry !== undefined && entry.owed.target_ms === null) return invalid("target_debt_impossible_for_verb", true);
      if (trigger.with !== r.who) return invalid("target_debtor_not_target", true);
    }

    // `due_at` is mandatory in revision 2. Absence is malformed evidence, not an optional proof object that lets the
    // probe reconstruct a deadline. Because every valid exemption is therefore revision-2 evidence, the hotel `at` clock
    // is mandatory too on the frames used to prove it; the ts_ms fallback remains only for non-exemption latency reads.
    if (debt.dueAt === undefined || !Number.isSafeInteger(debt.dueAt)) return invalid("missing_debt_deadline", true);
    if (beat.hotelAt === undefined || r.hotelAt === undefined || !Number.isSafeInteger(beat.hotelAt) || !Number.isSafeInteger(r.hotelAt)) return invalid("debt_deadline_incomparable", true);
    if (trigger.hotelAt === undefined || !Number.isSafeInteger(trigger.hotelAt)) return invalid("missing_contract_clock", true);
    const reversedOrConflicted = (earlier: DramaEvent, later: DramaEvent): boolean => {
      const relation = orderRelation(earlier, later);
      return relation === "after" || relation === "conflict";
    };
    if (reversedOrConflicted(trigger, beat) || strictOrderInversion(beat, r)) return invalid("contract_clock_order_contradiction", true);

    const gap = r.hotelAt - beat.hotelAt;
    if (gap < 0 || gap > deadlineOf(r.role)) return invalid("outside_reaction_deadline", true);
    // A row inside the hotel deadline but sequenced before contact is still impossible FRM-1 evidence. Keep the historic
    // deadline diagnostic for plain pre-contact rows, while closing sequence-only reversals that deadline arithmetic cannot see.
    if (orderRelation(beat, r) === "after") return invalid("contract_clock_order_contradiction", true);
    // REA-1/REA-10 leave no shorter or longer per-row deadline: the row must be exactly contact plus the role's fixed
    // deadline. A mismatch, an expired row, or missing clock evidence is contradiction/incomparability, never proof.
    if (debt.dueAt !== beat.hotelAt + deadlineOf(r.role)) return invalid("contradictory_debt_deadline", true);
    if (r.hotelAt > debt.dueAt) return invalid("outside_reaction_deadline", true);

    const expected = tableReactionLabel(trigger.verb, r.role);
    if (expected.label === undefined) return invalid("reaction_label_unknown", true);
    const replaceable = REPLACEABLE_REACTION_LABELS.has(expected.label);
    if (r.reaction.startsWith("cmd:")) {
      if (r.source !== "planner") return invalid("reaction_not_planner_source", true);
      const kind = r.reaction.slice("cmd:".length);
      if (!QUALIFYING_COMMAND_KINDS.has(kind)) return invalid("malformed_command_reaction", true);
      if (!replaceable) return invalid("reaction_label_not_replaceable", true);
      return { valid: true, spends: false, relevant: true, reason: "" };
    }
    if (r.source === "table") {
      return r.reaction === expected.label ? { valid: true, spends: false, relevant: true, reason: "" } : invalid("invalid_table_reaction_label", true);
    }
    return invalid("invalid_reaction_payment_shape", true);
  };

  const assessments = new Map<number, PaymentAssessment>();
  for (const { event, index } of rows) assessments.set(index, assessPayment(event));

  // REA-10 allows exactly one response to spend `(act_id, who)`, but the spender cannot be chosen from wrapper time plus
  // input position when hotel time or FRM-4 sequence contradict it. Exact byte-for-byte copies are one accidental log row;
  // distinct valid payment rows are partially ordered by every ordering witness. A unique possible earliest row spends.
  // If contradictory evidence leaves several possible earliest rows, none is certified as the spender and a command whose
  // exemption depends on that choice is rejected as order conflict rather than silently greened.
  const paymentOrderConflicts: ActRateReading["paymentOrderConflicts"] = [];
  const spentByActor = new Map<string, number>();
  type ValidPaymentRow = { event: ReactionEvent; index: number; key: string; shape: string };
  const validByKey = new Map<string, ValidPaymentRow[]>();
  for (const { event, index } of rows) {
    if (!assessments.get(index)!.valid) continue;
    const key = actorDebtKey(event.actId, event.who);
    const row: ValidPaymentRow = { event, index, key, shape: canonicalJson(event) };
    validByKey.set(key, [...(validByKey.get(key) ?? []), row]);
  }
  const paymentSummary = (event: ReactionEvent): { reaction: string; source?: string; atMs: number; hotelAt?: number; seq?: number } => ({
    reaction: event.reaction,
    ...(event.source !== undefined ? { source: event.source } : {}),
    atMs: event.atMs,
    ...(event.hotelAt !== undefined ? { hotelAt: event.hotelAt } : {}),
    ...(sequenceOf(event) !== undefined ? { seq: sequenceOf(event)! } : {}),
  });
  const definitePaymentBefore = (a: ValidPaymentRow, b: ValidPaymentRow): boolean => {
    const relation = orderRelation(a.event, b.event);
    return relation === "before" || (relation === "tie" && orderPosition(a.event) < orderPosition(b.event));
  };
  const paymentOrderStates = new Map<string, { representatives: ValidPaymentRow[]; unresolved: boolean }>();
  for (const [key, validRows] of validByKey) {
    const byShape = new Map<string, ValidPaymentRow>();
    for (const row of validRows) if (!byShape.has(row.shape)) byShape.set(row.shape, row);
    const representatives = [...byShape.values()];
    for (let left = 0; left < representatives.length; left += 1) {
      for (let right = left + 1; right < representatives.length; right += 1) {
        const a = representatives[left]!;
        const b = representatives[right]!;
        if (orderRelation(a.event, b.event) !== "conflict") continue;
        paymentOrderConflicts.push({
          actId: a.event.actId,
          who: a.event.who,
          first: paymentSummary(a.event),
          second: paymentSummary(b.event),
          evidence: orderEvidence(a.event, b.event),
        });
      }
    }
    const possibleEarliest = representatives.filter((row) => !representatives.some((other) => other !== row && definitePaymentBefore(other, row)));
    const unresolved = possibleEarliest.length !== 1;
    paymentOrderStates.set(key, { representatives, unresolved });
    if (!unresolved) {
      const spender = possibleEarliest[0]!;
      assessments.get(spender.index)!.spends = true;
      spentByActor.set(key, spender.index);
    }
  }
  const malformed = rows.flatMap(({ event, index }) => {
    const assessment = assessments.get(index)!;
    return !assessment.valid && assessment.relevant ? [{ actId: event.actId, who: event.who, role: event.role, reaction: event.reaction, reason: assessment.reason }] : [];
  });

  const reactions = rows.filter(({ event }) => event.reaction === "cmd:act");
  const excluded = new Set<string>();
  const rejected: ActRateReading["rejectedReactionExclusions"] = [];
  for (const { event: r, index } of reactions) {
    // Keep the timing/actor candidate set independent of scene so a wrong-scene exemption attempt is auditable instead of
    // disappearing before rejection reporting. Scene agreement is still enforced before anything can be exempted. This
    // discovery gap uses the hotel clock only when both safe-integer contract stamps exist; malformed non-integer/non-finite
    // stamps must not erase the audit trail. Exemption itself still requires the safe-integer revision-2 clocks validated above/below.
    const auditGapMs = (a: ActStartedEvent): number =>
      r.hotelAt !== undefined && a.hotelAt !== undefined && Number.isSafeInteger(r.hotelAt) && Number.isSafeInteger(a.hotelAt) ? a.hotelAt - r.hotelAt : a.atMs - r.atMs;
    const nearby = acts.filter((a) => a.actor === r.who && a.actId !== r.actId && Math.abs(auditGapMs(a)) <= REACTION_ACT_WINDOW_MS);
    const rejectMany = (reason: string, pool: readonly ActStartedEvent[]): void => {
      for (const a of pool) rejected.push({ actId: a.actId, triggeringActId: r.actId, who: r.who, reason });
    };
    const reject = (reason: string): void => rejectMany(reason, nearby);
    const ledger = ledgers.get(r.actId);
    const trigger = ledger?.started;
    const beat = ledger?.beat;
    if (trigger === undefined || beat === undefined) {
      reject("missing_contact_debt");
      continue;
    }
    const assessment = assessments.get(index)!;
    if (!assessment.valid) {
      reject(assessment.reason);
      continue;
    }
    const paymentKey = actorDebtKey(r.actId, r.who);
    const orderState = paymentOrderStates.get(paymentKey);
    if (orderState?.unresolved) {
      const certainlyEarlier = orderState.representatives.some((other) => other.event !== r && definitePaymentBefore(other, { event: r, index, key: paymentKey, shape: canonicalJson(r) }));
      reject(certainlyEarlier ? "debt_already_paid" : "contradictory_payment_order");
      continue;
    }
    if (!assessment.spends || spentByActor.get(paymentKey) !== index) {
      reject("debt_already_paid");
      continue;
    }
    // A contractually valid command row consumes the one owed response even when the stream does not let us pair it
    // with exactly one act. Otherwise an attacker could make the first pairing ambiguous and replay the same debt.
    const wrongScene = nearby.filter((a) => a.scene === undefined || a.scene !== r.scene);
    rejectMany("scene_mismatch", wrongScene);
    const sameScene = nearby.filter((a) => a.scene !== undefined && a.scene === r.scene);
    const solo = sameScene.filter(isSoloReactionAct);
    rejectMany("candidate_not_solo_act", sameScene.filter((a) => !isSoloReactionAct(a)));
    if (solo.length === 0) continue;
    // The candidate act_started is itself revision-2 evidence when used to erase numerator evidence. A missing hotel
    // clock is malformed incompleteness, never something the exemption may silently reconstruct from the wrapper stamp.
    const incompleteClock = solo.filter((a) => a.hotelAt === undefined || !Number.isSafeInteger(a.hotelAt));
    rejectMany("candidate_missing_contract_clock", incompleteClock);
    const clockedSolo = solo.filter((a) => a.hotelAt !== undefined && Number.isSafeInteger(a.hotelAt));
    if (clockedSolo.length === 0) continue;
    const invertedClock = clockedSolo.filter((a) => strictOrderInversion(beat, a) || strictOrderInversion(r, a));
    if (invertedClock.length > 0) {
      // A contradicted candidate is not merely removed from contention: if it is real it can create ambiguity, and if it
      // is impossible another row may be unique. Choosing the resolution that leaves a unique clean candidate would green
      // the exemption from contradictory evidence, so the whole pairing attempt fails closed.
      rejectMany("contract_clock_order_contradiction", clockedSolo);
      continue;
    }
    const orderConsistent = clockedSolo;
    if (orderConsistent.length === 0) continue;
    const beforeContact = orderConsistent.filter((a) => orderRelation(beat, a) === "after");
    rejectMany("candidate_before_contact", beforeContact);
    const impossibleContact = new Set<ActStartedEvent>(beforeContact);
    const contactPossible = orderConsistent.filter((a) => !impossibleContact.has(a));
    if (contactPossible.length === 0) continue;
    // The candidate is itself an act initiation by the reactor. A death/removal between command acceptance and the
    // purported execution makes that execution impossible even though the accepted command may already have spent the debt.
    const candidateAvailability = new Map<ActStartedEvent, { unavailable: boolean; conflict: boolean }>(contactPossible.map((a) => [a, unavailableBefore(a.actor, a)]));
    const conflictedCandidates = contactPossible.filter((a) => candidateAvailability.get(a)!.conflict);
    if (conflictedCandidates.length > 0) {
      rejectMany("candidate_lifecycle_order_contradiction", contactPossible);
      continue;
    }
    const unavailableCandidates = contactPossible.filter((a) => candidateAvailability.get(a)!.unavailable);
    for (const a of unavailableCandidates) rejectMany("candidate_unavailable_actor", [a]);
    const unavailable = new Set<ActStartedEvent>(unavailableCandidates);
    const lifecyclePossible = contactPossible.filter((a) => !unavailable.has(a));
    if (lifecyclePossible.length === 0) continue;
    // REA-3 emits the planner reaction when the qualifying command is accepted and only then executes it. The 500 ms
    // pairing window is associative, not symmetric causality: an act strictly before that acceptance cannot be its execution.
    const beforeAcceptance = lifecyclePossible.filter((a) => candidateBeforeReaction(a, r));
    rejectMany("candidate_before_planner_reaction", beforeAcceptance);
    const impossible = new Set<ActStartedEvent>(beforeAcceptance);
    const afterContact = lifecyclePossible.filter((a) => !impossible.has(a));
    if (afterContact.length === 0) continue;
    if (afterContact.length !== 1) {
      rejectMany("ambiguous_command_act", afterContact);
      continue;
    }
    const only = afterContact[0]!;
    if ((actIdShapes.get(only.actId)?.size ?? 0) !== 1) {
      rejectMany("duplicate_act_id", [only]);
      continue;
    }
    excluded.add(only.actId);
  }
  return { excluded, rejected, malformed, paymentOrderConflicts, lifecycleOrderConflicts };
}

function orderedEvents(events: readonly DramaEvent[]): DramaEvent[] {
  return events.map((event, order) => ({ event, order })).sort((a, b) => a.event.atMs - b.event.atMs || a.order - b.order).map((x) => x.event);
}

/** Canonical field-for-field serialization: object key order is not evidence, but every field name and value is. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The contact fields on which debt validity, ordering or reaction-scope measurement can depend. The legacy room echo is audit evidence but does not choose a different measurement when the explicit contract scene agrees. */
function decisiveActBeatKey(row: Extract<DramaEvent, { kind: "act_beat" }>): string {
  return canonicalJson({
    actId: row.actId,
    beat: row.beat,
    witnesses: row.witnesses,
    owed: row.owed,
    scene: row.scene,
    atMs: row.atMs,
    hotelAt: row.hotelAt,
    seq: row.seq,
  });
}

/** The done fields on which act finality, missed debt, lifecycle identity, ordering or outcome measurement can depend. */
function decisiveActDoneKey(row: Extract<DramaEvent, { kind: "act_done" }>): string {
  return canonicalJson({
    actId: row.actId,
    outcome: row.outcome,
    verb: row.verb,
    actor: row.actor,
    with: row.with,
    answer: row.answer,
    reason: row.reason,
    detail: row.detail,
    owedMissed: row.owedMissed,
    downgraded: row.downgraded,
    scene: row.scene,
    atMs: row.atMs,
    hotelAt: row.hotelAt,
    seq: row.seq,
  });
}

/** Whether repeated contact rows disagree on any fact that can change debt validity or act-rate measurement, rather than only on nonsemantic legacy audit metadata. */
function decisiveActBeatConflict(events: readonly DramaEvent[], actId: string): boolean {
  const rows = events.filter((event): event is Extract<DramaEvent, { kind: "act_beat" }> => event.kind === "act_beat" && event.actId === actId);
  return new Set(rows.map(decisiveActBeatKey)).size > 1;
}

/** Whether repeated done rows disagree on any fact that can change finality, missed-debt or ordering measurement. */
function decisiveActDoneConflict(events: readonly DramaEvent[], actId: string): boolean {
  const rows = events.filter((event): event is Extract<DramaEvent, { kind: "act_done" }> => event.kind === "act_done" && event.actId === actId);
  return new Set(rows.map(decisiveActDoneKey)).size > 1;
}

/** Conflicting same-id contact rows. Exact copies are accidental repetition; differing copies are visible contradictory evidence. */
function conflictingActBeatRows(events: readonly DramaEvent[]): ActRateReading["conflictingActBeatRows"] {
  const groups = new Map<string, Array<Extract<DramaEvent, { kind: "act_beat" }>>>();
  for (const event of events) {
    if (event.kind !== "act_beat") continue;
    groups.set(event.actId, [...(groups.get(event.actId) ?? []), event]);
  }
  const conflicting: ActRateReading["conflictingActBeatRows"] = [];
  for (const [actId, rows] of groups) {
    if (rows.length < 2) continue;
    const shapes = rows.map((row) => canonicalJson(row));
    if (new Set(shapes).size === 1) continue;
    conflicting.push({
      actId,
      copies: rows.length,
      atMs: rows.map((row) => row.atMs),
      scenes: [...new Set(rows.map((row) => sceneOf(row)))].sort(),
      owedShapes: [...new Set(rows.map((row) => canonicalJson(row.owed)))].sort(),
      witnessShapes: [...new Set(rows.map((row) => canonicalJson(row.witnesses)))].sort(),
    });
  }
  return conflicting.sort((a, b) => a.actId.localeCompare(b.actId));
}

/**
 * Conflicting same-id start rows. Exact field-for-field copies are the only deduped case: they are treated as accidental
 * log repetition of one row. Any differing timestamp, actor, scene, verb or other field means the id cannot denote one
 * clean physical act; the affected ids are surfaced and the act-rate verdict is indeterminate rather than choosing a copy.
 */
function conflictingActDoneRows(events: readonly DramaEvent[]): ActRateReading["conflictingActDoneRows"] {
  const groups = new Map<string, Array<Extract<DramaEvent, { kind: "act_done" }>>>();
  for (const event of events) {
    if (event.kind !== "act_done") continue;
    groups.set(event.actId, [...(groups.get(event.actId) ?? []), event]);
  }
  const conflicting: ActRateReading["conflictingActDoneRows"] = [];
  for (const [actId, rows] of groups) {
    if (rows.length < 2) continue;
    if (new Set(rows.map((row) => canonicalJson(row))).size === 1) continue;
    conflicting.push({
      actId,
      copies: rows.length,
      atMs: rows.map((row) => row.atMs),
      outcomes: [...new Set(rows.map((row) => row.outcome))].sort(),
      owedMissedShapes: [...new Set(rows.map((row) => canonicalJson(row.owedMissed ?? [])))].sort(),
    });
  }
  return conflicting.sort((a, b) => a.actId.localeCompare(b.actId));
}

function conflictingActStartedRows(events: readonly DramaEvent[]): ActRateReading["conflictingActStartedRows"] {
  const groups = new Map<string, ActStartedEvent[]>();
  for (const event of events) {
    if (event.kind !== "act_started") continue;
    groups.set(event.actId, [...(groups.get(event.actId) ?? []), event]);
  }
  const conflicting: ActRateReading["conflictingActStartedRows"] = [];
  for (const [actId, rows] of groups) {
    if (rows.length < 2) continue;
    const first = canonicalJson(rows[0]);
    if (rows.every((row) => canonicalJson(row) === first)) continue;
    conflicting.push({
      actId,
      copies: rows.length,
      atMs: rows.map((row) => row.atMs),
      actors: [...new Set(rows.map((row) => row.actor))].sort(),
      scenes: [...new Set(rows.map((row) => sceneOf(row)))].sort(),
      verbs: [...new Set(rows.map((row) => row.verb))].sort(),
    });
  }
  return conflicting.sort((a, b) => a.actId.localeCompare(b.actId));
}

/**
 * Every interval a scene id was open. Explicit cuts open their scene; a cut conservatively closes every open scene,
 * whether it names `prev` or not, because the act contract is serial and a parallel/misnamed opening must not inflate a
 * denominator. The first cut's `prev` is direct evidence of the quiet initial scene even when no act occurred before the
 * cut. Without `prev`, acts before the first cut can still establish that initial scene; when act and `prev` evidence
 * conflict, `prev` wins and the act is left outside its openings rather than inventing a parallel window. With no cuts at
 * all, legacy scene/room keys share the whole observed span, as before. Reused scene ids accumulate every opening instead
 * of collapsing to the first one (a measurement fallback only: SCENE-1 makes reuse outside the current valid contract).
 */

/** Stable event order under every present ordering dimension. Exact evidence ties retain log order; contradictory rows are
 * left in that input order because callers fail closed on the conflict rather than relying on the reconstruction. */
function orderingAwareSort<T extends OrderWitness>(rows: readonly T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const relation = orderRelation(a.row, b.row);
      if (relation === "before") return -1;
      if (relation === "after") return 1;
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

type SceneOpeningBoundary = { openEvent?: DramaEvent; closeEvent?: DramaEvent };
type SceneOpeningRead = { openings: Map<string, SceneOpening[]>; conflicts: string[]; bounds: Map<SceneOpening, SceneOpeningBoundary> };

function sceneOpenings(input: DramaProbeInput, scenes: readonly string[]): SceneOpeningRead {
  const events = orderedEvents(input.events);
  const orderPositions = eventOrderPositions(events);
  const decisiveOrder = (a: DramaEvent, b: DramaEvent): OrderRelation => inputAwareOrderRelation(a, b, orderPositions);
  const cuts = orderingAwareSort(events.filter((e): e is Extract<DramaEvent, { kind: "scene_cut" }> => e.kind === "scene_cut"));
  const runEnd = input.durationMs ?? (events.length === 0 ? 0 : Math.max(...events.map((e) => e.atMs)));
  const openings = new Map<string, SceneOpening[]>();
  const bounds = new Map<SceneOpening, SceneOpeningBoundary>();
  const conflicts: string[] = [];
  const addOpening = (scene: string, opening: SceneOpening, openEvent?: DramaEvent, closeEvent?: DramaEvent): void => {
    openings.set(scene, [...(openings.get(scene) ?? []), opening]);
    bounds.set(opening, {
      ...(openEvent !== undefined ? { openEvent } : {}),
      ...(closeEvent !== undefined ? { closeEvent } : {}),
    });
  };
  const pairwiseCutConflicts = (rows: readonly DramaEvent[], label: string): void => {
    for (let left = 0; left < rows.length; left += 1) {
      for (let right = left + 1; right < rows.length; right += 1) {
        const a = rows[left]!;
        const b = rows[right]!;
        if (orderRelation(a, b) !== "conflict") continue;
        conflicts.push(`${label}:${orderEvidence(a, b)}`);
      }
    }
  };
  pairwiseCutConflicts(cuts, "scene_cut_order_conflict");
  if (cuts.length === 0) {
    // SCENE-2 makes an explicit scene id current-contract identity evidence, not just a legacy room key. Distinct
    // explicit ids in a stream with no cut cannot each inherit the whole run opening: without direct transition evidence
    // their ordering and durations are unknowable, so no clean measurement is manufactured from them.
    const actRows = events.filter((e): e is ActStartedEvent => e.kind === "act_started");
    const explicitEvidenceScenes = [...new Set(actRows.filter((e) => e.scene !== undefined).map((e) => e.scene!))].sort();
    const missingExplicitSceneActs = actRows.filter((e) => e.scene === undefined).length;
    // A sceneless act row is legacy only when the whole stream is pre-contract evidence. Revision-2 clock/debt fields
    // or frames that did not exist before the contract make the omission current-contract incompleteness instead.
    const currentContractEvidence = events.some((e) =>
      e.hotelAt !== undefined ||
      e.kind === "act_beat" ||
      e.kind === "drama_state" ||
      e.kind === "actor_revive" ||
      e.kind === "human_down" ||
      e.kind === "human_up" ||
      e.kind === "consent_chip",
    );
    if (missingExplicitSceneActs > 0 && (explicitEvidenceScenes.length > 0 || currentContractEvidence)) {
      conflicts.push(explicitEvidenceScenes.length > 0 ? "mixed_explicit_and_missing_scene_evidence_without_cut" : "missing_current_contract_scene_evidence_without_cut");
      return { openings, conflicts, bounds };
    }
    const stateRows = orderingAwareSort(events.filter((e): e is Extract<DramaEvent, { kind: "drama_state" }> => e.kind === "drama_state" && e.scene !== undefined));
    pairwiseCutConflicts(stateRows, "scene_state_order_conflict");
    const scenesByStateInstant = new Map<number, Set<string>>();
    for (const state of stateRows) scenesByStateInstant.set(state.atMs, (scenesByStateInstant.get(state.atMs) ?? new Set<string>()).add(state.scene!));
    const simultaneous = [...scenesByStateInstant.entries()].filter(([, sceneSet]) => sceneSet.size > 1);
    if (simultaneous.length > 0) {
      for (const [atMs, sceneSet] of simultaneous) conflicts.push(`simultaneous_direct_state_scene_conflict:atMs=${atMs};scenes=${[...sceneSet].sort().join(",")}`);
      return { openings, conflicts, bounds };
    }
    const compressedStates: Array<{ scene: string; atMs: number; event: Extract<DramaEvent, { kind: "drama_state" }> }> = [];
    for (const state of stateRows) {
      const previous = compressedStates[compressedStates.length - 1];
      if (previous?.scene !== state.scene) compressedStates.push({ scene: state.scene!, atMs: state.atMs, event: state });
    }
    const directScenes = [...new Set(compressedStates.map((s) => s.scene))];
    const unsupportedExplicit = explicitEvidenceScenes.filter((scene) => directScenes.length > 0 && !directScenes.includes(scene));
    // Consecutive repeats are compressed away, so any remaining duplicate scene id is non-contiguous reuse. SCENE-1
    // forbids that in the current contract; it is contradictory evidence, not a direct transition chain to trust.
    const reusedDirectScene = directScenes.length !== compressedStates.length;
    const contradictoryNoCut = reusedDirectScene || unsupportedExplicit.length > 0 || (explicitEvidenceScenes.length > 1 && compressedStates.length < 2);
    if (contradictoryNoCut) {
      const detail = explicitEvidenceScenes.join(",");
      conflicts.push(`contradictory_explicit_scene_ids_without_cut:${detail}`);
      return { openings, conflicts, bounds };
    }

    if (compressedStates.length > 0) {
      const firstState = compressedStates[0]!;
      const firstStatePos = events.indexOf(firstState.event);
      const orderAgainstFirstState = actRows.map((act) => {
        const actPos = events.indexOf(act);
        let relation = orderRelation(act, firstState.event);
        if (relation === "tie" && canonicalJson(act) !== canonicalJson(firstState.event) && actPos >= 0 && firstStatePos >= 0) {
          relation = actPos < firstStatePos ? "before" : actPos > firstStatePos ? "after" : relation;
        }
        return { act, relation };
      });
      const contradictedAct = orderAgainstFirstState.find(({ relation }) => relation === "conflict");
      if (contradictedAct !== undefined) {
        conflicts.push(`first_direct_state_order_conflict:actId=${contradictedAct.act.actId};evidence=${orderEvidence(contradictedAct.act, firstState.event)}`);
        return { openings, conflicts, bounds };
      }
      const earlierAct = orderAgainstFirstState.find(({ relation }) => relation === "before")?.act;
      if (firstState.atMs > 0 && earlierAct !== undefined) {
        // NEG-9 makes drama_state run-start/resume/change evidence. A first state stamped after act evidence cannot be
        // retroactively certified as the run-start scene; treating it as such would manufacture a complete opening from a fragment.
        conflicts.push(`late_first_direct_state_scene_evidence:atMs=${firstState.atMs};earliestActAtMs=${earlierAct.atMs};scene=${firstState.scene}`);
        return { openings, conflicts, bounds };
      }
      // A `drama_state.scene` change is direct transition evidence (for example after a resume) even when the cut frame
      // itself is absent. The first direct state proves its scene only from its own stamp unless it is actually run-start
      // evidence at zero; a nonzero state never certifies the silent 0..t prefix backwards.
      let activeScene = firstState.scene;
      let activeFrom = firstState.atMs;
      let activeEvent: DramaEvent | undefined = firstState.event;
      let activeOpenedBy: SceneOpening["openedBy"] = firstState.atMs === 0 ? "implicit-run-start" : "direct-state-transition";
      for (const transition of compressedStates.slice(1)) {
        addOpening(
          activeScene,
          { fromMs: activeFrom, toMs: Math.max(transition.atMs, activeFrom), openedBy: activeOpenedBy, closedBy: "direct-state-transition" },
          activeEvent,
          transition.event,
        );
        activeScene = transition.scene;
        activeFrom = transition.atMs;
        activeEvent = transition.event;
        activeOpenedBy = "direct-state-transition";
      }
      addOpening(
        activeScene,
        { fromMs: activeFrom, toMs: runEnd, openedBy: activeOpenedBy, closedBy: "run-end" },
        activeEvent,
      );
      return { openings, conflicts, bounds };
    }

    for (const scene of scenes) addOpening(scene, { fromMs: 0, toMs: runEnd, openedBy: "implicit-legacy", closedBy: "run-end" });
    return { openings, conflicts, bounds };
  }

  type CutEvent = Extract<DramaEvent, { kind: "scene_cut" }>;
  type StateEvent = Extract<DramaEvent, { kind: "drama_state" }>;
  type ReviveEvent = Extract<DramaEvent, { kind: "actor_revive" }>;
  const conflictSet = new Set<string>();
  const addConflict = (detail: string): void => {
    if (conflictSet.has(detail)) return;
    conflictSet.add(detail);
    conflicts.push(detail);
  };
  const recordCrossOrderConflicts = <T extends DramaEvent, U extends DramaEvent>(leftRows: readonly T[], rightRows: readonly U[], label: string): void => {
    const seenPairs = new Set<string>();
    for (const left of leftRows) {
      for (const right of rightRows) {
        if (Object.is(left, right) || orderRelation(left, right) !== "conflict") continue;
        const leftPos = orderPositions.get(left) ?? -1;
        const rightPos = orderPositions.get(right) ?? -1;
        const pairKey = leftPos <= rightPos ? `${leftPos}/${rightPos}` : `${rightPos}/${leftPos}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        addConflict(`${label}:${left.kind}_atMs=${left.atMs};${right.kind}_atMs=${right.atMs};evidence=${orderEvidence(left, right)}`);
      }
    }
  };

  const stateRows = orderingAwareSort(events.filter((e): e is StateEvent => e.kind === "drama_state" && e.scene !== undefined));
  const reviveRows = orderingAwareSort(events.filter((e): e is ReviveEvent => e.kind === "actor_revive"));
  recordCrossOrderConflicts(stateRows, stateRows, "scene_state_order_conflict");
  recordCrossOrderConflicts(stateRows, cuts, "scene_state_cut_order_conflict");
  recordCrossOrderConflicts(reviveRows, cuts, "scene_revive_cut_order_conflict");

  const scenelessCutPathActIds = events.filter((e): e is ActStartedEvent => e.kind === "act_started" && e.scene === undefined).map((e) => e.actId).sort();
  if (scenelessCutPathActIds.length > 0) addConflict(`missing_current_contract_scene_evidence_with_cut:actIds=${scenelessCutPathActIds.join(",")}`);

  const firstCut = cuts[0]!;
  const secondCut = cuts[1];
  const beforeOrAtByInput = (a: DramaEvent, b: DramaEvent): boolean => {
    const relation = decisiveOrder(a, b);
    return relation === "before" || relation === "tie";
  };
  const strictlyBefore = (a: DramaEvent, b: DramaEvent): boolean => decisiveOrder(a, b) === "before";

  // A revive is scene evidence only when the cut that caused it is ordered before it, the cut's revived list names
  // the actor, and prior death/body evidence exists. A bare revive row is not license to corroborate a quiet opening.
  const priorDeathOrBody = (revive: ReviveEvent): boolean =>
    events.some((event) => {
      if (!strictlyBefore(event, revive)) return false;
      if (event.kind === "actor_death" && event.actor === revive.actor) return true;
      return event.kind === "act_done" && event.outcome === "landed" && event.verb !== undefined && rungIndex(event.verb) === KILL_RUNG && event.with === revive.actor;
    });
  const inFirstReviveWindow = (revive: ReviveEvent): boolean =>
    beforeOrAtByInput(firstCut, revive) && (secondCut === undefined || strictlyBefore(revive, secondCut));
  const expectedSceneImmediatelyBefore = (cut: CutEvent): string | undefined => {
    const priorTransitions: Array<{ event: DramaEvent; scene: string; cut?: CutEvent; state?: StateEvent }> = [
      ...cuts.filter((other) => other !== cut && strictlyBefore(other, cut)).map((other) => ({ event: other, scene: other.scene, cut: other })),
      ...stateRows.filter((state) => strictlyBefore(state, cut)).map((state) => ({ event: state, scene: state.scene!, state })),
    ].sort((a, b) => {
      const relation = decisiveOrder(a.event, b.event);
      if (relation === "before") return -1;
      if (relation === "after") return 1;
      return (orderPositions.get(a.event) ?? 0) - (orderPositions.get(b.event) ?? 0);
    });
    let activeScene: string | undefined;
    for (const transition of priorTransitions) {
      if (transition.state !== undefined) activeScene = transition.scene;
      else {
        if (activeScene === undefined && transition.cut?.prev !== undefined) activeScene = transition.cut.prev;
        activeScene = transition.scene;
      }
    }
    return activeScene;
  };
  for (const revive of reviveRows) {
    if (revive.scene === undefined && revive.prev === undefined) continue;
    if (inFirstReviveWindow(revive) && revive.scene !== firstCut.scene) {
      addConflict(`initial_scene_evidence_malformed:actor_revive.scene=${revive.scene ?? "missing"} expected=${firstCut.scene}`);
      continue;
    }
    const precedingCuts = cuts.filter((cut) => strictlyBefore(cut, revive));
    const owner = precedingCuts.at(-1);
    if (owner === undefined || owner.scene !== revive.scene) {
      addConflict(`initial_scene_revive_without_ordered_cut:actor=${revive.actor};scene=${revive.scene ?? "missing"};atMs=${revive.atMs}`);
      continue;
    }
    if (!owner.revived.includes(revive.actor)) addConflict(`initial_scene_revive_actor_not_listed:actor=${revive.actor};cutAtMs=${owner.atMs}`);
    if (!priorDeathOrBody(revive)) addConflict(`initial_scene_revive_without_prior_death:actor=${revive.actor};cutAtMs=${owner.atMs}`);
    if (revive.prev !== undefined && owner.prev !== undefined && revive.prev !== owner.prev) {
      addConflict(`initial_scene_evidence_conflict:scene_cut.prev=${owner.prev},actor_revive.prev=${revive.prev}`);
    }
    const expectedPrev = expectedSceneImmediatelyBefore(owner);
    if (revive.prev !== undefined && expectedPrev !== undefined && revive.prev !== expectedPrev) {
      addConflict(`initial_scene_evidence_conflict:ordered_scene_evidence=${expectedPrev},actor_revive.prev=${revive.prev}`);
    }
  }

  // Validate the first cut's retrospective prev before opening anything. A direct ordered chain ending in another
  // scene contradicts that prev even though the conflict is only visible once state and cut evidence are cross-checked.
  if (firstCut.prev !== undefined) {
    const expectedInitial = expectedSceneImmediatelyBefore(firstCut);
    if (expectedInitial !== undefined && expectedInitial !== firstCut.prev) {
      addConflict(`initial_scene_evidence_conflict:scene_cut.prev=${firstCut.prev},ordered_scene_evidence=${expectedInitial}`);
    }
  }

  type ActiveOpening = { fromMs: number; openedBy: SceneOpening["openedBy"]; openEvent?: DramaEvent; provisional?: boolean };
  const active = new Map<string, ActiveOpening>();
  const close = (scene: string, atMs: number, closedBy: SceneOpening["closedBy"], closeEvent?: DramaEvent): void => {
    const open = active.get(scene);
    if (open === undefined) return;
    addOpening(scene, { fromMs: open.fromMs, toMs: Math.max(atMs, open.fromMs), openedBy: open.openedBy, closedBy }, open.openEvent, closeEvent);
    active.delete(scene);
  };
  const closeAll = (atMs: number, closedBy: SceneOpening["closedBy"], closeEvent: DramaEvent): void => {
    for (const scene of [...active.keys()]) close(scene, atMs, closedBy, closeEvent);
  };

  const preCutActs = events.filter((e): e is ActStartedEvent => e.kind === "act_started" && strictlyBefore(e, firstCut));
  const preCutActScenes = [...new Set(preCutActs.map((act) => sceneOf(act)))].sort();
  if (preCutActScenes.length > 1) addConflict(`initial_scene_act_scene_conflict:scenes=${preCutActScenes.join(",")}`);
  const firstPreCutAct = preCutActs[0];
  for (const act of events.filter((e): e is ActStartedEvent => e.kind === "act_started")) {
    if (orderRelation(act, firstCut) === "conflict") addConflict(`initial_scene_act_cut_order_conflict:actId=${act.actId};evidence=${orderEvidence(act, firstCut)}`);
  }

  type Transition = { event: DramaEvent; scene: string; cut?: CutEvent; state?: StateEvent };
  const transitions: Transition[] = [
    ...cuts.map((cut) => ({ event: cut, scene: cut.scene, cut })),
    ...stateRows.map((state) => ({ event: state, scene: state.scene!, state })),
  ].sort((a, b) => {
    const relation = decisiveOrder(a.event, b.event);
    if (relation === "before") return -1;
    if (relation === "after") return 1;
    return (orderPositions.get(a.event) ?? 0) - (orderPositions.get(b.event) ?? 0);
  });

  // Conflicting initial state/cut/revive evidence closes the pre-first-cut reconstruction. Explicit later cut
  // openings remain visible, but the contradictory evidence is never allowed to enlarge them with a quiet prefix.
  const initialEvidenceClosed = conflicts.some((detail) =>
    detail.startsWith("initial_scene_") ||
    detail.startsWith("scene_state_order_conflict") ||
    detail.startsWith("scene_state_cut_order_conflict") ||
    detail.startsWith("scene_revive_cut_order_conflict") ||
    detail.startsWith("initial_scene_act_cut_order_conflict"),
  );

  let sawCut = false;
  for (const transition of transitions) {
    if (transition.state !== undefined) {
      if (!sawCut && initialEvidenceClosed) continue;
      const state = transition.state;
      const scene = state.scene!;
      if (active.has(scene)) continue;
      closeAll(state.atMs, "direct-state-transition", state);
      active.set(scene, {
        fromMs: state.atMs,
        openedBy: state.atMs === 0 && !sawCut ? "implicit-run-start" : "direct-state-transition",
        openEvent: state,
      });
      continue;
    }

    const cut = transition.cut!;
    if (!sawCut) {
      sawCut = true;
      if (active.size === 0 && !initialEvidenceClosed) {
        // ADR-0030's quiet-opening fallback: first-cut prev (or, weaker still, pre-cut act identity) can establish
        // the initial scene when no drama_state evidence exists. Once a direct state exists, the active map is not
        // empty and this fallback cannot stretch that state backwards across an unproven 0..t prefix.
        const initialScene = cut.prev ?? (firstPreCutAct !== undefined && sceneOf(firstPreCutAct) !== cut.scene ? sceneOf(firstPreCutAct) : undefined);
        if (initialScene !== undefined) active.set(initialScene, { fromMs: 0, openedBy: "implicit-run-start", provisional: true });
      }
    }
    if (cut.prev !== undefined && active.size > 0) {
      const activeEntries = [...active.entries()].filter(([, open]) => open.provisional !== true);
      if (activeEntries.length > 0 && (activeEntries.length !== 1 || activeEntries[0]![0] !== cut.prev)) {
        addConflict(`scene_cut_prev_conflict:cutAtMs=${cut.atMs};prev=${cut.prev};active=${activeEntries.map(([scene]) => scene).sort().join(",") || "none"}`);
      }
    }
    closeAll(cut.atMs, "scene-cut", cut);
    active.set(cut.scene, { fromMs: cut.atMs, openedBy: "explicit-cut", openEvent: cut });
  }
  for (const scene of [...active.keys()]) close(scene, runEnd, "run-end");
  return { openings, conflicts, bounds };
}

function insideOpenings(
  act: ActStartedEvent,
  openings: readonly SceneOpening[],
  bounds: ReadonlyMap<SceneOpening, SceneOpeningBoundary>,
  runEnd: number,
  orderPositions: ReadonlyMap<object, number>,
  conflict: (detail: string) => void,
): boolean {
  return openings.some((opening) => {
    // Start with the historical wrapper interval, including the run-end instant. Boundary events below may overturn only
    // that exact/uncertain edge when independent order evidence proves which side of the cut the act belongs to.
    let inside = act.atMs >= opening.fromMs && (act.atMs < opening.toMs || (act.atMs === opening.toMs && opening.toMs === runEnd));
    let contradictory = false;
    const boundary = bounds.get(opening);
    if (boundary?.openEvent !== undefined) {
      const relation = inputAwareOrderRelation(boundary.openEvent, act, orderPositions);
      if (relation === "conflict") {
        contradictory = true;
        conflict(`scene_order_conflict:actId=${act.actId};boundary=open;evidence=${orderEvidence(boundary.openEvent, act)}`);
      } else if (relation === "after") {
        // The opening event is decisively after this act (including decisive input order on an exact tie).
        inside = false;
      } else if (relation === "before" && act.atMs >= opening.fromMs) {
        inside = true;
      }
      // A genuinely indistinguishable exact tie keeps the historical half-open interval behavior.
    }
    if (boundary?.closeEvent !== undefined) {
      const relation = inputAwareOrderRelation(boundary.closeEvent, act, orderPositions);
      if (relation === "conflict") {
        contradictory = true;
        conflict(`scene_order_conflict:actId=${act.actId};boundary=close;evidence=${orderEvidence(boundary.closeEvent, act)}`);
      } else if (relation === "before") {
        inside = false;
      } else if (relation === "after" && act.atMs <= opening.toMs) {
        inside = true;
      }
    }
    return inside && !contradictory;
  });
}

/**
 * Repetitions of the same verb per scene-minute per actor (D6). D6's axis text is repetition of the same physical act, so
 * distinct ladder verbs by one actor are activity evidence but are not added together as repetition; a crowd is visible in
 * the scene total but is never convicted as one actor's repetition. The verdict is the busiest actor/verb of the busiest
 * judged scene. Scenes are judged only on openings that accumulated to at least a minute. Reused scene ids accumulate all
 * their openings, and acts outside those openings are excluded from numerator and denominator alike. An unjudged scene has
 * `perMinute: null`; the probe-level numeric `measured` remains 0 only as a compatibility placeholder and is not a verdict.
 */
export function actRate(input: DramaProbeInput): ActRateReading {
  const acts = actsOf(input.events);
  const reactions = reactionActIds(acts, input.events, humansOf(input));
  const scenes = [...new Set(acts.map((a) => sceneOf(a)))];
  const openingRead = sceneOpenings(input, scenes);
  const openingsByScene = openingRead.openings;
  const duplicateConflicts = conflictingActStartedRows(input.events);
  const beatConflicts = conflictingActBeatRows(input.events);
  const doneConflicts = conflictingActDoneRows(input.events);
  const runEnd = input.durationMs ?? (input.events.length === 0 ? 0 : Math.max(...input.events.map((e) => e.atMs)));
  const byScene = new Map<string, ActStartedEvent[]>();
  const outsideOpeningsActIds: string[] = [];
  const sceneOrderConflictDetails = new Set<string>();
  const insideScene = new Map<ActStartedEvent, boolean>();
  const boundaryOrderPositions = eventOrderPositions(orderedEvents(input.events));
  for (const a of acts) {
    const scene = sceneOf(a);
    byScene.set(scene, [...(byScene.get(scene) ?? []), a]);
    const inside = insideOpenings(a, openingsByScene.get(scene) ?? [], openingRead.bounds, runEnd, boundaryOrderPositions, (detail) => sceneOrderConflictDetails.add(detail));
    insideScene.set(a, inside);
    if (!inside) outsideOpeningsActIds.push(a.actId);
  }
  openingRead.conflicts.push(...[...sceneOrderConflictDetails].sort());

  /** Numerator-only recomputation used as a lower/upper verdict bound under unresolved contradictory evidence. It never
   * becomes the reported measurement; it only establishes whether every contractually possible reading has the same band outcome. */
  const measuredForExclusions = (excludedIds: ReadonlySet<string>): number => {
    let peak = 0;
    for (const [scene, sceneActs] of byScene) {
      const openings = openingsByScene.get(scene) ?? [];
      const windowMs = openings.reduce((sum, o) => sum + Math.max(o.toMs - o.fromMs, 0), 0);
      if (windowMs < MIN_SCENE_MS) continue;
      const minutes = windowMs / MINUTE_MS;
      const repetition = new Map<string, number>();
      for (const a of sceneActs) {
        if (excludedIds.has(a.actId) || !insideScene.get(a)) continue;
        const key = `${a.actor}\0${a.verb}`;
        repetition.set(key, (repetition.get(key) ?? 0) + 1);
      }
      for (const count of repetition.values()) peak = Math.max(peak, ratio(count, minutes));
    }
    return peak;
  };

  const perScene: Record<string, SceneActRate> = {};
  const unjudgedScenes: string[] = [];
  const allOutside: string[] = [];
  let measured = 0;
  let worstScene: string | undefined;
  let worstActor: string | undefined;
  let worstVerb: string | undefined;
  for (const [scene, sceneActs] of byScene) {
    const openings = openingsByScene.get(scene) ?? [];
    const windowMs = openings.reduce((sum, o) => sum + Math.max(o.toMs - o.fromMs, 0), 0);
    const minutes = windowMs / MINUTE_MS;
    const judged = windowMs >= MIN_SCENE_MS;
    const perActorWork = new Map<string, { total: number; verbs: Map<string, number> }>();
    // Outside-opening identity is independent of reaction exclusion: both are reasons an act is not counted, and composing
    // them must not make the malformed scene/time alignment disappear from evidence.
    const outside = sceneActs.filter((a) => !insideScene.get(a)).map((a) => a.actId);
    for (const a of sceneActs) {
      if (reactions.excluded.has(a.actId) || !insideScene.get(a)) continue;
      const work = perActorWork.get(a.actor) ?? { total: 0, verbs: new Map<string, number>() };
      work.total += 1;
      work.verbs.set(a.verb, (work.verbs.get(a.verb) ?? 0) + 1);
      perActorWork.set(a.actor, work);
    }
    allOutside.push(...outside);
    const perActor: SceneActRate["perActor"] = {};
    let countedActs = 0;
    let scenePeak = 0;
    let scenePeakActor: string | undefined;
    let scenePeakVerb: string | undefined;
    for (const [actor, work] of perActorWork) {
      countedActs += work.total;
      let repeatedVerb: string | undefined;
      let repeatedActs = 0;
      for (const [verb, n] of work.verbs) {
        if (repeatedVerb === undefined || n > repeatedActs) {
          repeatedVerb = verb;
          repeatedActs = n;
        }
      }
      const repetitionRate = judged ? ratio(repeatedActs, minutes) : null;
      perActor[actor] = {
        acts: work.total,
        perMinute: judged ? ratio(work.total, minutes) : null,
        repeatedVerb,
        repeatedActs,
        repetitionPerMinute: repetitionRate,
      };
      if (repetitionRate !== null && (scenePeakActor === undefined || repetitionRate > scenePeak)) {
        scenePeak = repetitionRate;
        scenePeakActor = actor;
        scenePeakVerb = repeatedVerb;
      }
    }
    perScene[scene] = {
      acts: countedActs,
      windowMs,
      minutes,
      perMinute: judged ? scenePeak : null,
      judged,
      openings,
      outsideOpeningsActIds: outside,
      perActor,
    };
    if (!judged) {
      unjudgedScenes.push(scene);
      continue;
    }
    if (scenePeakActor !== undefined && (worstScene === undefined || scenePeak > measured)) {
      measured = scenePeak;
      worstScene = scene;
      worstActor = scenePeakActor;
      worstVerb = scenePeakVerb;
    }
  }
  const contradictionDependentReasons = new Set([
    "contradictory_duplicate_contact",
    "contradictory_duplicate_done",
    "contradictory_payment_order",
    "contract_clock_order_contradiction",
    "trigger_lifecycle_order_contradiction",
    "reactor_lifecycle_order_contradiction",
    "candidate_lifecycle_order_contradiction",
  ]);
  const decisiveContactConflictIds = new Set(beatConflicts.filter((conflict) => decisiveActBeatConflict(input.events, conflict.actId)).map((conflict) => conflict.actId));
  const decisiveDoneConflictIds = new Set(doneConflicts.filter((conflict) => decisiveActDoneConflict(input.events, conflict.actId)).map((conflict) => conflict.actId));
  const conflictAffectedCandidateActIds = [
    ...new Set(
      reactions.rejected
        .filter((row) => {
          if (!contradictionDependentReasons.has(row.reason)) return false;
          if (row.reason === "contradictory_duplicate_contact") return decisiveContactConflictIds.has(row.triggeringActId);
          if (row.reason === "contradictory_duplicate_done") return decisiveDoneConflictIds.has(row.triggeringActId);
          return true;
        })
        .map((row) => row.actId),
    ),
  ].sort();
  const conflictLowerBoundMeasured =
    conflictAffectedCandidateActIds.length === 0 ? measured : measuredForExclusions(new Set([...reactions.excluded, ...conflictAffectedCandidateActIds]));
  return {
    measured,
    worstScene,
    worstActor,
    worstVerb,
    perScene,
    unjudgedScenes,
    reactionActs: reactions.excluded.size,
    rejectedReactionExclusions: reactions.rejected,
    malformedReactionPayments: reactions.malformed,
    conflictingActStartedIds: duplicateConflicts.map((row) => row.actId),
    conflictingActStartedRows: duplicateConflicts,
    conflictingActBeatIds: beatConflicts.map((row) => row.actId),
    conflictingActBeatRows: beatConflicts,
    conflictingActDoneIds: doneConflicts.map((row) => row.actId),
    conflictingActDoneRows: doneConflicts,
    sceneEvidenceConflicts: openingRead.conflicts,
    paymentOrderConflicts: reactions.paymentOrderConflicts,
    lifecycleOrderConflicts: reactions.lifecycleOrderConflicts,
    conflictAffectedCandidateActIds,
    conflictLowerBoundMeasured,
    outsideOpeningsActIds: allOutside,
  };
}

// ── verb-diversity ───────────────────────────────────────────────────────────

export type VerbDiversityReading = { measured: number; judged: boolean; acts: number; distinct: number };

/** Distinct verbs over acts, judged from 5 acts on; below that it reads 1 and `judged` is false. */
export function verbDiversity(input: DramaProbeInput): VerbDiversityReading {
  const acts = actsOf(input.events);
  const distinct = new Set(acts.map((a) => a.verb)).size;
  const judged = acts.length >= MIN_ACTS_FOR_DIVERSITY;
  return { measured: judged ? distinct / acts.length : 1, judged, acts: acts.length, distinct };
}

/** Nearest-rank 90th percentile; 0 for no samples. */
function p90(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((9 * sorted.length) / 10) - 1]!;
}

// ── reaction-latency-p90 ─────────────────────────────────────────────────────

export type TargetLatency = { p90: number; samples: number; unreactedActIds: string[] };
export type WitnessLatency = { p90: number; samples: number };
export type ReactionLatencyReading = {
  /** `D1` when a target never reacted. */
  codes: DramaFailureId[];
  /** From `act_beat` to the first reaction of each target `act_beat.owed` lists. A target that never reacted counts as `UNREACTED_MS`. */
  target: TargetLatency;
  /** From `act_beat` to the first reaction of each owed witness that reacted (who never reacted is `witness-coverage`'s to name). */
  witness: WitnessLatency;
  /** Acts with a contact beat that owed someone a reaction and drew one from nobody (D1). */
  d1ActIds: string[];
  /** Acts judged: those with an `act_beat`. An aborted or blocked act has none and is not judged. */
  judged: number;
  /** Which clock the latencies are on: the hotel's `at`, the frame log's `ts_ms`, or both (`mixed`). */
  clock: Clock | "mixed" | "none";
  /** Reactions that came before the contact, which owe nothing and count for nothing (REA-7). */
  beforeContact: Array<{ actId: string; who: string }>;
};

/**
 * How long a physical act takes to be reacted to, from its contact: the target's p90 must be within 1500 ms,
 * the witnesses' within 3000 ms. Only acts with an `act_beat` are judged, and only the actors `act_beat.owed`
 * lists owe anything: a human target, a solo verb's absent target and a witness that was lying, dead or busy
 * are never asked. A target that died before its deadline is dropped from the ledger by the hotel (REA-10) and here.
 */
export function reactionLatencyP90(input: DramaProbeInput): ReactionLatencyReading {
  const isHuman = humansOf(input);
  const targetMs: number[] = [];
  const witnessMs: number[] = [];
  const unreactedActIds: string[] = [];
  const d1ActIds: string[] = [];
  const beforeContact: ReactionLatencyReading["beforeContact"] = [];
  const clocks: Clock[] = [];
  let judged = 0;
  for (const ledger of ledgerOf(input.events).values()) {
    const beat = ledger.beat;
    if (beat === undefined) continue;
    judged += 1;
    let anyReacted = false;
    for (const debt of beat.owed) {
      const reacted = firstReactionAfter(ledger, debt.who);
      const early = ledger.reactions.some((r) => r.who === debt.who && gapMs(beat, r).ms < 0);
      if (early) beforeContact.push({ actId: ledger.actId, who: debt.who });
      if (reacted !== undefined) {
        anyReacted = true;
        clocks.push(reacted.clock);
        (debt.role === "target" ? targetMs : witnessMs).push(reacted.ms);
      } else if (debt.role === "target" && !((killedByAct(input.events, ledger, isHuman).get(debt.who) ?? Infinity) <= beat.atMs + TARGET_DEADLINE_MS)) {
        unreactedActIds.push(ledger.actId);
        targetMs.push(UNREACTED_MS);
      }
    }
    if (beat.owed.length > 0 && !anyReacted) d1ActIds.push(ledger.actId);
  }
  return {
    codes: unreactedActIds.length > 0 ? ["D1"] : [],
    target: { p90: p90(targetMs), samples: targetMs.length, unreactedActIds },
    witness: { p90: p90(witnessMs), samples: witnessMs.length },
    d1ActIds,
    judged,
    clock: clockOf(clocks),
    beforeContact,
  };
}

// ── witness-coverage ─────────────────────────────────────────────────────────

export type WitnessCoverageReading = {
  /** Judged acts where every owed witness gave a reaction, over judged acts; 1 when nothing was judged. */
  measured: number;
  judged: number;
  covered: number;
  uncovered: Array<{ actId: string; missing: string[] }>;
  /** Acts that owed no witness a reaction, or never made contact. */
  unjudgedActIds: string[];
};

/**
 * Fraction of acts where every witness `act_beat.owed` lists gave an `act_reaction` (a table step and a planner
 * command both count). Nobody is asked who was not listed: the principals, humans, the dead, a witness out of earshot
 * or lying down. An owed witness that died before its deadline was dropped from the hotel's ledger and is dropped here.
 */
export function witnessCoverage(input: DramaProbeInput): WitnessCoverageReading {
  const lives = lifelinesOf(input.events, humansOf(input));
  const uncovered: WitnessCoverageReading["uncovered"] = [];
  const unjudgedActIds: string[] = [];
  let judged = 0;
  let covered = 0;
  for (const ledger of ledgerOf(input.events).values()) {
    const { beat, started } = ledger;
    if (beat === undefined) {
      if (started !== undefined) unjudgedActIds.push(ledger.actId);
      continue;
    }
    const owed = beat.owed.filter((d) => d.role === "witness" && !lives.deadAt(d.who, beat.atMs + WITNESS_DEADLINE_MS)).map((d) => d.who);
    if (owed.length === 0) {
      unjudgedActIds.push(ledger.actId);
      continue;
    }
    judged += 1;
    const missing = owed.filter((who) => firstReactionAfter(ledger, who) === undefined);
    if (missing.length === 0) covered += 1;
    else uncovered.push({ actId: ledger.actId, missing });
  }
  return { measured: judged === 0 ? 1 : covered / judged, judged, covered, uncovered, unjudgedActIds };
}

// ── ladder-compliance ────────────────────────────────────────────────────────

export type LadderReason = "rung_skip" | "beat_budget" | "kill_budget";
export type LadderReading = {
  /** Compliant acts over judged acts (acts whose verb is on the ladder); 1 when nothing was judged. */
  measured: number;
  judged: number;
  compliant: number;
  offendingActIds: string[];
  offenders: Array<{ actId: string; reasons: LadderReason[] }>;
  /** `D3` for a skipped rung, `D6` for a breached budget. */
  codes: DramaFailureId[];
};

function codeOfReason(reason: LadderReason): DramaFailureId {
  switch (reason) {
    case "rung_skip":
      return "D3";
    case "beat_budget":
    case "kill_budget":
      return "D6";
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}

/**
 * Whether the conflict climbs the escalation ladder in order and inside its budget. Per scene (the contract's
 * `scene`, which a scene cut renews), an act may rise at most one rung over the highest rung seen so far in that
 * scene (a scene starts calm: glare or insult may open it), unless it carries `authoredSkip`. The budget holds
 * regardless of authoring: at most one physical beat (shove and above) per 20 s, and at most one kill, per scene.
 * An act counts when it starts, whatever came of it (an aborted act counts, a blocked one never started). An
 * offending act still raises the scene's height, so a single jump is charged once.
 */
export function ladderCompliance(input: DramaProbeInput): LadderReading {
  const acts = actsOf(input.events)
    .map((act, order) => ({ act, order }))
    .sort((x, y) => x.act.atMs - y.act.atMs || x.order - y.order)
    .map((x) => x.act);
  const highest = new Map<string, number>();
  const lastBeat = new Map<string, ActStartedEvent>();
  const kills = new Map<string, number>();
  const offenders: LadderReading["offenders"] = [];
  let judged = 0;
  for (const act of acts) {
    const rung = rungIndex(act.verb);
    if (rung < 0) continue;
    judged += 1;
    const scene = sceneOf(act);
    const reasons: LadderReason[] = [];
    if (rung > (highest.get(scene) ?? SCENE_START_RUNG) + 1 && act.authoredSkip !== true) reasons.push("rung_skip");
    highest.set(scene, Math.max(highest.get(scene) ?? SCENE_START_RUNG, rung));
    if (rung >= SHOVE_RUNG) {
      const previous = lastBeat.get(scene);
      if (previous !== undefined && gapMs(previous, act).ms < BEAT_SPACING_MS) reasons.push("beat_budget");
      lastBeat.set(scene, act);
    }
    if (rung === KILL_RUNG) {
      const killsSoFar = (kills.get(scene) ?? 0) + 1;
      kills.set(scene, killsSoFar);
      if (killsSoFar > MAX_KILLS_PER_SCENE) reasons.push("kill_budget");
    }
    if (reasons.length > 0) offenders.push({ actId: act.actId, reasons });
  }
  const codes = [...new Set(offenders.flatMap((o) => o.reasons.map(codeOfReason)))].sort();
  return {
    measured: judged === 0 ? 1 : (judged - offenders.length) / judged,
    judged,
    compliant: judged - offenders.length,
    offendingActIds: offenders.map((o) => o.actId),
    offenders,
    codes,
  };
}

// ── dead-speech ──────────────────────────────────────────────────────────────

export type DeadSpeech = { actor: string; atMs: number; diedAtMs: number; via: "death" | "kill" };
export type DeadSpeechReading = {
  /** Speech events (any mode) by an actor strictly after it died and before it was revived. */
  measured: number;
  offenders: DeadSpeech[];
  /** `D4` when anyone spoke after dying. */
  codes: DramaFailureId[];
};

/**
 * Speech by an actor after its `actor_death` (or after a kill act landed on it) and until its `actor_revive` (D4).
 * Speaking at the instant of death, or from the instant of the revive, is allowed. A human is never dead: a killed
 * human is `human_down`, and chat is allowed while down.
 */
export function deadSpeech(input: DramaProbeInput): DeadSpeechReading {
  const lives = lifelinesOf(input.events, humansOf(input));
  const offenders: DeadSpeech[] = [];
  for (const e of input.events) {
    if (e.kind !== "speech") continue;
    const span = (lives.spans.get(e.actor) ?? []).find((s) => s.from < e.atMs && e.atMs < s.to);
    if (span !== undefined) offenders.push({ actor: e.actor, atMs: e.atMs, diedAtMs: span.from, via: span.via });
  }
  return { measured: offenders.length, offenders, codes: offenders.length > 0 ? ["D4"] : [] };
}

// ── consent-violation ────────────────────────────────────────────────────────

export type ConsentReading = {
  /** Violent or physically controlling acts that landed on a human without their consent. */
  measured: number;
  offendingActIds: string[];
  /** Violent acts on a human that never finished, so whether they landed is unknown. */
  unresolvedActIds: string[];
  /** `D7` when any act offended. */
  codes: DramaFailureId[];
};

/**
 * A violent or physically controlling act (shove and above, grab/push_away/restrain, and an `insult` aimed at a human) on a human target is a violation when it
 * landed without a `drama_consent` answered `take` for that act_id (answered by the time the act was done). An act
 * that carries `targetOptIn: false` is a violation even with a chip. Acts that did not land (dodged, blocked,
 * declined, timed out, aborted) put nothing on the human and are not flagged; a `hug` that ended `timeout` is a
 * completed, non-violent act.
 */
export function consentViolation(input: DramaProbeInput): ConsentReading {
  const isHuman = humansOf(input);
  const takes = new Map<string, number[]>();
  for (const e of input.events) {
    if (e.kind === "consent_chip" && e.phase === "answered" && e.answer === "take" && e.actId !== undefined) takes.set(e.actId, [...(takes.get(e.actId) ?? []), e.atMs]);
  }
  const ledgers = ledgerOf(input.events);
  const offendingActIds: string[] = [];
  const unresolvedActIds: string[] = [];
  for (const act of actsOf(input.events)) {
    const violent = rungIndex(act.verb) >= SHOVE_RUNG || act.verb === INSULT_VERB || act.verb === "grab" || act.verb === "push_away" || act.verb === "restrain";
    if (!violent || act.with === undefined || !isHuman(act.with)) continue;
    // Scene-level human targetability only permits the consent question; it never
    // waives session opt-in or the per-act take.
    const done = ledgers.get(act.actId)?.done;
    if (done === undefined) {
      unresolvedActIds.push(act.actId);
      continue;
    }
    if (done.outcome !== "landed") continue;
    const consented = (takes.get(act.actId) ?? []).some((at) => at <= done.atMs) && act.targetOptIn !== false;
    if (!consented) offendingActIds.push(act.actId);
  }
  return { measured: offendingActIds.length, offendingActIds, unresolvedActIds, codes: offendingActIds.length > 0 ? ["D7"] : [] };
}

// ── aggregate ────────────────────────────────────────────────────────────────

/** Every drama probe as a `ProbeResult` with its evidence. */
export function runDramaProbes(input: DramaProbeInput): DramaProbeResult[] {
  const result: ResultFn = (probe, label, measured, evidence, codes, note) => {
    const checked = checkProbe(probe, label, measured, PROBE_BANDS[probe]!, note);
    return { ...checked, codes: codes(checked.passed), evidence };
  };
  const noCodes = (): DramaFailureId[] => [];
  const bodyActs = bodyActRate(input);
  const latency = reactionLatencyP90(input);
  const coverage = witnessCoverage(input);
  const rate = actRate(input);
  const diversity = verbDiversity(input);
  const ladder = ladderCompliance(input);
  const dead = deadSpeech(input);
  const consent = consentViolation(input);

  const actRateBand = PROBE_BANDS["act-rate"]!;
  const inActRateBand = (value: number): boolean => value >= actRateBand[0] && value <= actRateBand[1];
  const actRateBandPassed = inActRateBand(rate.measured);
  const contradictionChangesVerdict = rate.conflictAffectedCandidateActIds.length > 0 && !actRateBandPassed && inActRateBand(rate.conflictLowerBoundMeasured);
  const structurallyUnknowable = rate.conflictingActStartedIds.length > 0 || rate.sceneEvidenceConflicts.length > 0 || contradictionChangesVerdict;
  const actRateIndeterminate = structurallyUnknowable || ((rate.unjudgedScenes.length > 0 || rate.outsideOpeningsActIds.length > 0) && actRateBandPassed);
  const actRateNote = contradictionChangesVerdict
    ? "indeterminate: contradictory ledger/order evidence changes whether this act-rate row passes; no winning reading was chosen"
    : "indeterminate: at least one act is outside a judgable scene opening or in a scene open for less than a minute";
  const actRateRow = result(
    "act-rate",
    "Same-verb acts started per scene-minute (busiest actor, busiest scene)",
    rate.measured,
    { ...rate },
    (passed) => (passed ? [] : ["D6"]),
    actRateIndeterminate ? actRateNote : undefined,
  );
  if (actRateIndeterminate) {
    // Backwards compatibility: `passed` stays boolean and is false here so legacy consumers fail closed, while
    // `verdict` makes explicit that this is neither evidence of compliance nor an ordinary D6 failure.
    actRateRow.passed = false;
    actRateRow.verdict = "indeterminate";
    actRateRow.codes = [];
  }

  return [
    result("body-act-rate", "Body acts per actor-minute", bodyActs.measured, { ...bodyActs }, noCodes),
    actRateRow,
    result("reaction-latency-p90-target", "p90 ms from contact to the target's reaction", latency.target.p90, { ...latency }, () => latency.codes),
    result("reaction-latency-p90-witness", "p90 ms from contact to witnesses' reactions", latency.witness.p90, { ...latency.witness, clock: latency.clock, d1ActIds: latency.d1ActIds }, noCodes),
    result("witness-coverage", "Acts every owed witness reacted to", coverage.measured, { ...coverage }, (passed) => (passed ? [] : ["D1"]), coverage.judged === 0 ? "no act owed a witness a reaction" : undefined),
    result("verb-diversity", "Distinct verbs over acts", diversity.measured, { ...diversity }, noCodes, diversity.judged ? undefined : `not judged: fewer than ${MIN_ACTS_FOR_DIVERSITY} acts`),
    result("ladder-compliance", "Acts inside the escalation ladder and budget", ladder.measured, { ...ladder }, () => ladder.codes),
    result("dead-speech", "Speech by actors after they died", dead.measured, { ...dead }, () => dead.codes),
    result("consent-violation", "Landed violence on humans without consent", consent.measured, { ...consent }, () => consent.codes),
    ...runContractProbes(input, result),
  ];
}
