import { PulseFinishOps } from "./pulse-finish.js";

export type {
  AgentContext,
  AgentRuntime,
  LLMBudget,
  PulseResult,
  PulseSchedulerConfig,
} from "./pulse-scheduler-core.js";

/** Public scheduler shell; the implementation is split by pulse phase behind unchanged constructor semantics. */
export class PulseScheduler extends PulseFinishOps {}
