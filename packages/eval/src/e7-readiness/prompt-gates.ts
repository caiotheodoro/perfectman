import type { AgentRuntimeInput } from "@perfectman/shared";
import type { BuiltPrompt } from "@perfectman/server";
import { canonicalSha256 } from "./canonical.js";
import { diffValues } from "./canonical.js";
import {
  E7_NEUTRAL_MOOD_DESCRIPTION,
  E7_NEUTRAL_SOCIAL_CONTEXT,
  productionAcuteSignalPresent,
  registeredNeutralizationPath,
  unregisteredNeutralizationDiffs,
} from "./neutralization.js";

/** Prompt containers the ordinary action-intent renderer can legitimately alter for this manipulation. */
export const E7_ALLOWED_PROMPT_SECTION_DIFFS = [
  "user.social",
  "user.emotional_state",
  "user.pressures",
  "user.actions",
  "user.decision",
] as const;

export const E7_LEAK_PHRASES = [
  "Urge:",
  "Inhibition:",
  "What is holding you back",
  "inclined to hold back",
  "low-level dread",
  "how interactions might go",
  "strongly feeling that part of this should NOT be said",
  "Motivation (weak):",
  "Motivation (moderate):",
  "Motivation (strong):",
] as const;

export const E7_META_PHRASES = ["knockout", "control arm", "experiment", "neutral packet", "no internal emotional translation is available"] as const;

export type PromptSections = Record<string, string>;

/** Split the renderer's own top-level `<container>` structure; no reparsing of prose or repair of malformed prompts. */
export function splitPromptSections(text: string): PromptSections {
  const out: PromptSections = {};
  const re = /<([a-z_]+)>\n?([\s\S]*?)\n?<\/\1>/g;
  for (const match of text.matchAll(re)) {
    const name = match[1]!;
    if (Object.prototype.hasOwnProperty.call(out, name)) {
      throw new Error(`duplicate prompt section <${name}>`);
    }
    out[name] = match[2] ?? "";
  }
  return out;
}

export type PromptSectionMap = Record<string, { sha256: string; text: string }>;

export function promptSectionMap(prompt: Pick<BuiltPrompt, "system" | "user">): PromptSectionMap {
  const out: PromptSectionMap = {};
  for (const side of ["system", "user"] as const) {
    for (const [name, text] of Object.entries(splitPromptSections(prompt[side]))) {
      out[`${side}.${name}`] = { sha256: canonicalSha256(text), text };
    }
  }
  return out;
}

export function changedPromptSections(
  production: Pick<BuiltPrompt, "system" | "user">,
  neutral: Pick<BuiltPrompt, "system" | "user">,
): string[] {
  const a = promptSectionMap(production);
  const b = promptSectionMap(neutral);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((key) => a[key]?.sha256 !== b[key]?.sha256);
}

function fold(text: string): string {
  return text.toLocaleLowerCase("en-US");
}

function dynamicFingerprints(input: AgentRuntimeInput): string[] {
  const te = input.perceptionPacket.translatedEmotionalState;
  const raw = [
    ...input.activePressures.map((p) => p.type),
    ...input.activeInhibitions.map((i) => i.reason),
    ...input.activeMotivations.map((m) => m.description),
    ...te.pressureDescriptions,
    ...te.inhibitionDescriptions,
    ...te.relationalFlavors.map((r) => r.description),
    te.moodDescription,
    te.socialContext,
  ];
  return [...new Set(raw)]
    .filter((text): text is string => typeof text === "string")
    .map((text) => text.trim())
    .filter((text) => text.length >= 12)
    .filter((text) => text !== E7_NEUTRAL_MOOD_DESCRIPTION && text !== E7_NEUTRAL_SOCIAL_CONTEXT);
}

export type ManipulationGateResult = {
  pass: boolean;
  failures: string[];
  inputDiffPaths: string[];
  unregisteredInputDiffPaths: string[];
  changedPromptSections: string[];
  unregisteredPromptSections: string[];
  leakPhrasesFound: string[];
  dynamicFingerprintLeaks: string[];
  productionAcuteSignalPresent: boolean;
  neutralPromptSha256: string;
  productionPromptSha256: string;
};

/**
 * Binding renderer-aware manipulation control. The structured input diff is
 * necessary but not sufficient: the realized production prompt must carry an
 * acute signal, the neutral prompt must actually differ, and every prompt
 * section difference must be one the action-intent renderer can reach from the
 * registered replacement surface. No tolerance exists anywhere in this gate.
 */
export function evaluateManipulationGate(args: {
  productionInput: AgentRuntimeInput;
  neutralInput: AgentRuntimeInput;
  productionPrompt: Pick<BuiltPrompt, "system" | "user">;
  neutralPrompt: Pick<BuiltPrompt, "system" | "user">;
  /** False for the cross-row prompt/leak half of validation; transformation registration is checked separately within one row. */
  checkInputDiffs?: boolean;
}): ManipulationGateResult {
  const failures: string[] = [];
  const allInputDiffs = diffValues(args.productionInput, args.neutralInput);
  const unregisteredInput = unregisteredNeutralizationDiffs(args.productionInput, args.neutralInput);
  const inputDiffPaths = allInputDiffs.map((d) => d.path);
  const changedSections = changedPromptSections(args.productionPrompt, args.neutralPrompt);
  const unregisteredSections = changedSections.filter((section) => !(E7_ALLOWED_PROMPT_SECTION_DIFFS as readonly string[]).includes(section));
  const neutralText = `${args.neutralPrompt.system}\n${args.neutralPrompt.user}`;
  const foldedNeutral = fold(neutralText);
  const leakPhrases = E7_LEAK_PHRASES.filter((phrase) => foldedNeutral.includes(fold(phrase)));
  const metaPhrases = E7_META_PHRASES.filter((phrase) => foldedNeutral.includes(fold(phrase)));
  const fingerprintLeaks = dynamicFingerprints(args.productionInput).filter((text) => neutralText.includes(text));
  const acutePresent = productionAcuteSignalPresent(args.productionInput);

  if ((args.checkInputDiffs ?? true) && unregisteredInput.length > 0) failures.push("input differs outside registered neutralization paths");
  if (!acutePresent) failures.push("production input has no realized acute-state signal");
  if (changedSections.length === 0) failures.push("neutral prompt is byte-identical at every renderer section");
  if (unregisteredSections.length > 0) failures.push("prompt differs outside renderer-registered sections");
  if (leakPhrases.length > 0) failures.push("neutral prompt contains registered leak phrases");
  if (metaPhrases.length > 0) failures.push("neutral prompt contains meta/control wording");
  if (fingerprintLeaks.length > 0) failures.push("neutral prompt contains exact production dynamic-state text");

  return {
    pass: failures.length === 0,
    failures,
    inputDiffPaths: inputDiffPaths,
    unregisteredInputDiffPaths: unregisteredInput.map((d) => d.path),
    changedPromptSections: changedSections,
    unregisteredPromptSections: unregisteredSections,
    leakPhrasesFound: [...leakPhrases, ...metaPhrases],
    dynamicFingerprintLeaks: fingerprintLeaks,
    productionAcuteSignalPresent: acutePresent,
    productionPromptSha256: canonicalSha256(args.productionPrompt),
    neutralPromptSha256: canonicalSha256(args.neutralPrompt),
  };
}

/** Input diff paths must also be inside the frozen replacement surface. */
export function inputDiffPathsAreRegistered(paths: readonly string[]): boolean {
  return paths.every(registeredNeutralizationPath);
}
