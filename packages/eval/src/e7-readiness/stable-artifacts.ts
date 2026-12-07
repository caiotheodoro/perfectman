import type { CommittedEvent, OperatorEvent } from "@perfectman/shared";
import { canonicalize, canonicalSha256 } from "./canonical.js";
import { normalizeEventVolatile } from "./prompt-gates.js";
import type { E7MockRowArtifact } from "./harness.js";

export const E7_VOLATILE_ARTIFACT_FIELDS = [
  "event ids and event/id references",
  "intent/plan/pair linkage ids",
  "wall-clock createdAt/updatedAt timestamps",
  "runtime-only step hashes (removed rather than normalized)",
  "raw mock completion hashes that depend on volatile runtime ids (cleared rather than falsely pinned)",
] as const;


const VOLATILE_ID_KEYS = new Set([
  "id", "eventId", "sourceEventId", "targetEventId", "replyToEventId", "resolvedEventId",
  "lastProcessedEventId", "intentId", "sourceIntentId", "pairedIntentId", "parentIntentId", "planId", "pairId",
]);
const VOLATILE_ID_LIST_KEYS = new Set(["sourceEventIds"]);
const SEMANTIC_ID_KEYS = new Set(["agentId", "holderId", "speakerId", "channelId", "simulationId", "sceneId", "scenarioId"]);

function normalizeEmbeddedVolatileIds(text: string): string {
  return text.replace(/evt_[A-Za-z0-9_-]+/g, "<volatile-event-id>");
}

function normalizeVolatileValue(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    if (key && VOLATILE_ID_KEYS.has(key) && !SEMANTIC_ID_KEYS.has(key)) return "<volatile-runtime-id>";
    return normalizeEmbeddedVolatileIds(value);
  }
  if (typeof value === "number" && key && (key === "createdAt" || key === "updatedAt" || key === "lastInteractionAt" || key === "lastPositiveAt" || key === "lastNegativeAt" || key === "lastFiredAt")) {
    return "<volatile-timestamp>";
  }
  if (Array.isArray(value)) {
    if (key && VOLATILE_ID_LIST_KEYS.has(key)) return value.map(() => "<volatile-runtime-id>");
    return value.map((entry) => normalizeVolatileValue(entry));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      out[childKey] = normalizeVolatileValue(childValue, childKey);
    }
    return out;
  }
  return value;
}

function stableProviderInvocations(row: E7MockRowArtifact): E7MockRowArtifact["providerInvocations"] {
  return row.providerInvocations.map((record) => {
    const normalizedRecord = normalizeVolatileValue(canonicalize(record)) as typeof record;
    return {
      ...normalizedRecord,
      // The raw completion itself is not retained, so its original hash cannot
      // be truthfully canonicalized after volatile ids are normalized. Null is
      // an explicit absence marker, not a fabricated stable hash.
      contentSha256: null,
    };
  });
}

function stableOperatorEvent(event: OperatorEvent): unknown {
  return normalizeVolatileValue(canonicalize(event));
}

/**
 * Convert a mock wiring row into the stable canonical regression-pin artifact
 * that is hashed and committed. Runtime linkage ids and wall-clock timestamps
 * are process-local; they are explicitly normalized rather than falsely
 * presented as reproducible raw bytes. Semantic event order/content, prompts,
 * exposure counts, endpoint type/linkage classes, and gate inputs remain.
 */
export function stabilizeMockRowArtifact(row: E7MockRowArtifact): E7MockRowArtifact & {
  stableCanonicalArtifact: true;
  volatileFieldsNormalized: typeof E7_VOLATILE_ARTIFACT_FIELDS;
  artifactSha256PreWrite: string;
} {
  const events = (row.rawEvents as CommittedEvent[]).map((event) => normalizeVolatileValue(normalizeEventVolatile(event)));
  const operatorEvents = (row.rawOperatorEvents as OperatorEvent[]).map(stableOperatorEvent);
  const stable: E7MockRowArtifact & {
    stableCanonicalArtifact: true;
    volatileFieldsNormalized: typeof E7_VOLATILE_ARTIFACT_FIELDS;
    artifactSha256PreWrite: string;
  } = {
    ...row,
    forcingRecords: row.forcingRecords.map((record) => ({
      agentId: record.agentId,
      originalNeedsLLM: record.originalNeedsLLM,
      forcedNeedsLLM: record.forcedNeedsLLM,
      outsideSchedulingFieldDiffs: record.outsideSchedulingFieldDiffs,
      onlyNeedsLlmChanged: record.onlyNeedsLlmChanged,
    })),
    endpoint: {
      ...row.endpoint,
      visibleResponseEventIds: row.endpoint.visibleResponseEventIds.map((_, index) => `<volatile-event-id-${index}>`),
    },
    providerInvocations: stableProviderInvocations(row),
    rawEvents: canonicalize(events),
    rawOperatorEvents: canonicalize(operatorEvents),
    stableCanonicalArtifact: true,
    volatileFieldsNormalized: E7_VOLATILE_ARTIFACT_FIELDS,
    artifactSha256PreWrite: "",
  };
  stable.artifactSha256PreWrite = canonicalSha256({ ...stable, artifactSha256PreWrite: "" });
  return stable;
}
