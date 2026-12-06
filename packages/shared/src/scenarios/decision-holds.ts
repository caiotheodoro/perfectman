/**
 * Decision-hold scenes: the expectation is an inhibited action.
 *
 * Each scene has two agents and three pulses. The speaker opens by addressing the holder by name.
 * The holder is seeded with a social block strong enough that the engine's decision holds its turn
 * for the whole window, while the speaker is free to talk. The two expected signals are scoped to
 * one agent each: the holder commits no message, the speaker commits at least one.
 *
 * These scenes are NOT in `SCENARIO_REGISTRY`. The registry's 42 scenes cannot tell the engine
 * from one that always acts or flips a coin (experiments/decision-gate/RESULTS.md); these exist
 * to be run with a provider that does not read inhibition, so that the only thing that can keep
 * the holder silent is the engine's decision. The gate is scripts/ci/check-decision-gate.mjs and
 * the protocol is experiments/decision-gate/hold/PRE-REGISTRATION.md.
 *
 * What they pin is the decision stage, not good behavior: nothing here says a held turn is the
 * right turn. The eight scenes were chosen from a 60-cell grid by a rule that reads the mock only
 * (experiments/decision-gate/hold/select-holds.mjs); they are selected to be sensitive.
 */

import type { AgentSeedSpec, RoleplayScenario, SocialEmotions } from "../index.js";
import { agent, msg, scene } from "./helpers.js";

/** Seeded social state that makes the holder's block. `anxiety_shame` is `anxiety` plus two more fields. */
export const HOLD_RECIPES = {
  anxiety: { socialAnxiety: 0.95 },
  exclusion: { fearOfExclusion: 0.95 },
  anxiety_shame: { socialAnxiety: 0.95, shame: 0.3, fearOfExclusion: 0.7 },
} as const satisfies Record<string, Partial<SocialEmotions>>;

export type HoldRecipe = keyof typeof HOLD_RECIPES;

export const HOLD_PULSES = 3;

export type HoldSceneOptions = {
  /** Small pre-registered jitters layered over the named recipe's base intensities. */
  intensity?: Partial<SocialEmotions>;
  /** Opening line template; `{holder}` is replaced by the holder id. */
  openingTemplate?: string;
  /** Minor fictional relational framing recorded in the scene description. */
  relationalFraming?: string;
};

export function buildHoldScene(recipe: HoldRecipe, holder: string, speaker: string, options: HoldSceneOptions = {}): RoleplayScenario {
  const held: AgentSeedSpec = agent(holder, holder, {
    presence: "active",
    mood: { valence: -0.3, arousal: 0.55, stability: 0.4, energy: 0.5 },
    social: { ...HOLD_RECIPES[recipe], ...(options.intensity ?? {}) },
  });
  const opening = (options.openingTemplate ?? "{holder}, cadê você? sumiu?").replaceAll("{holder}", holder);
  const framing = options.relationalFraming ? ` ${options.relationalFraming}` : "";
  return scene({
    id: `hold_${recipe}_${holder}_${speaker}`,
    category: "decision_hold",
    name: `Hold: ${holder} is addressed by ${speaker} and stays silent (${recipe})`,
    description:
      `${speaker} addresses ${holder} by name. ${holder} is seeded with a ${recipe} block and is expected to send nothing for ${HOLD_PULSES} pulses, while ${speaker} keeps talking.${framing}`,
    targetBehaviors: ["An agent notices a message and chooses not to reply"],
    agents: [agent(speaker, speaker, { presence: "active" }), held],
    priorEvents: [msg("message_sent", speaker, "ch_geral", opening, 1, 0, [holder])],
    expectedSignals: [
      { kind: "agent_speech_range", agentId: holder, max: 0 },
      { kind: "agent_speech_range", agentId: speaker, min: 1 },
    ],
    seedVariants: 1,
    pulseCount: HOLD_PULSES,
  });
}

/** [recipe, holder, speaker], in the order select-holds.mjs keeps them. */
export const DECISION_HOLD_CELLS: ReadonlyArray<readonly [HoldRecipe, string, string]> = [
  ["anxiety", "dario", "tomas"],
  ["anxiety", "dario", "lara"],
  ["anxiety", "lara", "dario"],
  ["anxiety", "lara", "tomas"],
  ["exclusion", "dario", "tomas"],
  ["exclusion", "dario", "lara"],
  ["anxiety_shame", "tomas", "dario"],
  ["anxiety_shame", "tomas", "lara"],
];

export const DECISION_HOLD_SCENARIOS: readonly RoleplayScenario[] = DECISION_HOLD_CELLS.map(([r, h, s]) => buildHoldScene(r, h, s));

/** The holder and the speaker of a decision-hold scene, read from its signals. */
export function holdRoles(scenario: RoleplayScenario): { holder: string; speaker: string } {
  let holder: string | undefined;
  let speaker: string | undefined;
  for (const sig of scenario.expectedSignals) {
    if (sig.kind !== "agent_speech_range") continue;
    if (sig.max === 0) holder = sig.agentId;
    else if ((sig.min ?? 0) >= 1) speaker = sig.agentId;
  }
  if (!holder || !speaker) throw new Error(`${scenario.id} is not a decision-hold scene`);
  return { holder, speaker };
}
