import { HOLD_VOICE_REFRACTORY_PULSES, OWN_HISTORY_LIMIT } from "@perfectman/shared";
import { isEngineAuthoredMotive } from "../agent/engine-motive.js";
import { runEngineStep } from "@perfectman/engine";
import { buildWorldSignals } from "./world-signals-builder.js";
import type { GeneratePriority } from "./split-pulse-support.js";
import {
  PulseSchedulerCore,
  type AgentContext,
  type AgentDecision,
  type PulseFrame,
} from "./pulse-scheduler-core.js";

export abstract class PulseDecideOps extends PulseSchedulerCore {
  /** Decide phase for one agent: snapshot, pure engine step, engine events, reinforcement. */
  protected override async decideAgent(frame: PulseFrame, agent: AgentContext): Promise<AgentDecision> {
    const sim = frame.sim;
    const { pulseIndex, now, dt, rng, channels, membership, contextEvents } = frame;
    // Refresh event window so this agent sees actions taken by prior agents this pulse.
    try {
      frame.newEvents = await this.config.eventRepo.getAfter(sim.id, frame.pulseStartEventId);
    } catch {
      // Keep the stale newEvents from pulse start — non-fatal
    }
    const newEvents = frame.newEvents;

    const agentState = frame.agentStates.get(agent.id) ?? agent.state;
    const rateLimitStatus = this.config.rateLimitGate.getStatus(agent.id);

    const channelAnchorId =
      this.currentChannelIdByAgent.get(agent.id) ?? this.config.defaultPublicChannelId;

    const worldSignals = buildWorldSignals(
      newEvents,
      frame.agentStates,
      agent.id,
      channelAnchorId,
      membership,
    );

    const decidedAt = this.clock();
    const space = this.config.spaceMirror?.view(agent.id, decidedAt);
    const snapshot = this.config.engineSnapshotProjection.build({
      pulseIndex,
      simulation: sim,
      // Operator-only events (motives, memory writes, no-op records) can
      // never reach an agent, so they must not consume slots in the
      // rolling window the agent's context is cut from — with one
      // private_motive_summary per resolved intent they would otherwise
      // halve how far back the room can remember.
      recentEventsWindow: contextEvents
        .filter((event) => event.visibility.visibilityReason !== "operator_only")
        .slice(-PulseDecideOps.CONTEXT_WINDOW_PULSES_LIMIT),
      // The agent's own recent messages from the whole log: the shared
      // window is the wrong source for a per-agent repetition memory.
      ownHistoryWindow: contextEvents
        .filter(
          (event) =>
            event.actorId === agent.id &&
            (event.type === "message_sent" || event.type === "reply_sent"),
        )
        .slice(-OWN_HISTORY_LIMIT),
      // ADR-0017: a model-voiced hold (a no_op the model chose, with its own
      // motive) within the refractory window means no consult this pulse.
      voicedHoldRecently: contextEvents.some(
        (event) =>
          event.actorId === agent.id &&
          event.type === "no_op_recorded" &&
          event.sourceIntentId !== undefined &&
          pulseIndex - event.pulseIndex <= HOLD_VOICE_REFRACTORY_PULSES &&
          typeof (event.payload as { privateMotiveSummary?: unknown }).privateMotiveSummary === "string" &&
          !isEngineAuthoredMotive((event.payload as { privateMotiveSummary: string }).privateMotiveSummary),
      ),
      now,
      agentState,
      persona: agent.persona,
      channels,
      membership,
      relationalStates: agentState.relationalStates,
      worldSignals,
      rateLimitStatus,
      dt,
      rng,
      ...(space ? { space } : {}),
    });

    const stepResult = this.config.stepResolver
      ? this.config.stepResolver(snapshot)
      : runEngineStep(snapshot);

    // Commit engine-emitted events before LLM path
    const engineEvents = this.config.engineEventBuilder.fromStepResult(stepResult, {
      simulationId: sim.id,
      agentId: agent.id,
      channelId: channelAnchorId,
      pulseIndex,
    });

    if (engineEvents.length > 0) {
      const committed = await this.appendAndProject(engineEvents, channels, membership);
      frame.counters.eventsCommitted += committed.length;
      this.applyMemoryProjection(committed, stepResult.updatedAgentState, now);
    }

    // Reinforcement (testing effect): every memory this pulse's selection
    // surfaced gets its decay clock reset, regardless of whether the
    // perception packet goes on to an LLM call.
    await this.applyMemoryReinforcement(
      stepResult.perceptionPacket.relevantMemories ?? [],
      stepResult.updatedAgentState,
      now,
    );

    // Only the split pulse reads these (arbiter exemption, budget priority,
    // slot ordering); the sequential loop never looks at them.
    const reasons = stepResult.attentionResults?.reasons ?? [];
    const addressed =
      (frame.reason === "human_chat" && frame.focusAgentIds?.has(agent.id) === true) ||
      reasons.includes("direct_mention") ||
      reasons.includes("reply_to_self");
    const priority: GeneratePriority = addressed
      ? 0
      : stepResult.attentionResults?.triggeringEventId !== undefined
        ? 1
        : 2;

    this.lastDecisionContext.set(agent.id, {
      availableActions: stepResult.availableActions,
      actionEmotions: stepResult.actionEmotions,
      pressures: stepResult.pressures,
      channelAnchorId,
      decidedAt,
      ...(stepResult.perceptionPacket.triggeringEvent ? { trigger: stepResult.perceptionPacket.triggeringEvent } : {}),
    });

    return { agent, agentState, stepResult, channelAnchorId, addressed, priority, decidedAt, ...(space ? { space } : {}) };
  }
}

