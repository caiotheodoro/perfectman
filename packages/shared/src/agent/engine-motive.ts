/**
 * Which `privateMotiveSummary` strings the engine wrote on the agent's behalf
 * instead of the model.
 *
 * This lives in `shared` because every reader needs it and one of those readers
 * is the browser. Anything that renders a motive as the character's private
 * truth — the narrator, the spectator view, the web stage — has to exclude
 * these: a JSON parse error is not a feeling. Pulling it in from
 * `@perfectman/server` would drag `better-sqlite3`, `discord.js` and `ollama`
 * into a bundle that has no use for them.
 *
 * A committed event carries no separate "this was a fallback" flag (see the
 * no-conflation note on `repetition_blocked` in event.types.ts), so prefix
 * matching is the one signal every reader shares. `private_motive_summary`
 * events stamp the verdict as `engineAuthored` at emission so downstream code
 * stops re-deriving it.
 */

/** Marker the repetition guard writes into a blocked intent's motive. */
export const REPETITION_GUARD_MARKER = "Repetition guard";

/** Marker the output guard writes into the motive of a line it dropped for corrupt text (hotel mode). */
export const OUTPUT_GUARD_MARKER = "Output guard";

/** Prefix of the silent `no_op` the provider chain's output guards return for an answer they held back (hotel/src/llm/guards.ts), whatever the reason in the brackets. */
export const CHAIN_GUARD_MARKER = "Line held back by the output guard";

/**
 * Prefixes written by `IntentParser.createFallback`, the retry-exhausted floor,
 * the budget and provider gates in `action-intent-step.ts`, the repetition
 * guard, and the output guards (the actor loop's `Output guard:` and the chain's
 * `Line held back by the output guard`), so an audit can tell a line a guard held
 * back from a silence the actor chose.
 */
export const ENGINE_MOTIVE_PREFIXES: readonly string[] = [
  "Fallback applied:",
  `${REPETITION_GUARD_MARKER}:`,
  `${OUTPUT_GUARD_MARKER}:`,
  CHAIN_GUARD_MARKER,
  "LLM budget exceeded:",
  "Provider failed:",
  // A provenance gate refusal is an engine/policy outcome, never the actor's
  // chosen silence; measurement-shaped readers must not count it as a provider answer.
  "Persona provenance blocked",
  "Retry call failed.",
  "Reaction target unresolvable",
  "unresolvable ",
  // Written by the operator command handlers for a forced join or leave.
  "operator-directed",
];

export function isEngineAuthoredMotive(motive: string): boolean {
  return ENGINE_MOTIVE_PREFIXES.some((prefix) => motive.startsWith(prefix));
}
