/**
 * Arms of experiment 4 (sampled decision-hold live study). Protocol: PRE-REGISTRATION.md in this folder.
 *
 * This file composes the decision variants of experiment 3 without editing its frozen files. The new
 * control is `state-blind`: after the decision variant has been applied, every dynamic internal-state
 * field the provider reads is emptied. The provider still receives the static persona profile and the
 * public room events; "state-blind" here means blind to the engine's current pressures, inhibitions,
 * motivations, memories, mood translation, social interpretation and relational feelings. It is not a
 * persona-blind or events-blind arm.
 */
import { arm as holdArm, blindProvider, armOrder, hashedSeed, holdRow } from "../hold/arms-hold.mjs";

export { blindProvider, armOrder, hashedSeed, holdRow };

/** Remove dynamic internal state from everything the provider reads, after the decision is fixed. */
export const stateBlindProvider = (r) => ({
  ...r,
  motivations: [],
  pressures: [],
  inhibitions: [],
  perceptionPacket: {
    ...r.perceptionPacket,
    relevantMemories: [],
    translatedEmotionalState: {
      moodDescription: "Neutral.",
      socialContext: "No internal social interpretation is available to you.",
      relationalFlavors: [],
      pressureDescriptions: [],
      inhibitionDescriptions: [],
    },
  },
});

/** Build one arm. `provider` is `full`, `inhibition-blind` or `state-blind`. */
export function sampledArm(variant, provider) {
  const base = holdArm(variant, { blind: provider === "inhibition-blind" });
  return (s) => {
    const [scenario, opts] = base(s);
    if (provider !== "state-blind") return [scenario, opts];
    const prior = opts.stepWrap;
    return [scenario, { ...opts, stepWrap: (r, snap) => stateBlindProvider(prior ? prior(r, snap) : r) }];
  };
}

/** Live arms of experiment 4, by the name used in rows. */
export const SAMPLED_ARMS = {
  engine: sampledArm("engine", "full"),
  "always-act": sampledArm("always-act", "full"),
  "always-act-blind": sampledArm("always-act", "inhibition-blind"),
  "always-act-state-blind": sampledArm("always-act", "state-blind"),
  "coin-act": sampledArm("coin-act", "full"),
};

export const LIVE_ARMS = Object.keys(SAMPLED_ARMS);
