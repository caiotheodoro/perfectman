import type { MemoryWriteProposal } from "../memory/memory.types.js";
import type { ChannelType } from "../channel/channel.types.js";
import type { BodyIntent } from "../space/body-intent.schema.js";

export type IntentType =
  | "send_message"
  | "reply_to_message"
  | "react"
  | "create_channel"
  | "invite_agent"
  | "leave_channel"
  | "typing_start"
  | "typing_cancel"
  | "write_memory"
  | "delay_response"
  | "no_op";

export type ActionIntent = {
  id: string;
  actorId: string;
  intentType: IntentType;
  channelTarget?: string;
  personTargets: string[];
  visibleContent?: string;
  privateMotiveSummary: string; // required, never empty
  /** Engine-stamped provenance of the intent object; never inferred from motive text. */
  origin?: "model" | "engine_parser_fallback" | "engine_resolution_fallback";
  emotionDrivers: string[];
  motivationDrivers: string[];
  preferredDelay?: number; // ms
  fallbackIfBlocked?: IntentType;
  memoryWrites: MemoryWriteProposal[];
  spectatorSummary?: string;
  replyToEventId?: string;
  // Actor of the event replyToEventId resolves to, stamped by IntentParser
  // once the reply target is resolved (handle lookup, retry, or the
  // triggering-event floor). Carried into the reply_sent payload for
  // downstream relational-state accretion.
  replyToActorId?: string;
  emoji?: string;
  targetEventId?: string;
  channelName?: string;
  channelType?: ChannelType;
  invitedAgentIds?: string[];
  /** Hotel mode only (ADR-0019). Handles (`p1`, `z2`, ...) as the model wrote them, until the parser resolves them. */
  body?: BodyIntent;
};

export type IntentViolation = {
  type:
    | "schema_invalid"
    | "unsupported_intent_type"
    | "hidden_channel_target"
    | "hidden_person_target"
    | "missing_motive_summary"
    | "invalid_delay"
    | "rate_limited"
    | "not_member"
    | "policy_blocked";
  detail?: string;
};

export type IntentValidationResult = {
  valid: boolean;
  violations: IntentViolation[];
};

export type ResolvedIntentOutcome =
  | "committed"
  | "delayed"
  | "blocked"
  | "fallback_committed"
  | "operator_review";
