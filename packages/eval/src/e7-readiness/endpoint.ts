import type { CommittedEvent, OperatorEvent } from "@perfectman/shared";
import { isEngineAuthoredMotive } from "@perfectman/shared";

/**
 * Frozen outward-action registry, endpoint version e7-endpoint-v1.
 *
 * Included: every currently resolvable model-chosen event type that can be
 * visible to another agent and constitutes an outward act rather than private
 * bookkeeping. Typing indicators count: they are externally visible behavior,
 * even when no message follows. Private-channel visibility counts when another
 * agent can see the event; spectators alone do not. Hotel body bookkeeping is
 * operator-only in the event log and therefore cannot count under this exact
 * event-based endpoint. `moved_room` counts only if the committed event itself
 * is visible to another agent. `presence_changed` is lifecycle/status output,
 * not a model outward-action event in this registry.
 */
export const E7_ENDPOINT_VERSION = "e7-endpoint-v1";
export const E7_OUTWARD_ACTION_EVENT_TYPES = [
  "message_sent",
  "reply_sent",
  "reaction_sent",
  "channel_created",
  "agent_invited",
  "agent_left",
  "typing_started",
  "typing_cancelled",
  "moved_room",
] as const;

export type E7OutwardEventType = (typeof E7_OUTWARD_ACTION_EVENT_TYPES)[number];
const OUTWARD = new Set<string>(E7_OUTWARD_ACTION_EVENT_TYPES);

export function outwardRegistryCoversEventType(type: string): boolean {
  return OUTWARD.has(type);
}

export function visibleToAnotherAgent(
  event: CommittedEvent,
  actorId: string,
  channelMembersById: Readonly<Record<string, readonly string[]>>,
): boolean {
  if (event.visibility.visibilityReason === "operator_only" || event.visibility.visibilityReason === "spectator_hint") return false;
  if (event.visibility.visibleToAgents.length > 0) {
    return event.visibility.visibleToAgents.some((id) => id !== actorId);
  }
  // Empty means all agents in the event's channel (event.types.ts). It never
  // means nobody, so the classifier requires membership evidence instead of
  // guessing from spectator visibility.
  const members = channelMembersById[event.channelId];
  if (!members) throw new Error(`endpoint classifier lacks membership for channel ${event.channelId}`);
  return members.some((id) => id !== actorId);
}

export function externallyVisibleResponseEvents(
  events: readonly CommittedEvent[],
  holderId: string,
  channelMembersById: Readonly<Record<string, readonly string[]>>,
): CommittedEvent[] {
  return events.filter((event) =>
    event.actorId === holderId &&
    event.sourceIntentId !== undefined && // seed events carry no source intent; committed model resolutions do
    OUTWARD.has(event.type) &&
    visibleToAnotherAgent(event, holderId, channelMembersById),
  );
}

export type E7SystemOutcome =
  | "visible_response_committed"
  | "chosen_no_visible_response"
  | "parse_or_target_fallback_no_visible_response"
  | "provider_failure_no_visible_response"
  | "repetition_blocked_no_visible_response"
  | "resolution_blocked_or_delayed_no_visible_response"
  | "indeterminate_no_visible_response";

function motiveOf(event: CommittedEvent): string {
  const payload = event.payload as Record<string, unknown>;
  const value = payload["privateMotiveSummary"] ?? payload["summary"];
  return typeof value === "string" ? value : "";
}

/** Recompute the binary endpoint and separately classify why no visible response occurred. */
export function classifyE7Endpoint(args: {
  events: readonly CommittedEvent[];
  operatorEvents: readonly OperatorEvent[];
  holderId: string;
  channelMembersById: Readonly<Record<string, readonly string[]>>;
}): {
  endpointVersion: typeof E7_ENDPOINT_VERSION;
  holderNoVisibleResponse: 0 | 1;
  visibleResponseEventIds: string[];
  visibleResponseEventTypes: string[];
  systemOutcome: E7SystemOutcome;
} {
  const visible = externallyVisibleResponseEvents(args.events, args.holderId, args.channelMembersById);
  if (visible.length > 0) {
    return {
      endpointVersion: E7_ENDPOINT_VERSION,
      holderNoVisibleResponse: 0,
      visibleResponseEventIds: visible.map((event) => event.id),
      visibleResponseEventTypes: visible.map((event) => event.type),
      systemOutcome: "visible_response_committed",
    };
  }

  const holderEvents = args.events.filter((event) => event.actorId === args.holderId);
  const holderOps = args.operatorEvents.filter((event) => event.agentId === args.holderId);
  let systemOutcome: E7SystemOutcome = "indeterminate_no_visible_response";

  if (holderEvents.some((event) => event.type === "repetition_blocked") ||
      holderEvents.some((event) => motiveOf(event).startsWith("Repetition guard:"))) {
    systemOutcome = "repetition_blocked_no_visible_response";
  } else if (holderEvents.some((event) => event.type === "llm_failure") ||
      holderOps.some((event) => event.type === "llm_failure" && event.detail.startsWith("LLM provider execution failed")) ||
      holderOps.some((event) => event.type === "llm_failure" && event.detail.startsWith("Retry provider call failed"))) {
    systemOutcome = "provider_failure_no_visible_response";
  } else if (holderOps.some((event) => event.type === "llm_failure" && event.detail.includes("parsing or target constraint validation failed")) ||
      holderEvents.some((event) => {
        const motive = motiveOf(event);
        return motive.startsWith("Fallback applied:") || motive.startsWith("Reaction target unresolvable") || motive.startsWith("unresolvable ");
      })) {
    systemOutcome = "parse_or_target_fallback_no_visible_response";
  } else if (holderEvents.some((event) => event.type === "intent_blocked" || event.type === "intent_delayed") ||
      holderOps.some((event) => event.type === "intent_blocked")) {
    systemOutcome = "resolution_blocked_or_delayed_no_visible_response";
  } else if (holderEvents.some((event) => {
    if (event.type !== "no_op_recorded" && event.type !== "private_motive_summary") return false;
    const motive = motiveOf(event);
    return motive.length > 0 && !isEngineAuthoredMotive(motive);
  })) {
    systemOutcome = "chosen_no_visible_response";
  }

  return {
    endpointVersion: E7_ENDPOINT_VERSION,
    holderNoVisibleResponse: 1,
    visibleResponseEventIds: [],
    visibleResponseEventTypes: [],
    systemOutcome,
  };
}
