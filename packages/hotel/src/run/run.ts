import { RunTeardownOps } from "./run-teardown.js";

export type {
  Arrival,
  PrepareResult,
  RunDeps,
  RunLink,
  RunStartParams,
  RunTiming,
  StopOptions,
} from "./run-core.js";
export {
  DEFAULT_ARRIVAL_STAGGER_MS,
  MAX_ACTOR_NAME_CHARS,
  actorNameError,
  arrivalSchedule,
  scenarioIdOf,
} from "./run-core.js";

/** Public run shell; lifecycle phases are split by seam behind unchanged constructor semantics. */
export class Run extends RunTeardownOps {}
