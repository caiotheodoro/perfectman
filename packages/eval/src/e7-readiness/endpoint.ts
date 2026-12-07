import type { CommittedEvent, OperatorEvent } from "@perfectman/shared";
import { isEngineAuthoredMotive } from "@perfectman/shared";

/**
 * Frozen outward-action registry, endpoint version e7-endpoint-v2.
 *
 * The registry is system-level and event-schema explicit. It includes the
 * externally visible chat actions and the externally visible embodied/action
 * events the current hotel runtime can append. Visibility — not the presence
 * of `sourceIntentId` — decides whether the event is externally visible:
 * hotel embodiment outcomes are appended asynchronously by the physical
 * runner and do not carry `sourceIntentId`, while the resolver's bookkeeping
 * copy of a body command is operator-only. Thus the same type can be either a
 * visible embodied outcome or invisible bookkeeping, and this classifier reads
 * the committed visibility metadata rather than assuming either one.
 *
 * `presence_changed` is lifecycle/status output rather than an outward act;
 * `body_blocked` and `speech_deferred` are internal/resolver bookkeeping in
 * the current schema and are not outward committed acts. Seed events are
 * excluded by `visibilityReason: "scenario_seed"`, not by the absence of
 * intent linkage, because visible embodiment outcomes legitimately lack that
 * linkage.
 */
export const E7_ENDPOINT_VERSION = "e7-endpoint-v2";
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
  "body_arrived",
  "body_action_committed",
  "paired_act_aborted",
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

export type E7VisibleEventLinkage =
  | "direct_source_intent"
  | "embodiment_payload_intent"
  | "unlinked_runtime_visible_event";

export function visibleEventLinkage(event: CommittedEvent): E7VisibleEventLinkage {
  if (event.sourceIntentId !== undefined) return "direct_source_intent";
  const payload = event.payload as Record<string, unknown>;
  if (typeof payload["intentId"] === "string" || typeof payload["pairId"] === "string") return "embodiment_payload_intent";
  return "unlinked_runtime_visible_event";
}

function isScenarioSeed(event: CommittedEvent): boolean {
  return event.visibility.visibilityReason === "scenario_seed";
}

export function externallyVisibleResponseEvents(
  events: readonly CommittedEvent[],
  holderId: string,
  channelMembersById: Readonly<Record<string, readonly string[]>>,
): CommittedEvent[] {
  return events.filter((event) =>
    event.actorId === holderId &&
    !isScenarioSeed(event) &&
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
  visibleResponseLinkage: E7VisibleEventLinkage[];
  endpointConstruct: "system-level externally visible action after the forced consult; not a pure model-choice endpoint";
  systemOutcome: E7SystemOutcome;
} {
  const visible = externallyVisibleResponseEvents(args.events, args.holderId, args.channelMembersById);
  if (visible.length > 0) {
    return {
      endpointVersion: E7_ENDPOINT_VERSION,
      holderNoVisibleResponse: 0,
      visibleResponseEventIds: visible.map((event) => event.id),
      visibleResponseEventTypes: visible.map((event) => event.type),
      visibleResponseLinkage: visible.map(visibleEventLinkage),
      endpointConstruct: "system-level externally visible action after the forced consult; not a pure model-choice endpoint",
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
    visibleResponseLinkage: [],
    endpointConstruct: "system-level externally visible action after the forced consult; not a pure model-choice endpoint",
    systemOutcome,
  };
}
