import type {
  EngineSnapshot,
  EngineStepResult,
  AgentState,
  NoOpRecord,
  Decision,
  OperatorMetrics,
} from "@perfectman/shared";

// Visibility
import { filterVisibleEventsForAgent, redactForListener } from "../visibility/filter-visible-events.js";

// Anti-drift
import { getNewEventsSince, getLastEventId } from "../memory/get-new-events-since.js";

// Attention
import { scoreAttention } from "../attention/score-attention.js";

// Perception
import { buildPerceptionPacket } from "../perception/build-perception-packet.js";
import { buildBodyPerception } from "../perception/build-body-perception.js";

// Interpretation
import { interpretProgrammaticSignals } from "../interpretation/interpret-programmatic-signals.js";

// Emotion Stack
import { updateEmotionStack } from "../emotion/update-emotion-stack.js";

// Motivation
import { deriveMotivations } from "../motivation/derive-motivations.js";

// Pressure + Inhibition
import { computePressures } from "../pressure/compute-pressures.js";
import { computeInhibitions } from "../inhibition/compute-inhibitions.js";

// Decision
import { resolveDecision } from "../decision/resolve-decision.js";

// Initiative
import {
  updateInitiativeAccumulators,
  scoreInitiativeCandidates,
  anyInitiativeProceed,
} from "../initiative/update-initiative-accumulators.js";

// Rumination
import { applyRumination } from "../rumination/apply-rumination.js";

// Available Actions
import { computeAvailableActions } from "../action/compute-available-actions.js";

// Translate emotional state for LLM
import { translateEmotionalState } from "../prompt/translate-emotional-state.js";

/**
 * Stages a caller can switch off, to measure what a check does when the stage is missing.
 * Used by the behavior tests' mechanism-off arm (`--mechanism-off`); no simulation sets it.
 */
export type EngineAblation = {
  /** Skip `computeInhibitions`: the decision sees pressures and no inhibition. */
  inhibitions?: boolean;
  /**
   * Hide inhibitions from `resolveDecision` only. They are still computed, returned on the result and
   * rendered into the prompt, so whatever writes the turn (a model, or the mock) sees them and the
   * decision does not. This separates the engine's use of inhibition from the provider's.
   */
  inhibitionsDecisionOnly?: boolean;
};

/** The names `EngineAblation` accepts, for callers that parse them from text. */
export const ENGINE_ABLATIONS = ["inhibitions", "inhibitionsDecisionOnly"] as const satisfies ReadonlyArray<keyof EngineAblation>;

/**
 * Pure engine step — primary entry point.
 * Dev2 calls this per agent per pulse with an assembled EngineSnapshot.
 *
 * Pipeline:
 *   1. Visibility filter
 *   2. Anti-drift cursor
 *   3. Update initiative accumulators
 *   4. Score attention
 *   5. Build perception packet
 *   6. Programmatic interpretation
 *   7. Emotion stack (8-step cycle)
 *   8. Rumination
 *   9. Derive motivations
 *   10. Compute pressures + inhibitions
 *   11. Resolve decision
 *   12. Score initiative candidates
 *   13. Compute available actions
 *   14. Package EngineStepResult
 */
export function runEngineStep(snapshot: EngineSnapshot, ablation?: EngineAblation): EngineStepResult {
  const {
    pulseIndex,
    simulation,
    recentEventsWindow,
    agentState,
    persona,
    channels,
    channelMembership,
    worldSignals,
    rateLimitStatus,
    dt,
    rng,
    now,
  } = snapshot;

  // ── 1. Visibility filter ──────────────────────────────────────────────────
  const filteredEvents = filterVisibleEventsForAgent(
    recentEventsWindow,
    agentState.agentId,
    channels,
    channelMembership,
  );
  // Hotel only: what the listener could not hear is removed here, so
  // interpretation, memory and the prompt all see the same redacted event.
  const visibleEvents = snapshot.space
    ? filteredEvents.map((event) => redactForListener(event, agentState.agentId))
    : filteredEvents;

  // ── 2. Anti-drift cursor ──────────────────────────────────────────────────
  const newEvents = getNewEventsSince(visibleEvents, agentState.lastProcessedEventId);
  const hasNewEvents = newEvents.length > 0;

  // ── 3. Update initiative accumulators ────────────────────────────────────
  // (Pre-attention so attention can see accumulator scores)
  const justActed = agentState.lastActionAt !== null &&
    now - agentState.lastActionAt < snapshot.simulation.settings.pulseIntervalMs * 1.5;

  const updatedAccumulators = updateInitiativeAccumulators(
    agentState.initiativeAccumulators,
    // Temporary zero action emotions — will be refined after emotion stack
    // This is intentional: initiative updates before full emotion processing
    zeroActionEmotions(),
    agentState,
    persona,
    pulseIndex,
    justActed,
  );

  // ── 4. Attention scoring ──────────────────────────────────────────────────
  const attentionResults = scoreAttention(
    { ...agentState, initiativeAccumulators: updatedAccumulators },
    persona,
    newEvents,
    worldSignals,
    agentState.relationalStates,
    agentState.lastActionAt,
    simulation.settings.pulseIntervalMs,
    now,
  );

  // ── 5. Interpretation ─────────────────────────────────────────────────────
  const interpretations = interpretProgrammaticSignals(
    agentState.agentId,
    agentState,
    visibleEvents,
    worldSignals.timeSinceLastPublicMessage,
    simulation.settings.pulseIntervalMs,
  );

  // ── 6. Emotion stack ──────────────────────────────────────────────────────
  const emotionResult = updateEmotionStack(agentState, persona, newEvents, dt, now);

  // ── 7. Rumination ─────────────────────────────────────────────────────────
  const ruminationResult = applyRumination(
    {
      ...agentState,
      ...emotionResult.updatedState,
    },
    persona,
    emotionResult.emotionDelta,
    rng,
    pulseIndex,
    hasNewEvents,
  );

  // Merge relational updates
  const finalRelational = ruminationResult.updatedRelationalStates;

  // ── 8. Motivations ────────────────────────────────────────────────────────
  const motivations = deriveMotivations(
    agentState,
    persona,
    emotionResult.actionEmotions,
  );

  // ── 9. Pressures + Inhibitions ────────────────────────────────────────────
  const pressures = computePressures(
    agentState,
    emotionResult.actionEmotions,
    newEvents.map(e => e.id),
    pulseIndex,
  );

  const tempAgentForInhibitions: AgentState = {
    ...agentState,
    socialEmotions: emotionResult.updatedState.socialEmotions,
    relationalStates: finalRelational,
  };
  const inhibitions = ablation?.inhibitions
    ? []
    : computeInhibitions(tempAgentForInhibitions, persona, emotionResult.actionEmotions);

  // ── 10. Available Actions ─────────────────────────────────────────────────
  const availableActions = computeAvailableActions(
    agentState,
    channels,
    channelMembership,
    simulation.settings,
    rateLimitStatus,
  );

  // ── 11. Initiative candidates ─────────────────────────────────────────────
  const initiativeCandidates = scoreInitiativeCandidates(
    updatedAccumulators,
    pulseIndex,
    agentState.arrivalPulse,
  );
  const isOffline = agentState.presence === "offline";
  const initiativeProceed = !isOffline && anyInitiativeProceed(initiativeCandidates);

  // Write lastFiredAt for accumulators that fired this pulse
  const firedSources = new Set(initiativeCandidates.filter(c => c.proceed).map(c => c.source));
  const finalAccumulators = updatedAccumulators.map(acc =>
    firedSources.has(acc.source) ? { ...acc, lastFiredAt: pulseIndex } : acc,
  );

  // ── 12. Decision ──────────────────────────────────────────────────────────
  // Mask initiative candidates for offline agents — prevents cold_start_bootstrap
  // from overriding strategic delay when the agent hasn't joined yet.
  const decisionCandidates = isOffline
    ? initiativeCandidates.map(c => ({ ...c, proceed: false }))
    : initiativeCandidates;

  // Attention's verdicts enter the decision as inputs (ADR-0015): being
  // addressed lifts cooldowns and delay-favoring inhibitions; a salient
  // event from someone else lifts the low-urge floor. Own events count for
  // neither — your own outburst does not demand your own attention.
  const directlyAddressed = attentionResults.reasons.some(
    r => r === "direct_mention" || r === "reply_to_self",
  );
  // Hotel: the agent's own arrival (`body_arrived`) is a salient wake.
  const arrivedNow = newEvents.some(
    e => e.type === "body_arrived" && e.actorId === agentState.agentId,
  );
  const salientForeignEvent = arrivedNow || newEvents.some(
    e =>
      e.actorId !== agentState.agentId &&
      (e.emotionalSalience === "high" || e.emotionalSalience === "critical"),
  );

  // The decision is the single owner of needsLLM: nothing re-raises it
  // afterwards, so a cooldown or a delay really skips the LLM call.
  const decision: Decision = {
    ...resolveDecision(pressures, ablation?.inhibitionsDecisionOnly ? [] : inhibitions, agentState, persona, {
      hasNewEvents,
      addressed: directlyAddressed,
      salientForeignEvent,
      initiativeProceed,
      pulseIndex,
      initiativeCandidates: decisionCandidates,
      justActed,
      voicedHoldRecently: snapshot.voicedHoldRecently === true,
    }),
  };

  // Lurking personas lurk: unless directly addressed (mention/reply-to-self),
  // a lurking agent observes and records silence instead of acting.
  // (docs: "high threshold for speaking, low threshold for observing".)
  if (
    agentState.presence === "lurking" &&
    !directlyAddressed &&
    decision.outcome !== "no_op" &&
    decision.outcome !== "memory_only" &&
    attentionResults.triggeringReason !== "operator_injection"
  ) {
    decision.outcome = "no_op";
    decision.needsLLM = false;
    decision.initiativeProceed = false;
    decision.noOpReason = "lurking_observer";
    decision.privateMotiveSeed = "watching, not joining";
  }

  // ── 13. Perception packet ─────────────────────────────────────────────────
  const triggeringEvent = attentionResults.triggeringEventId
    ? newEvents.find(e => e.id === attentionResults.triggeringEventId) ?? null
    : null;

  const translatedEmotionalState = translateEmotionalState(
    emotionResult.updatedState.coreMood,
    emotionResult.updatedState.socialEmotions,
    finalRelational,
    pressures,
    inhibitions,
  );

  const perceptionPacket = buildPerceptionPacket(
    agentState,
    visibleEvents,
    triggeringEvent,
    channels,
    attentionResults,
    translatedEmotionalState,
    availableActions,
    now,
    simulation.settings.pulseIntervalMs,
    snapshot.ownHistoryWindow ?? [],
  );

  // Hotel only: the body block and its handles. Absent (no keys) otherwise.
  if (snapshot.space) {
    const built = buildBodyPerception({
      view: snapshot.space,
      events: visibleEvents,
      relational: finalRelational,
    });
    perceptionPacket.body = snapshot.space.drama ? { ...built.body, drama: true, ...(snapshot.space.craft !== undefined ? { craft: snapshot.space.craft } : {}) } : built.body;
    perceptionPacket.bodyHandles = built.handles;
  }

  // ── 14. Updated agent state ───────────────────────────────────────────────
  const newLastProcessedEventId =
    hasNewEvents ? getLastEventId(newEvents) : agentState.lastProcessedEventId;

  const updatedAgentState: AgentState = {
    ...agentState,
    coreMood:               emotionResult.updatedState.coreMood,
    socialEmotions:         emotionResult.updatedState.socialEmotions,
    relationalStates:       finalRelational,
    initiativeAccumulators: finalAccumulators,
    lastProcessedEventId:   newLastProcessedEventId,
    lastRuminationPulse:    ruminationResult.lastRuminationPulse,
    arrivalPulse:           agentState.arrivalPulse,
    updatedAt:              now,
  };

  // ── 15. No-op record ──────────────────────────────────────────────────────
  // A delay (cooldown or inhibition) is a chosen silence too: recording it
  // keeps it visible to operators and to the silence_cascade attractor.
  const noOpRecord: NoOpRecord | null =
    (decision.outcome === "no_op" || decision.outcome === "delay") && decision.noOpReason
      ? {
          agentId:              agentState.agentId,
          reason:               decision.noOpReason,
          privateMotiveSummary: decision.privateMotiveSeed || "Staying quiet for now.",
          pulseIndex,
        }
      : null;

  // Full-space occupancy is captured here, before the prompt-facing body
  // perception above can salience-filter or aggregate people. Safety gates must
  // never reconstruct occupancy from the lossy rendering.
  const roomOccupants = snapshot.space?.room?.occupants ?? [];
  const humanCount = roomOccupants.filter((o) => o.kind === "human").length;
  const humanOccupancy = snapshot.space
    ? { source: "space_room_occupants" as const, present: humanCount > 0, humanCount, observedAt: snapshot.space.readAt }
    : undefined;

  // ── 16. Operator metrics ──────────────────────────────────────────────────
  // Engine step provides per-agent snapshot data; dev2 scheduler aggregates
  // into the full OperatorMetrics before emitting to operator feed.
  const operatorMetrics: OperatorMetrics = {
    pulseIndex,
    pulseDurationMs:   0, // dev2 fills in actual duration
    agentsCalled:      1, // this agent was called
    eventsCommitted:   0, // dev2 fills in after commit
    llmCallsMade:      decision.needsLLM ? 1 : 0,
    budgetUsedPercent: 0, // dev1 fills in
  };

  return {
    visibleEvents,
    newEvents,
    attentionResults,
    perceptionPacket,
    ...(humanOccupancy ? { humanOccupancy } : {}),
    interpretations,
    emotionDelta:     ruminationResult.emotionDelta,
    updatedAgentState,
    motivations,
    pressures,
    inhibitions,
    actionEmotions:   emotionResult.actionEmotions,
    decision,
    availableActions,
    initiativeCandidates,
    memoryProposals:  [],  // populated by dev1 IntentParser
    noOpRecord,
    operatorMetrics,
  };
}

function zeroActionEmotions() {
  return {
    defensiveness: 0, warmth: 0, jealousInspection: 0, shameWithdrawal: 0,
    resentfulColdness: 0, curiousApproach: 0, anxiousOverreach: 0,
    pridefulPerformance: 0, vulnerableRetreat: 0, contemptuousDismissal: 0,
    strategicPatience: 0, impulsiveProvocation: 0, comfortSeeking: 0,
    dominanceAssertion: 0, repairImpulse: 0,
  };
}
