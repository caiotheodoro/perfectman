import { z } from "zod";
import { createId } from "../utils/id.js";
import type { ActionIntent, IntentType } from "./intent.types.js";
import { IntentTypeSchema, IntentChannelTypeSchema, MemoryWriteProposalSchema, MemoryWriteShortSchema, MEMORY_TONE_UNSPECIFIED } from "./intent.schema.js";
import type { MemoryWriteProposal } from "../memory/memory.types.js";
import { BodyIntentSchema, BodyIntentWithoutActSchema } from "../space/body-intent.schema.js";

/**
 * The model-decision packet: only the fields the model legitimately decides.
 * Structural fields the engine owns (id, actorId, preferredDelay,
 * fallbackIfBlocked) are intentionally NOT here — they are computed by
 * `composeIntentPacket` from `intentType` (see `ENGINE_FALLBACK_ELIGIBLE_TYPES`
 * below), not requested from the model. This is the single source of truth
 * for both the prompt contract and constrained decoding.
 */
export const ModelIntentPacketSchema = z.object({
  intentType: IntentTypeSchema,
  channelTarget: z.string().optional(),
  personTargets: z.array(z.string()).default([]),
  visibleContent: z.string().optional().describe("What this person says out loud, in this person's own language."),
  privateMotiveSummary: z
    .string()
    .min(1)
    .describe("This person's own private thought behind the action, in this person's own language."),
  emotionDrivers: z.array(z.string()).default([]),
  motivationDrivers: z.array(z.string()).default([]),
  // Short form first: it is what the prompt asks for and what schema mode
  // requires; the seven-field form stays accepted (mock provider, fixtures).
  memoryWrites: z.array(z.union([MemoryWriteShortSchema, MemoryWriteProposalSchema])).default([]),
  replyToEventId: z.string().optional(),
  emoji: z.string().optional(),
  targetEventId: z.string().optional(),
  channelName: z.string().optional(),
  channelType: IntentChannelTypeSchema.optional(),
  invitedAgentIds: z.array(z.string()).optional(),
  spectatorSummary: z.string().optional(),
  // Hotel mode only (ADR-0019). Parsed whenever present; whether the model is
  // ASKED for it is decided by the wire-facing views below, so a run without a
  // space model sees byte-identical prompts and decode grammar.
  // Tolerant (ADR-0019): a malformed body is dropped, the speech half is kept.
  // `.catch` leaves the exported JSON Schema identical to `.optional()`.
  body: BodyIntentSchema.optional().catch(undefined),
});

export type ModelIntentPacket = z.infer<typeof ModelIntentPacketSchema>;

/**
 * A packet's memory proposal as the full `MemoryWriteProposal`: the seven-
 * field form passes through; the short form gets structural defaults —
 * `relationship` when it is about someone, `self` otherwise, the tone
 * placeholder the resolver replaces from the agent's action emotions.
 */
export function normalizeMemoryWriteProposal(element: ModelIntentPacket["memoryWrites"][number]): MemoryWriteProposal {
  if ("type" in element) return element;
  const about = (element.about ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
  return {
    type: about.length > 0 ? "relationship" : "self",
    subjectAgentIds: about,
    summary: element.summary,
    emotionalTone: MEMORY_TONE_UNSPECIFIED,
    confidence: 0.7,
    intensity: 0.5,
    unresolved: true,
  };
}

type JsonSchemaProp = {
  type?: string;
  description?: string;
  enum?: readonly string[];
  const?: string | number | boolean;
  pattern?: string;
  items?: { type?: string; properties?: Record<string, JsonSchemaProp>; anyOf?: JsonSchemaProp[] };
  properties?: Record<string, JsonSchemaProp>;
  anyOf?: JsonSchemaProp[];
  minimum?: number;
  maximum?: number;
};

type JsonSchemaObject = {
  type: "object";
  properties: Record<string, JsonSchemaProp>;
  required: readonly string[];
  additionalProperties: false;
};

/**
 * zod 4's native converter is deliberately exact about input/output types:
 * `io: "input"` keeps defaulted model fields optional in `required` (the wire
 * contract), while a plain object schema carries no `additionalProperties`
 * because zod strips unknown keys instead of rejecting them. The decode-time
 * grammar has always been the closed input grammar produced by the previous
 * converter: object literals are closed, and zod discriminated unions are
 * emitted as `anyOf` (their const discriminators already make the branches
 * mutually exclusive, so this is not a semantic widening). Normalize the
 * native draft-07 output back to that wire shape rather than hand-maintaining
 * a second schema.
 */
function normalizeFlattenedJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeFlattenedJsonSchema);
  if (!value || typeof value !== "object") return value;
  const input = value as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(input)) {
    normalized[key === "oneOf" ? "anyOf" : key] = normalizeFlattenedJsonSchema(child);
  }
  if (normalized.type === "object" && normalized.additionalProperties === undefined) normalized.additionalProperties = false;

  // JSON.stringify is the wire hash at the constrained-decoding boundary, and
  // JavaScript object insertion order is observable there. Keep the previous
  // converter's structural-keys-first/metadata-last order so the zod major
  // upgrade does not perturb a drama-off grammar byte for byte.
  const priority = [
    "type",
    "properties",
    "items",
    "enum",
    "const",
    "pattern",
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "required",
    "additionalProperties",
    "anyOf",
    "default",
    "description",
  ];
  const out: Record<string, unknown> = {};
  for (const key of priority) {
    if (key in normalized) {
      out[key] = normalized[key];
      delete normalized[key];
    }
  }
  for (const [key, child] of Object.entries(normalized)) {
    if (key !== "$schema") out[key] = child;
  }
  if ("$schema" in normalized) out.$schema = normalized.$schema;
  return out;
}

function flattenedJsonSchema(schema: z.ZodType): JsonSchemaObject {
  return normalizeFlattenedJsonSchema(
    z.toJSONSchema(schema, {
      io: "input",
      reused: "inline",
      target: "draft-07",
    }),
  ) as JsonSchemaObject;
}

/**
 * JSON Schema mirror of `MemoryWriteProposalSchema`, derived straight from
 * the zod schema via zod native JSON Schema conversion (flattened — no `$ref` wrappers) so
 * it cannot drift the way a hand-written mirror can. Used both embedded in
 * `ModelIntentPacketJsonSchema.memoryWrites` (action_intent's inline memory
 * writes) and standalone by any reasoning-only surface that proposes memory
 * consolidations on its own (e.g. background_reflection).
 */
export const MemoryWriteProposalJsonSchema = flattenedJsonSchema(MemoryWriteProposalSchema) as JsonSchemaObject;

/**
 * JSON Schema mirror of the packet, used for constrained decoding
 * (Ollama `format` object / OpenAI `response_format.json_schema`). Derived
 * straight from `ModelIntentPacketSchema` via zod native JSON Schema conversion, so the zod
 * schema stays the single source of truth for both the prompt contract and
 * the decode-time grammar.
 *
 * This is the schema every non-hotel run sends, so it deliberately leaves out
 * the hotel-only `body` field (ADR-0018: behaviour without a space model stays
 * byte-identical). Hotel runs use `ModelIntentPacketWithBodyJsonSchema`.
 */
export const ModelIntentPacketJsonSchema = flattenedJsonSchema(ModelIntentPacketSchema.omit({ body: true })) as JsonSchemaObject;

/**
 * The packet schema including the optional `body` block, for hotel-mode constrained decoding. The block is
 * the one without the drama `act` key: a run without drama asks the model for exactly what it always did.
 */
export const ModelIntentPacketWithBodyJsonSchema = flattenedJsonSchema(
  ModelIntentPacketSchema.extend({ body: BodyIntentWithoutActSchema.optional().catch(undefined) }),
) as JsonSchemaObject;

/** The same with the `act` key, for a run whose Director link negotiated drama (act-contract.md 11.5). */
export const ModelIntentPacketWithActJsonSchema = flattenedJsonSchema(ModelIntentPacketSchema) as JsonSchemaObject;

function describePacketFieldType(def: JsonSchemaProp): string {
  if (def.enum) return `one of: ${def.enum.join(", ")}`;
  if (def.const !== undefined) return JSON.stringify(def.const);
  // A discriminated union (zod) is `anyOf` in JSON Schema. Render every branch,
  // unlike the array case below, which shows only the first element shape.
  if (def.anyOf && def.anyOf.length > 0 && def.type === undefined) {
    return def.anyOf.map((branch) => describePacketFieldType(branch)).join(" | ");
  }
  // A nested object lists its keys with their own types, one level of
  // description per level of nesting, so an enum or a range inside `body` is
  // told to the model instead of collapsing to "string".
  if (def.type === "object" && def.properties) {
    const nested = Object.entries(def.properties)
      .map(([key, prop]) => `${key}: ${describePacketFieldType(prop)}`)
      .join("; ");
    return `object (${nested})`;
  }
  if (def.type === "array") {
    // A union of element shapes renders as its first branch: the short form
    // is the one the model is asked for; the full form is accepted quietly.
    const items = def.items?.anyOf?.[0] ?? def.items;
    if (items?.type === "object" && items.properties) {
      // Recurse one level: a bare key list (e.g. "memoryWrites: array of
      // objects (type, confidence, ...)") never told the model that "type"
      // is an enum or that "confidence" must be a number — it just guessed,
      // and every guess (e.g. type: "observation") failed schema validation
      // and silently degraded a real turn into a no_op. See
      // intent-packet-field-contract.test.ts for the live-run evidence.
      const nested = Object.entries(items.properties)
        .map(([key, prop]) => `${key}: ${describePacketFieldType(prop)}`)
        .join("; ");
      return `array of objects (${nested})`;
    }
    return "array of strings";
  }
  if (def.type === "number" || def.type === "integer") {
    return def.minimum !== undefined && def.maximum !== undefined
      ? `${def.type} (${def.minimum}-${def.maximum})`
      : def.type;
  }
  if (def.type === "boolean") return "boolean";
  if (def.type === "string" && def.pattern) return `string matching ${def.pattern}`;
  return "string";
}

/**
 * Compact per-field guidance derived straight from `ModelIntentPacketJsonSchema`,
 * so the prompt's field list can never drift from what the parser and
 * constrained decoding actually accept (the drift test above pins zod/JSON
 * Schema parity; this pins prompt/schema parity on top of that). Needed on
 * decode paths where the schema isn't actually enforced by the provider
 * (json_object fallback, `responseFormatJsonSchema:false`, non-strict
 * `json_schema` backends) — the tolerant parser can't repair a field the
 * model was never shown.
 */
export function modelIntentPacketFieldContract(opts?: { body?: boolean; act?: boolean }): string[] {
  const { properties, required } = opts?.body
    ? opts.act
      ? ModelIntentPacketWithActJsonSchema
      : ModelIntentPacketWithBodyJsonSchema
    : ModelIntentPacketJsonSchema;
  return Object.entries(properties).map(([name, def]) => {
    const isRequired = (required as readonly string[]).includes(name);
    const prop = def as JsonSchemaProp;
    const note = prop.description ? ` — ${prop.description}` : "";
    return `"${name}" (${isRequired ? "required" : "optional"}): ${describePacketFieldType(prop)}${note}`;
  });
}

/**
 * Same per-field guidance as `modelIntentPacketFieldContract`, scoped to a
 * single memory-write proposal — for surfaces (like background_reflection)
 * that emit `MemoryWriteProposal` objects directly rather than embedded in
 * an intent packet.
 */
export function memoryWriteProposalFieldContract(): string[] {
  const { properties, required } = MemoryWriteProposalJsonSchema;
  return Object.entries(properties).map(([name, def]) => {
    const isRequired = (required as readonly string[]).includes(name);
    return `"${name}" (${isRequired ? "required" : "optional"}): ${describePacketFieldType(def as JsonSchemaProp)}`;
  });
}

/**
 * Primary intent types the engine assigns an automatic `no_op` fallback to
 * when denied. Deliberately single-target: the engine has no way to judge
 * which softer alternative fits a specific denial reason the way a model
 * could, so it always falls back to the one universally-available,
 * never-blocked action (see `computeAvailableActions`) instead of guessing.
 * Types left out (no_op, delay_response, leave_channel, typing_start/cancel,
 * write_memory) are already low-risk or already unblockable — no fallback
 * safety net is needed for them.
 */
const ENGINE_FALLBACK_ELIGIBLE_TYPES: ReadonlySet<IntentType> = new Set([
  "send_message",
  "reply_to_message",
  "react",
  "create_channel",
  "invite_agent",
]);

/**
 * Merges a validated model packet with the engine-stamped structural fields
 * to produce the full engine-side ActionIntent. `defaultIntentType` is used by
 * controlled fallbacks (no_op / delay_response) so those never pass through
 * the model boundary at all.
 */
export type IntentComposeInput =
  | { kind: "model"; packet: ModelIntentPacket; agentId: string }
  | { kind: "fallback"; agentId: string; intentType: IntentType; reason: string };

/**
 * Merges either a validated model packet (engine stamps id/actorId/preferredDelay)
 * or a controlled fallback spec into a full engine-side ActionIntent. The
 * discriminated input keeps the two paths typed — no casts, no silent mixing.
 */
export function composeIntentPacket(spec: IntentComposeInput): ActionIntent {
  if (spec.kind === "fallback") {
    return {
      id: createId(),
      actorId: spec.agentId,
      intentType: spec.intentType,
      personTargets: [],
      privateMotiveSummary: spec.reason,
      emotionDrivers: [],
      motivationDrivers: [],
      memoryWrites: [],
      preferredDelay: spec.intentType === "delay_response" ? 0 : undefined,
    };
  }
  const { packet } = spec;
  return {
    id: createId(),
    actorId: spec.agentId,
    intentType: packet.intentType,
    preferredDelay: 0,
    fallbackIfBlocked: ENGINE_FALLBACK_ELIGIBLE_TYPES.has(packet.intentType) ? "no_op" : undefined,
    channelTarget: packet.channelTarget,
    personTargets: packet.personTargets,
    visibleContent: packet.visibleContent,
    privateMotiveSummary: packet.privateMotiveSummary,
    emotionDrivers: packet.emotionDrivers,
    motivationDrivers: packet.motivationDrivers,
    memoryWrites: packet.memoryWrites.map(normalizeMemoryWriteProposal),
    replyToEventId: packet.replyToEventId,
    emoji: packet.emoji,
    targetEventId: packet.targetEventId,
    channelName: packet.channelName,
    channelType: packet.channelType,
    invitedAgentIds: packet.invitedAgentIds,
    spectatorSummary: packet.spectatorSummary,
    body: packet.body,
  };
}
