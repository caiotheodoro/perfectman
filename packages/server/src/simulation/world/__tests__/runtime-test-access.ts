import type { SimulationRuntime } from "../../simulation-runtime.js";
import { GoalRegistry } from "../goal-registry.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringKeyedMap(value: unknown): value is Map<string, unknown> {
  if (!(value instanceof Map)) return false;
  for (const key of value.keys()) {
    if (typeof key !== "string") return false;
  }
  return true;
}

function readField(owner: unknown, field: string, path: string): unknown {
  if (!isRecord(owner) || !(field in owner)) {
    throw new Error(`goal test access: missing ${path}`);
  }
  return Reflect.get(owner, field);
}

/**
 * Reads runtime coordination state needed by these integration tests. The
 * shape is checked at runtime rather than forced through a compile-time cast.
 */
export function activeSimulations(runtime: SimulationRuntime): Map<string, unknown> {
  const active: unknown = Reflect.get(runtime, "active");
  if (!isStringKeyedMap(active)) {
    throw new Error("goal test access: runtime active simulations are not a string-keyed map");
  }
  return active;
}

export function evaluatorRegistry(
  runtime: SimulationRuntime,
  simulationId: string,
): GoalRegistry {
  const path = `active simulation ${simulationId}`;
  const entry = activeSimulations(runtime).get(simulationId);
  const scheduler = readField(entry, "scheduler", `${path}.scheduler`);
  const config = readField(scheduler, "config", `${path}.scheduler.config`);
  const goalLayer = readField(config, "goalLayer", `${path}.scheduler.config.goalLayer`);
  const evaluator = readField(goalLayer, "evaluator", `${path}.scheduler.config.goalLayer.evaluator`);
  const registry = readField(evaluator, "registry", `${path}.scheduler.config.goalLayer.evaluator.registry`);
  if (!(registry instanceof GoalRegistry)) {
    throw new Error(`goal test access: ${path}.scheduler.config.goalLayer.evaluator.registry is not a GoalRegistry`);
  }
  return registry;
}
