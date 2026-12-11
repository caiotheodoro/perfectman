import type {
  AgentState,
  AttractorDetectedOperatorData,
  Channel,
  ChannelMembership,
  CommittedEvent,
  Memory,
  MemoryReinforcedOperatorData,
  OperatorEvent,
  SimulationEvent,
  StagnationMetricsOperatorData,
} from "@perfectman/shared";
import { createId, STAGNATION_WINDOW_PULSES } from "@perfectman/shared";
import {
  MAX_MEMORIES,
  computeStagnationMetrics,
  detectAttractorStates,
  effectiveConfidence,
  shouldEvictMemory,
} from "@perfectman/engine";
import { type PulseFrame, type PulseSchedulerConfig } from "./pulse-scheduler-core.js";

export type FinishDeps = {
  config: PulseSchedulerConfig;
  emitOperatorEvent(event: OperatorEvent): Promise<void>;
  schedulerError(detail: string, err: unknown, agentId?: string, eventId?: string): OperatorEvent;
  appendAndProject(events: SimulationEvent[], channels: Channel[], membership: ChannelMembership[]): Promise<CommittedEvent[]>;
};

/** End-of-base-pulse work: stagnation metrics every 10 pulses, then the goal-layer review. */
export async function finishPulseWork(deps: FinishDeps, frame: PulseFrame): Promise<void> {
    const sim = frame.sim;
    const { channels, membership, pulseIndex, now } = frame;

    // Every 10 pulses: compute stagnation metrics
    if (pulseIndex > 0 && pulseIndex % 10 === 0) {
      const windowFloor = pulseIndex - STAGNATION_WINDOW_PULSES;
      let recentEvents: CommittedEvent[];
      if (deps.config.windowedReads && deps.config.eventRepo.getWindow) {
        const windowed = await deps.config.eventRepo.getWindow(sim.id, {
          contextLimit: 0,
          ownHistoryLimit: 0,
          agentIds: [],
          sincePulseIndex: windowFloor + 1,
        });
        recentEvents = windowed.filter((e) => e.pulseIndex > windowFloor && e.pulseIndex <= pulseIndex);
      } else {
        const committedThrough = await deps.config.eventRepo.getCommittedThrough(sim.id, pulseIndex);
        recentEvents = committedThrough.filter((e) => e.pulseIndex > windowFloor);
      }
      const agentStatesMap = new Map<string, AgentState>();
      for (const agent of deps.config.agents) {
        const stored = await deps.config.agentStateRepo.get(sim.id, agent.id);
        if (stored) agentStatesMap.set(agent.id, stored);
      }
      const metrics = computeStagnationMetrics(sim.id, pulseIndex, recentEvents, agentStatesMap);

      const metricsData: StagnationMetricsOperatorData = {
        simulationId: metrics.simulationId,
        pulseIndex: metrics.pulseIndex,
        bdi: metrics.bdi,
        rdv: metrics.rdv,
        ige: metrics.ige,
        cue: metrics.cue,
        eri: metrics.eri,
        isd: metrics.isd,
        cns: metrics.cns,
        compositeScore: metrics.compositeScore,
        level: metrics.level,
      };
      await deps.emitOperatorEvent({
        type: "stagnation_metrics",
        simulationId: sim.id,
        agentId: "system",
        pulseIndex,
        detail: `Stagnation metrics: ${metrics.level} (${metrics.compositeScore.toFixed(3)})`,
        data: metricsData,
        createdAt: Date.now(),
      });

      for (const signature of detectAttractorStates(recentEvents, agentStatesMap)) {
        const attractorData: AttractorDetectedOperatorData = { signature };
        await deps.emitOperatorEvent({
          type: "attractor_detected",
          simulationId: sim.id,
          agentId: "system",
          pulseIndex,
          detail: `Attractor state detected: ${signature}`,
          data: attractorData,
          createdAt: Date.now(),
        });
      }

      if (metrics.level !== "normal") {
        const stagnationEvent = deps.config.engineEventBuilder.fromStagnation(metrics, {
          simulationId: sim.id,
          agentId: "system",
          channelId: deps.config.defaultPublicChannelId,
          pulseIndex,
        });
        if (stagnationEvent) {
          frame.counters.eventsCommitted += (await deps.appendAndProject([stagnationEvent], channels, membership)).length;
        }
      }
    }

    // Goal-layer world review on the configured cadence, after the agent loop
    // so it reads this pulse's committed state (stagnation's slot).
    if (
      pulseIndex > 0 &&
      deps.config.goalLayer &&
      pulseIndex % deps.config.goalLayer.config.reviewEveryPulses === 0
    ) {
      try {
        const review = await deps.config.goalLayer.evaluator.runReview({
          simulation: sim,
          agents: deps.config.agents.map((agent) => ({ id: agent.id, state: agent.state })),
          pulseIndex,
          now,
        });
        if (review.events.length > 0) {
          const committed = await deps.appendAndProject(review.events, channels, membership);
          frame.counters.eventsCommitted += committed.length;
          // The ending offer fires only after its events actually commit: a
          // failed append leaves the offer pending for the next review.
          if (committed.length > 0 && review.endingOffer) {
            await deps.config.onEndOffered?.(review.endingOffer, pulseIndex);
          }
        } else if (review.endingOffer) {
          await deps.config.onEndOffered?.(review.endingOffer, pulseIndex);
        }
        // World-layer operator events ride the same channel as the agent
        // loop's: goal-path failures stay observable without entering the
        // committed log the crystallizer reads.
        for (const opEv of review.operatorEvents) {
          await deps.emitOperatorEvent(opEv);
        }
        // Write-through on every review, committed or not: the junction can
        // mutate on candidate-less/zero-commit reviews. Contained — a persist
        // failure degrades restart to replay-only, never fails the pulse.
        try {
          await deps.config.goalLayer.evaluator.persistRegistryState(sim.id);
        } catch (err) {
          await deps.emitOperatorEvent(deps.schedulerError("Registry persist failed", err));
        }
      } catch (err) {
        await deps.emitOperatorEvent(deps.schedulerError("World review failed", err));
      }
    }
}

/**
 * Copies committed `memory_written` events into the acting agent's state.
 * Mutates `updatedAgentState` in place — same-pulse `persistAndSnapshot` is
 * the single write point, and a failed append never reaches here because
 * only returned (committed) events are passed in.
 *
 * Both timestamps are stamped from the simulated clock (`now`), not from
 * `event.createdAt`. Committed events carry wall-clock time; decay,
 * reinforcement and eviction all measure age in pulses off `simTime`, so a
 * wall-clock stamp would put every memory ~1.7e12 ms in the future of the
 * clock reading it and nothing would ever age.
 */
export function applyMemoryProjection(committed: CommittedEvent[], agentState: AgentState, now: number): void {
    for (const event of committed) {
      if (event.type !== "memory_written") continue;
      agentState.memories.push({
        id: createId(),
        agentId: event.actorId,
        simulationId: event.simulationId,
        type: event.payload["memoryType"] as Memory["type"],
        subjectAgentIds: event.payload["subjectAgentIds"] as string[],
        sourceEventIds: [event.id],
        summary: event.payload["summary"] as string,
        emotionalTone: event.payload["emotionalTone"] as string,
        confidence: event.payload["confidence"] as number,
        intensity: event.payload["intensity"] as number,
        unresolved: event.payload["unresolved"] as boolean,
        createdAt: now,
        lastReinforcedAt: now,
      });
    }
}

export type MemoryReinforcementDeps = {
  emitOperatorEvent(event: OperatorEvent): Promise<void>;
  pulseIndex(): number;
};

/**
 * Reinforcement (testing effect): a memory surfaced by this pulse's memory
 * selection gets its decay clock (`lastReinforcedAt`) reset to `now`, and a
 * `memory_reinforced` operator event is emitted per surfaced memory. Mutates
 * `agentState.memories` in place — same single-write-point rationale as
 * `applyMemoryProjection`.
 */
export async function applyMemoryReinforcement(
  deps: MemoryReinforcementDeps,
  surfacedMemories: readonly Memory[],
  agentState: AgentState,
  now: number,
): Promise<void> {
    for (const surfaced of surfacedMemories) {
      const stored = agentState.memories.find((m) => m.id === surfaced.id);
      if (!stored) continue;
      stored.lastReinforcedAt = now;
      const data: MemoryReinforcedOperatorData = { memoryId: stored.id, memoryType: stored.type };
      await deps.emitOperatorEvent({
        type: "memory_reinforced",
        simulationId: agentState.simulationId,
        agentId: agentState.agentId,
        pulseIndex: deps.pulseIndex(),
        detail: `Memory reinforced: ${stored.type}`,
        data,
        createdAt: Date.now(),
      });
    }
}

export type MemoryEvictionDeps = {
  pulseIntervalMs: number;
};

/**
 * Eviction pass over an agent's memory store, run right before persistence
 * so every pulse's write reflects a decayed-and-capped store regardless of
 * which code path produced this pulse's `agentState` (LLM failure, resolver
 * failure, or the full commit path all funnel through `persistAndSnapshot`).
 * Drops faded, stale, non-open-loop memories first (`shouldEvictMemory`),
 * then applies the `MAX_MEMORIES` backstop by strength if still over.
 */
export function applyMemoryEviction(deps: MemoryEvictionDeps, agentState: AgentState, now: number): void {
    const pulseIntervalMs = deps.pulseIntervalMs;
    agentState.memories = agentState.memories.filter(
      (m) => !shouldEvictMemory(m, now, pulseIntervalMs),
    );
    if (agentState.memories.length > MAX_MEMORIES) {
      agentState.memories = [...agentState.memories]
        .sort((a, b) => effectiveConfidence(b, now, pulseIntervalMs) - effectiveConfidence(a, now, pulseIntervalMs))
        .slice(0, MAX_MEMORIES);
    }
}
