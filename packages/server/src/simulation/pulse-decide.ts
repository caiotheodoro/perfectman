import { HOLD_VOICE_REFRACTORY_PULSES, OWN_HISTORY_LIMIT } from "@perfectman/shared";
import { isEngineAuthoredMotive } from "../agent/engine-motive.js";
import { runEngineStep } from "@perfectman/engine";
import { buildWorldSignals } from "./world-signals-builder.js";
import type { GeneratePriority } from "./split-pulse-support.js";
import type {
  PulseSchedulerConfig,
  AgentContext,
  AgentDecision,
  PulseFrame,
  DecisionContext,
} from "./pulse-scheduler-core.js";
import type { AgentState, Channel, ChannelMembership, CommittedEvent, Memory, SimulationEvent } from "@perfectman/shared";

export type DecideDeps = {
  config: PulseSchedulerConfig;
  currentChannelIdByAgent: ReadonlyMap<string, string>;
  clock(): number;
  appendAndProject(events: SimulationEvent[], channels: Channel[], membership: ChannelMembership[]): Promise<CommittedEvent[]>;
  applyMemoryProjection(committed: CommittedEvent[], agentState: AgentState, now: number): void;
  applyMemoryReinforcement(surfacedMemories: readonly Memory[], agentState: AgentState, now: number): Promise<void>;
  lastDecisionContext: Map<string, DecisionContext>;
  contextWindowPulsesLimit: number;
};

/** Decide phase for one agent: snapshot, pure engine step, engine events, reinforcement. */
export async function decideAgent(deps: DecideDeps, frame: PulseFrame, agent: AgentContext): Promise<AgentDecision> {
    const sim = frame.sim;
    const { pulseIndex, now, dt, rng, channels, membership, contextEvents } = frame;
    // Refresh event window so this agent sees actions taken by prior agents this pulse.
    try {
      frame.newEvents = await deps.config.eventRepo.getAfter(sim.id, frame.pulseStartEventId);
    } catch {
      // Keep the stale newEvents from pulse start — non-fatal
    }
    const newEvents = frame.newEvents;

    const agentState = frame.agentStates.get(agent.id) ?? agent.state;
    const rateLimitStatus = deps.config.rateLimitGate.getStatus(agent.id);

    const channelAnchorId =
      deps.currentChannelIdByAgent.get(agent.id) ?? deps.config.defaultPublicChannelId;

    const worldSignals = buildWorldSignals(
      newEvents,
      frame.agentStates,
      agent.id,
      channelAnchorId,
      membership,
    );

    const decidedAt = deps.clock();
    const space = deps.config.spaceMirror?.view(agent.id, decidedAt);
    const snapshot = deps.config.engineSnapshotProjection.build({
      pulseIndex,
      simulation: sim,
      // Operator-only events (motives, memory writes, no-op records) can
      // never reach an agent, so they must not consume slots in the
      // rolling window the agent's context is cut from — with one
      // private_motive_summary per resolved intent they would otherwise
      // halve how far back the room can remember.
      recentEventsWindow: contextEvents
        .filter((event) => event.visibility.visibilityReason !== "operator_only")
        .slice(-deps.contextWindowPulsesLimit),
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

    const stepResult = deps.config.stepResolver
      ? deps.config.stepResolver(snapshot)
      : runEngineStep(snapshot);

    // Commit engine-emitted events before LLM path
    const engineEvents = deps.config.engineEventBuilder.fromStepResult(stepResult, {
      simulationId: sim.id,
      agentId: agent.id,
      channelId: channelAnchorId,
      pulseIndex,
    });

    if (engineEvents.length > 0) {
      const committed = await deps.appendAndProject(engineEvents, channels, membership);
      frame.counters.eventsCommitted += committed.length;
      deps.applyMemoryProjection(committed, stepResult.updatedAgentState, now);
    }

    // Reinforcement (testing effect): every memory this pulse's selection
    // surfaced gets its decay clock reset, regardless of whether the
    // perception packet goes on to an LLM call.
    await deps.applyMemoryReinforcement(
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

    deps.lastDecisionContext.set(agent.id, {
      availableActions: stepResult.availableActions,
      actionEmotions: stepResult.actionEmotions,
      pressures: stepResult.pressures,
      channelAnchorId,
      decidedAt,
      ...(stepResult.perceptionPacket.triggeringEvent ? { trigger: stepResult.perceptionPacket.triggeringEvent } : {}),
    });

    return { agent, agentState, stepResult, channelAnchorId, addressed, priority, decidedAt, ...(space ? { space } : {}) };
  }
