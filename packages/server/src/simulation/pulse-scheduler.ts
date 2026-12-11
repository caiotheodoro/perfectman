import type { AgentRuntimeOutput } from "../agent/agent-runtime.types.js";
import type { AgentState, CommittedEvent, Memory } from "@perfectman/shared";
import {
  PULSE_CONTEXT_WINDOW_PULSES_LIMIT,
  PulseSchedulerCore,
  type AgentContext,
  type AgentDecision,
  type PulseFrame,
  type PulseSchedulerConfig,
} from "./pulse-scheduler-core.js";
import { decideAgent, type DecideDeps } from "./pulse-decide.js";
import { commitIntent, type CommitDeps } from "./pulse-commit.js";
import {
  applyMemoryEviction,
  applyMemoryProjection,
  applyMemoryReinforcement,
  finishPulseWork,
  type FinishDeps,
  type MemoryEvictionDeps,
  type MemoryReinforcementDeps,
} from "./pulse-finish.js";

export type {
  AgentContext,
  AgentRuntime,
  LLMBudget,
  PulseResult,
  PulseSchedulerConfig,
} from "./pulse-scheduler-core.js";

/**
 * Public scheduler shell. Pulse phases live in function modules and receive
 * this object-built dependency surface; `PulseSchedulerCore` keeps only pulse
 * orchestration and shared runtime state.
 */
export class PulseScheduler extends PulseSchedulerCore {
  private readonly decideDeps: DecideDeps;
  private readonly commitDeps: CommitDeps;
  private readonly finishDeps: FinishDeps;
  private readonly reinforcementDeps: MemoryReinforcementDeps;
  private readonly evictionDeps: MemoryEvictionDeps;

  constructor(config: PulseSchedulerConfig) {
    super(config);
    this.reinforcementDeps = {
      emitOperatorEvent: (event) => this.emitOperatorEvent(event),
      pulseIndex: () => this.pulseIndex,
    };
    this.evictionDeps = { pulseIntervalMs: config.pulseIntervalMs };
    const projection = (committed: CommittedEvent[], agentState: AgentState, now: number): void =>
      applyMemoryProjection(committed, agentState, now);
    const reinforcement = (surfacedMemories: readonly Memory[], agentState: AgentState, now: number): Promise<void> =>
      this.applyMemoryReinforcement(surfacedMemories, agentState, now);
    const appendAndProject: DecideDeps["appendAndProject"] = (events, channels, membership) =>
      this.appendAndProject(events, channels, membership);
    const emitOperatorEvent: CommitDeps["emitOperatorEvent"] = (event) => this.emitOperatorEvent(event);
    const schedulerError: CommitDeps["schedulerError"] = (detail, err, agentId, eventId) =>
      this.schedulerError(detail, err, agentId, eventId);

    this.decideDeps = {
      config,
      currentChannelIdByAgent: this.currentChannelIdByAgent,
      clock: () => this.clock(),
      appendAndProject,
      applyMemoryProjection: projection,
      applyMemoryReinforcement: reinforcement,
      lastDecisionContext: this.lastDecisionContext,
      contextWindowPulsesLimit: PULSE_CONTEXT_WINDOW_PULSES_LIMIT,
    };
    this.commitDeps = {
      config,
      agentNamesByAgentId: this.agentNamesByAgentId,
      emitOperatorEvent,
      schedulerError,
      appendAndProject,
      applyMemoryProjection: projection,
    };
    this.finishDeps = {
      config,
      emitOperatorEvent,
      schedulerError,
      appendAndProject,
    };
  }

  protected decideAgent(frame: PulseFrame, agent: AgentContext): Promise<AgentDecision> {
    return decideAgent(this.decideDeps, frame, agent);
  }

  protected commitIntent(frame: PulseFrame, decision: AgentDecision, runtimeOutput: AgentRuntimeOutput): Promise<void> {
    return commitIntent(this.commitDeps, frame, decision, runtimeOutput);
  }

  protected finishPulseWork(frame: PulseFrame): Promise<void> {
    return finishPulseWork(this.finishDeps, frame);
  }

  protected applyMemoryProjection(committed: CommittedEvent[], agentState: AgentState, now: number): void {
    applyMemoryProjection(committed, agentState, now);
  }

  protected applyMemoryReinforcement(surfacedMemories: readonly Memory[], agentState: AgentState, now: number): Promise<void> {
    return applyMemoryReinforcement(this.reinforcementDeps, surfacedMemories, agentState, now);
  }

  protected applyMemoryEviction(agentState: AgentState, now: number): void {
    applyMemoryEviction(this.evictionDeps, agentState, now);
  }
}
