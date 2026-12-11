import type { ActionIntentOperatorData, CommittedEvent } from "@perfectman/shared";
import type { AgentRuntimeOutput } from "../agent/agent-runtime.types.js";
import {
  OUTWARD_SOCIAL_ACT_TYPES,
  type AgentDecision,
  type PulseFrame,
  type PulseSchedulerConfig,
} from "./pulse-scheduler-core.js";
import type { AgentState, Channel, ChannelMembership, OperatorEvent, SimulationEvent } from "@perfectman/shared";

export type CommitDeps = {
  config: PulseSchedulerConfig;
  agentNamesByAgentId: Readonly<Record<string, string>>;
  emitOperatorEvent(event: OperatorEvent): Promise<void>;
  schedulerError(detail: string, err: unknown, agentId?: string, eventId?: string): OperatorEvent;
  appendAndProject(events: SimulationEvent[], channels: Channel[], membership: ChannelMembership[]): Promise<CommittedEvent[]>;
  applyMemoryProjection(committed: CommittedEvent[], agentState: AgentState, now: number): void;
};

/** Commit phase for one agent: resolve, append, project, apply memory, stamp the outward act. */
export async function commitIntent(deps: CommitDeps,
    frame: PulseFrame,
    decision: AgentDecision,
    runtimeOutput: AgentRuntimeOutput,
  ): Promise<void> {
    const { agent, stepResult, agentState, channelAnchorId } = decision;
    const sim = frame.sim;
    const { channels, membership, now } = frame;

    const resolved = await deps.config.intentResolver.resolve(runtimeOutput.intent, {
      simulationId: sim.id,
      channelId: channelAnchorId,
      pulseIndex: frame.pulseIndex,
      agentState,
      availableActions: stepResult.availableActions,
      channels,
      membership,
      settings: sim.settings,
      actionEmotions: stepResult.actionEmotions,
      agentNames: deps.agentNamesByAgentId,
      decidedAt: decision.decidedAt,
      ...(stepResult.decision.holdSuggested === true ? { holdSuggested: true } : {}),
      ...(decision.space ? { space: decision.space } : {}),
      ...(stepResult.perceptionPacket.bodyHandles ? { bodyHandles: stepResult.perceptionPacket.bodyHandles } : {}),
      ...(runtimeOutput.bodyDropped ? { bodyDropped: runtimeOutput.bodyDropped } : {}),
      ...(stepResult.perceptionPacket.triggeringEvent ? { trigger: stepResult.perceptionPacket.triggeringEvent } : {}),
    }).catch(async (err) => {
      await deps.emitOperatorEvent(deps.schedulerError("Intent resolver failed", err, agent.id));
      return null;
    });

    if (!resolved) return;

    const intent = runtimeOutput.intent;
    const intentData: ActionIntentOperatorData = {
      intentId: intent.id,
      intentType: intent.intentType,
      ...(intent.visibleContent !== undefined ? { visibleContent: intent.visibleContent } : {}),
      privateMotiveSummary: intent.privateMotiveSummary,
      emotionDrivers: intent.emotionDrivers ?? [],
      motivationDrivers: intent.motivationDrivers ?? [],
      // Only when a call was made: a gate-blocked step (budget) stays unmarked so the breaker ignores it.
      ...(runtimeOutput.providerFailed === true || runtimeOutput.llmUsage !== null
        ? { providerFailure: runtimeOutput.providerFailed === true }
        : {}),
    };
    await deps.emitOperatorEvent({
      type: "action_intent",
      simulationId: sim.id,
      agentId: agent.id,
      pulseIndex: frame.pulseIndex,
      detail: `Action intent: ${intent.intentType}`,
      data: intentData,
      createdAt: Date.now(),
    });

    let committedByResolution: CommittedEvent[] = [];
    if (resolved.committedEvents.length > 0) {
      committedByResolution = await deps.appendAndProject(resolved.committedEvents, channels, membership);
      frame.counters.eventsCommitted += committedByResolution.length;
      deps.applyMemoryProjection(committedByResolution, stepResult.updatedAgentState, now);
    }

    for (const opEv of [...resolved.operatorEvents, ...runtimeOutput.operatorEvents]) {
      await deps.emitOperatorEvent(opEv);
    }

    if (deps.config.onAgentCommitted) {
      try {
        deps.config.onAgentCommitted({
          simulationId: sim.id,
          agentId: agent.id,
          reason: frame.reason,
          pulseIndex: frame.pulseIndex,
          intent,
          outcome: resolved.outcome,
          committedEvents: committedByResolution,
          ...(resolved.body ? { body: resolved.body } : {}),
          ...(decision.space ? { space: decision.space } : {}),
          agentState: stepResult.updatedAgentState,
          actionEmotions: stepResult.actionEmotions,
        });
      } catch (err) {
        await deps.emitOperatorEvent(deps.schedulerError("onAgentCommitted failed", err, agent.id));
      }
    }

    // Stamp lastActionAt when the act that actually committed is an
    // outward social act. On fallback_committed the primary intent was
    // blocked and the fallback ran, so fallbackIfBlocked is what landed.
    const committedActType =
      resolved.outcome === "committed"
        ? intent.intentType
        : resolved.outcome === "fallback_committed"
          ? intent.fallbackIfBlocked
          : undefined;
    // A no_op with `runtimeOutput.fallbackApplied` is not a genuine "I
    // choose silence" decision — the agent's real intent attempt failed
    // (repetition guard, malformed/truncated JSON, an unresolved target,
    // a provider retry) and IntentParser substituted it. Without this,
    // the agent never gets justActed relief, her decay-exempt
    // cold_start_bootstrap accumulator saturates and never comes back
    // down, and scoreAttention's cooldown-blind cadence score then forces
    // needsLLM every subsequent pulse forever — a real production
    // lockup, root-caused via two separate live captures (a repetition
    // guard block, then independently a "No JSON object found in
    // response" parse failure) that both monopolized every pulse after
    // the affected agent's first blocked turn. `fallbackApplied` is the
    // general signal IntentParser already computes for exactly this
    // distinction — prefer it over pattern-matching specific fallback
    // reasons.
    const attemptedRealAct = resolved.outcome === "committed" && runtimeOutput.fallbackApplied;
    if ((committedActType && OUTWARD_SOCIAL_ACT_TYPES.has(committedActType)) || attemptedRealAct) {
      stepResult.updatedAgentState.lastActionAt = now;
      // Pressure discharge (ADR-0016): every urge felt when the act was
      // chosen is spent by it — not only the top one, since a hot
      // persona feels provoke/dominate/show_off together and discharging
      // one would just hand the turn to the next.
      const discharged = { ...(stepResult.updatedAgentState.pressureDischargedAt ?? {}) };
      for (const pressure of stepResult.pressures) {
        // ADR-0017: the private-channel drive is spent only by opening a
        // channel. Spending it on every public line is why the engine
        // arms opened 0–3 private rooms where the baseline opened 6–12.
        if (pressure.type === "urge_to_create_private_channel" && committedActType !== "create_channel") continue;
        discharged[pressure.type] = frame.pulseIndex;
      }
      stepResult.updatedAgentState.pressureDischargedAt = discharged;
    }
  }
