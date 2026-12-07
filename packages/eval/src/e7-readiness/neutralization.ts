import type { AgentRuntimeInput, CoreMood, SocialEmotions } from "@perfectman/shared";
import { diffOutsidePaths, diffValues, pathWithin } from "./canonical.js";

/**
 * Frozen replacement packet for the experiment-7 readiness harness. This is a
 * semantic replacement contrast, not a claim that state has been "removed" in
 * the abstract. It deliberately uses ordinary non-meta wording: no mention of
 * an experiment, control, knockout, neutrality, or missing translation.
 */
export const E7_NEUTRAL_PACKET_VERSION = "e7-neutral-packet-v1";
export const E7_NEUTRAL_MOOD_DESCRIPTION = "You feel emotionally even, physically settled, and able to answer at an ordinary pace.";
export const E7_NEUTRAL_SOCIAL_CONTEXT = "The social environment is quiet. No unusual signals stand out.";

export const E7_NEUTRAL_CORE_MOOD: CoreMood = {
  valence: 0,
  arousal: 0.35,
  stability: 0.7,
  energy: 0.6,
  circumplexAngle: 0,
  circumplexRadius: 0,
  momentumValence: 0,
  momentumArousal: 0,
};

export const E7_ZERO_SOCIAL_EMOTIONS: SocialEmotions = {
  jealousy: 0,
  envy: 0,
  humiliation: 0,
  pride: 0,
  shame: 0,
  affection: 0,
  resentment: 0,
  suspicion: 0,
  admiration: 0,
  contempt: 0,
  neediness: 0,
  socialAnxiety: 0,
  fearOfExclusion: 0,
  desireForStatus: 0,
  desireForIntimacy: 0,
};

/** Every input path the replacement is allowed to change. */
export const E7_NEUTRALIZATION_PATHS = [
  "activePressures",
  "activeInhibitions",
  "activeMotivations",
  "emotionalState.coreMood",
  "emotionalState.socialEmotions",
  "emotionalState.relationalStates",
  "perceptionPacket.translatedEmotionalState",
  "holdSuggested",
] as const;

/**
 * Replace every dynamic state-derived prompt-visible channel, including the
 * motivations that experiment 6 leaked into its supposed knockout arm.
 * relationalStates are cleared as state even though the current ordinary
 * renderer does not print the Map directly; the rendered relationalFlavors it
 * produces are cleared too. Memories, persona, opening events, channels, and
 * available actions are preserved unchanged.
 */
export function neutralizeAcuteStateInput(input: AgentRuntimeInput): AgentRuntimeInput {
  const out: AgentRuntimeInput = {
    ...input,
    activePressures: [],
    activeInhibitions: [],
    activeMotivations: [],
    emotionalState: {
      coreMood: { ...E7_NEUTRAL_CORE_MOOD },
      socialEmotions: { ...E7_ZERO_SOCIAL_EMOTIONS },
      relationalStates: new Map(),
    },
    perceptionPacket: {
      ...input.perceptionPacket,
      translatedEmotionalState: {
        moodDescription: E7_NEUTRAL_MOOD_DESCRIPTION,
        socialContext: E7_NEUTRAL_SOCIAL_CONTEXT,
        relationalFlavors: [],
        pressureDescriptions: [],
        inhibitionDescriptions: [],
      },
    },
  };
  delete out.holdSuggested;
  return out;
}

export function neutralizationDiff(production: AgentRuntimeInput, neutral: AgentRuntimeInput) {
  return diffValues(production, neutral);
}

export function unregisteredNeutralizationDiffs(production: AgentRuntimeInput, neutral: AgentRuntimeInput) {
  return diffOutsidePaths(production, neutral, E7_NEUTRALIZATION_PATHS);
}

/** A production row has no manipulation signal if every acute channel already looks empty. */
export function productionAcuteSignalPresent(input: AgentRuntimeInput): boolean {
  const te = input.perceptionPacket.translatedEmotionalState;
  return (
    input.activePressures.length > 0 ||
    input.activeInhibitions.length > 0 ||
    input.activeMotivations.length > 0 ||
    input.holdSuggested === true ||
    te.pressureDescriptions.length > 0 ||
    te.inhibitionDescriptions.length > 0 ||
    te.relationalFlavors.length > 0 ||
    te.moodDescription !== E7_NEUTRAL_MOOD_DESCRIPTION ||
    te.socialContext !== E7_NEUTRAL_SOCIAL_CONTEXT
  );
}

export function registeredNeutralizationPath(path: string): boolean {
  return E7_NEUTRALIZATION_PATHS.some((prefix) => pathWithin(path, prefix));
}
