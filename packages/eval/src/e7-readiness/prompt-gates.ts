import type { AgentRuntimeInput, CommittedEvent, Memory } from "@perfectman/shared";
import type { BuiltPrompt } from "@perfectman/server";
import { canonicalize, canonicalSha256, diffValues } from "./canonical.js";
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

export const E7_RENDERER_CONTAINER_NAMES = [
  "persona",
  "output_contract",
  "no_repeat",
  "events",
  "body",
  "social",
  "emotional_state",
  "pressures",
  "memories",
  "actions",
  "decision",
] as const;

export type PromptSections = Record<string, string>;

export type PromptParseResult = {
  sections: PromptSections;
  orderedSectionNames: string[];
  fullCoverage: boolean;
  errors: string[];
  outsideTextBytes: number;
};

/**
 * Parse the complete top-level PromptSection container stream. Unlike a loose
 * regex extraction, this is a coverage proof: after whitespace separators are
 * removed, every byte must belong to exactly one recognized `<name>…</name>`
 * container, in order, with no duplicates. An injected closing tag therefore
 * cannot hide trailing text from the comparison; it makes the prompt invalid
 * and the manipulation gate fails closed.
 */
export function parsePromptSectionsDetailed(text: string): PromptParseResult {
  const sections: PromptSections = {};
  const orderedSectionNames: string[] = [];
  const errors: string[] = [];
  let pos = 0;
  let outsideTextBytes = 0;

  while (pos < text.length) {
    while (pos < text.length && /\s/.test(text[pos]!)) pos++;
    if (pos >= text.length) break;
    const open = text.slice(pos).match(/^<([a-z_]+)>/);
    if (!open) {
      const nextOpen = text.slice(pos).search(/<[a-z_]+>/);
      outsideTextBytes += nextOpen === -1 ? text.length - pos : nextOpen;
      errors.push("non-container text present at top level of prompt");
      break;
    }
    const name = open[1]!;
    if (!(E7_RENDERER_CONTAINER_NAMES as readonly string[]).includes(name)) {
      errors.push(`unrecognized renderer container <${name}>`);
    }
    if (Object.prototype.hasOwnProperty.call(sections, name)) {
      errors.push(`duplicate prompt section <${name}>`);
    }
    const contentStart = pos + open[0].length;
    const closeRe = new RegExp(`\\n\\s*<\\/${name}>`, "g");
    closeRe.lastIndex = contentStart;
    const close = closeRe.exec(text);
    if (!close) {
      errors.push(`missing closing container </${name}>`);
      outsideTextBytes += text.length - contentStart;
      break;
    }
    const rawContent = text.slice(contentStart, close.index);
    const content = rawContent.replace(/^\n+/, "").replace(/\n\s*$/, "");
    sections[name] = content;
    orderedSectionNames.push(name);
    pos = close.index + close[0].length;
  }

  if (orderedSectionNames.length === 0) errors.push("prompt has no complete renderer containers");
  return {
    sections,
    orderedSectionNames,
    fullCoverage: errors.length === 0 && outsideTextBytes === 0,
    errors,
    outsideTextBytes,
  };
}

/** Split the renderer's own top-level container structure, throwing if full coverage cannot be proven. */
export function splitPromptSections(text: string): PromptSections {
  const parsed = parsePromptSectionsDetailed(text);
  if (!parsed.fullCoverage) throw new Error(`prompt container coverage failed: ${parsed.errors.join("; ")}`);
  return parsed.sections;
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

function sectionInfo(prompt: Pick<BuiltPrompt, "system" | "user">): {
  sections: PromptSectionMap;
  order: string[];
  fullCoverage: boolean;
  errors: string[];
  outsideTextBytes: number;
} {
  const sections: PromptSectionMap = {};
  const order: string[] = [];
  const errors: string[] = [];
  let outsideTextBytes = 0;
  let fullCoverage = true;
  for (const side of ["system", "user"] as const) {
    const parsed = parsePromptSectionsDetailed(prompt[side]);
    for (const name of parsed.orderedSectionNames) {
      const key = `${side}.${name}`;
      order.push(key);
      if (parsed.sections[name] !== undefined) {
        sections[key] = { sha256: canonicalSha256(parsed.sections[name]), text: parsed.sections[name]! };
      }
    }
    errors.push(...parsed.errors.map((error) => `${side}: ${error}`));
    outsideTextBytes += parsed.outsideTextBytes;
    fullCoverage &&= parsed.fullCoverage;
  }
  return { sections, order, fullCoverage, errors, outsideTextBytes };
}

export function changedPromptSections(
  production: Pick<BuiltPrompt, "system" | "user">,
  neutral: Pick<BuiltPrompt, "system" | "user">,
): string[] {
  const a = sectionInfo(production);
  const b = sectionInfo(neutral);
  if (!a.fullCoverage || !b.fullCoverage) return ["<invalid-prompt-container-coverage>"];
  const changed = [...new Set([...Object.keys(a.sections), ...Object.keys(b.sections)])]
    .sort()
    .filter((key) => a.sections[key]?.sha256 !== b.sections[key]?.sha256);
  if (JSON.stringify(a.order) !== JSON.stringify(b.order)) changed.push("<renderer-container-order>");
  return changed;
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

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) collectStrings(item, out);
  }
  return out;
}

const RESERVED_CONTAINER_TAG = /<\/?(?:persona|output_contract|no_repeat|events|body|social|emotional_state|pressures|memories|actions|decision)\b/i;

/**
 * Scan only model-visible untrusted/runtime-content carriers in the input —
 * event payloads, memory text, and prior utterances — for renderer container
 * tags. Fixed template instructions are not scanned; an `<actions>` example in
 * the output contract is trusted renderer text, not scene content.
 */
export function reservedContainerTagsInUntrustedInput(input: AgentRuntimeInput): string[] {
  const carriers: unknown[] = [
    input.perceptionPacket.triggeringEvent?.payload ?? null,
    input.perceptionPacket.visibleContextEvents.map((event) => event.payload),
    input.perceptionPacket.relevantMemories.map((memory) => memory.summary),
    input.perceptionPacket.ownRecentUtterances,
    input.relevantMemories.map((memory) => memory.summary),
  ];
  const hits = new Set<string>();
  for (const text of collectStrings(carriers)) {
    for (const match of text.matchAll(new RegExp(RESERVED_CONTAINER_TAG, "gi"))) hits.add(match[0]);
  }
  return [...hits].sort();
}

export function normalizeEventVolatile(event: CommittedEvent | null): unknown {
  if (!event) return event;
  const copy = canonicalize(event) as Record<string, unknown>;
  copy["id"] = "<volatile-event-id>";
  copy["createdAt"] = "<volatile-created-at>";
  if (copy["sourceIntentId"] !== undefined) copy["sourceIntentId"] = "<volatile-intent-id>";
  if (Array.isArray(copy["sourceEventIds"])) copy["sourceEventIds"] = (copy["sourceEventIds"] as unknown[]).map(() => "<volatile-event-id>");
  const normalizePayload = (value: unknown): unknown => {
    if (typeof value === "string") return value.replace(/evt_\d+_[0-9a-z]+/g, "<volatile-event-id>");
    if (Array.isArray(value)) return value.map(normalizePayload);
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (/^(?:replyTo|target)?eventId$/i.test(key) || /(?:intent|plan|pair)Id$/i.test(key)) out[key] = "<volatile-linkage-id>";
        else out[key] = normalizePayload(entry);
      }
      return out;
    }
    return value;
  };
  copy["payload"] = normalizePayload(copy["payload"]);
  return copy;
}

function normalizeMemoryVolatile(memory: Memory): unknown {
  const copy = canonicalize(memory) as Record<string, unknown>;
  copy["id"] = "<volatile-memory-id>";
  copy["createdAt"] = "<volatile-created-at>";
  copy["lastReinforcedAt"] = "<volatile-reinforced-at>";
  if (Array.isArray(copy["sourceEventIds"])) copy["sourceEventIds"] = (copy["sourceEventIds"] as unknown[]).map(() => "<volatile-event-id>");
  return copy;
}

/**
 * Volatile-free semantic view of pre-treatment input. Event/memory/intent ids
 * and wall-clock timestamps are process-local linkage values, not semantic
 * acute state or context. They are normalized; agent/persona/channel ids,
 * event ordering, content, emotional state, pressures, motivations, memories,
 * and affordances remain exact.
 */
export function volatileFreeRuntimeInput(input: AgentRuntimeInput): unknown {
  const copy = canonicalize(input) as Record<string, unknown>;
  const packet = copy["perceptionPacket"] as Record<string, unknown>;
  packet["triggeringEvent"] = normalizeEventVolatile((input.perceptionPacket.triggeringEvent ?? null) as CommittedEvent | null);
  packet["visibleContextEvents"] = input.perceptionPacket.visibleContextEvents.map((event) => normalizeEventVolatile(event));
  packet["relevantMemories"] = input.perceptionPacket.relevantMemories.map(normalizeMemoryVolatile);
  packet["eventHandles"] = Object.fromEntries(Object.entries(input.perceptionPacket.eventHandles).map(([handle]) => [handle, "<volatile-event-id>"]));
  copy["relevantMemories"] = input.relevantMemories.map(normalizeMemoryVolatile);
  copy["activePressures"] = input.activePressures.map((pressure) => {
    const item = canonicalize(pressure) as Record<string, unknown>;
    if (item["id"] !== undefined) item["id"] = "<volatile-pressure-id>";
    if (Array.isArray(item["sourceEventIds"])) item["sourceEventIds"] = (item["sourceEventIds"] as unknown[]).map(() => "<volatile-event-id>");
    return item;
  });
  copy["activeInhibitions"] = input.activeInhibitions.map((inhibition) => {
    const item = canonicalize(inhibition) as Record<string, unknown>;
    if (item["id"] !== undefined) item["id"] = "<volatile-inhibition-id>";
    return item;
  });
  return copy;
}

export function volatileFreeRuntimeInputSha256(input: AgentRuntimeInput): string {
  return canonicalSha256(volatileFreeRuntimeInput(input));
}

export type PreTreatmentEquivalenceResult = {
  pass: boolean;
  failures: string[];
  volatileFreeInputSha256Visible: string;
  volatileFreeInputSha256Neutral: string;
  volatileFreeInputDiffPaths: string[];
  counterfactualPromptSha256Visible: string | null;
  counterfactualPromptSha256Neutral: string | null;
  counterfactualPromptsByteEqual: boolean | null;
};

/** Cross-row pre-treatment equivalence: same renderer-visible pre-treatment state/context after volatile linkage is removed. */
export function evaluatePreTreatmentEquivalence(args: {
  visibleProductionInput: AgentRuntimeInput;
  neutralProductionInput: AgentRuntimeInput;
  visibleCounterfactualProductionPrompt?: Pick<BuiltPrompt, "system" | "user">;
  neutralCounterfactualProductionPrompt?: Pick<BuiltPrompt, "system" | "user">;
}): PreTreatmentEquivalenceResult {
  const visibleCanonical = volatileFreeRuntimeInput(args.visibleProductionInput);
  const neutralCanonical = volatileFreeRuntimeInput(args.neutralProductionInput);
  const diffs = diffValues(visibleCanonical, neutralCanonical).map((diff) => diff.path);
  const visibleHash = canonicalSha256(visibleCanonical);
  const neutralHash = canonicalSha256(neutralCanonical);
  const failures: string[] = [];
  if (visibleHash !== neutralHash) failures.push("pre-treatment volatile-free runtime inputs differ across arms");

  let visiblePromptHash: string | null = null;
  let neutralPromptHash: string | null = null;
  let promptEqual: boolean | null = null;
  if (args.visibleCounterfactualProductionPrompt && args.neutralCounterfactualProductionPrompt) {
    const visibleInfo = sectionInfo(args.visibleCounterfactualProductionPrompt);
    const neutralInfo = sectionInfo(args.neutralCounterfactualProductionPrompt);
    visiblePromptHash = canonicalSha256(args.visibleCounterfactualProductionPrompt);
    neutralPromptHash = canonicalSha256(args.neutralCounterfactualProductionPrompt);
    promptEqual = visiblePromptHash === neutralPromptHash;
    if (!visibleInfo.fullCoverage || !neutralInfo.fullCoverage) failures.push("counterfactual production prompt lacks full renderer-container coverage");
    if (!promptEqual) failures.push("counterfactual pre-treatment production prompts differ across arms");
  } else {
    failures.push("counterfactual production prompts are absent");
  }

  return {
    pass: failures.length === 0,
    failures,
    volatileFreeInputSha256Visible: visibleHash,
    volatileFreeInputSha256Neutral: neutralHash,
    volatileFreeInputDiffPaths: diffs,
    counterfactualPromptSha256Visible: visiblePromptHash,
    counterfactualPromptSha256Neutral: neutralPromptHash,
    counterfactualPromptsByteEqual: promptEqual,
  };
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
  promptCoverage: {
    productionFullCoverage: boolean;
    neutralFullCoverage: boolean;
    productionErrors: string[];
    neutralErrors: string[];
    containerOrderIdentical: boolean;
    untrustedReservedContainerTags: string[];
  };
  neutralPromptSha256: string;
  productionPromptSha256: string;
};

/**
 * Binding renderer-aware manipulation control. The structured input diff is
 * necessary but not sufficient: the realized production prompt must carry an
 * acute signal, the neutral prompt must actually differ, both prompts must be
 * completely covered by recognized renderer containers in the same order, and
 * every prompt section difference must be one the action-intent renderer can
 * reach from the registered replacement surface. No tolerance exists anywhere
 * in this gate.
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
  const productionInfo = sectionInfo(args.productionPrompt);
  const neutralInfo = sectionInfo(args.neutralPrompt);
  const containerOrderIdentical = JSON.stringify(productionInfo.order) === JSON.stringify(neutralInfo.order);
  const untrustedTags = reservedContainerTagsInUntrustedInput(args.productionInput);

  if ((args.checkInputDiffs ?? true) && unregisteredInput.length > 0) failures.push("input differs outside registered neutralization paths");
  if (!acutePresent) failures.push("production input has no realized acute-state signal");
  if (!productionInfo.fullCoverage || !neutralInfo.fullCoverage) failures.push("prompt is not completely covered by recognized renderer containers");
  if (!containerOrderIdentical) failures.push("renderer container order differs between arms");
  if (untrustedTags.length > 0) failures.push("untrusted input contains renderer container tags");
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
    promptCoverage: {
      productionFullCoverage: productionInfo.fullCoverage,
      neutralFullCoverage: neutralInfo.fullCoverage,
      productionErrors: productionInfo.errors,
      neutralErrors: neutralInfo.errors,
      containerOrderIdentical,
      untrustedReservedContainerTags: untrustedTags,
    },
    productionPromptSha256: canonicalSha256(args.productionPrompt),
    neutralPromptSha256: canonicalSha256(args.neutralPrompt),
  };
}

/** Input diff paths must also be inside the frozen replacement surface. */
export function inputDiffPathsAreRegistered(paths: readonly string[]): boolean {
  return paths.every(registeredNeutralizationPath);
}
