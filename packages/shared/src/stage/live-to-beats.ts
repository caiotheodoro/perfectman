/**
 * A pulse, as the stage sees it.
 *
 * The live protocol delivers a pulse as three parallel maps — messages,
 * thinking, emotion — and the stage needs a sequence. The interesting decision
 * is what to do with an agent who thought something and said nothing: that is
 * the engine's whole claim, so it becomes its own beat rather than being
 * dropped for having no message attached.
 *
 * A speaker's own thinking rides along on their message instead, so the line
 * and what was behind it appear together.
 */
import type { LiveChannel, LiveEmotion, LiveMessage, LivePulseFrame, LiveThinking } from "../live/live-frame.types.js";
import { isEngineAuthoredMotive } from "../agent/engine-motive.js";
import type { RecordedEmotion } from "./emotion-face.js";
import { paginate, readingSeconds, type StageBeat, type StageThought } from "./beat.js";

/**
 * `event_visibility` fires for every committed event, including the engine's
 * own bookkeeping, so the stage has to say which of them a person in the room
 * would actually have witnessed.
 *
 * This is an allowlist on purpose. When it was a passthrough, a sixteen-turn
 * run with three spoken lines staged seventy-four of them: every recorded
 * motive, every no-op and every blocked repetition arrived as dialogue.
 */
type Staging = "speech" | "reaction" | "action" | "hidden";

const EVENT_STAGING: Record<string, Staging> = {
  message_sent: "speech",
  reply_sent: "speech",
  reaction_sent: "reaction",
  channel_created: "action",
  agent_joined: "action",
  agent_arrived: "action",
  agent_left: "action",
  agent_invited: "action",
  // The motive is the thought, and it reaches the stage through `thinking`.
  // Staging it again here would put a private sentence in a speech balloon.
  private_motive_summary: "hidden",
  // Silence is shown by the agent standing there saying nothing, not by an
  // event announcing it.
  no_op_recorded: "hidden",
  intent_delayed: "hidden",
  // Engine bookkeeping. Nobody in the room perceives it.
  repetition_blocked: "hidden",
  persona_provenance_blocked: "hidden",
  intent_blocked: "hidden",
  agent_state_snapshot: "hidden",
};

/** Unknown types are hidden rather than spoken — a new event type must opt in. */
export function stagingFor(eventType: string): Staging {
  return EVENT_STAGING[eventType] ?? "hidden";
}

/** Characters per balloon. Above this the text is split across beats. */
const BALLOON_PAGE = 150;

/** A thought is set larger than speech, so it fits fewer characters. */
const THOUGHT_PAGE = 120;

/** How long someone arriving, leaving or opening a room stays on stage. */
const STAGE_ACTION_SECONDS = 1.8;

const STAGE_ACTIONS: Record<string, "arrive" | "leave" | "invite"> = {
  agent_joined: "arrive",
  agent_arrived: "arrive",
  agent_left: "leave",
  agent_invited: "invite",
  channel_created: "invite",
};

/**
 * `LiveEmotion` is already curated down to valence, arousal and the top few
 * social emotions, which is exactly what `faceFor` reads. `energy` does not
 * survive the trip, so the `tired` face is unreachable from a live run.
 */
export function toRecordedEmotion(emotion: LiveEmotion | undefined): RecordedEmotion | undefined {
  if (!emotion) return undefined;
  const values: Record<string, number> = { valence: emotion.valence, arousal: emotion.arousal };
  for (const entry of emotion.top) values[entry.key] = entry.value;
  return {
    source: "snapshot",
    ...(emotion.top[0] ? { label: emotion.top[0].key } : {}),
    values,
  };
}

function toThought(thinking: LiveThinking | undefined): StageThought | undefined {
  if (!thinking) return undefined;
  const motive = thinking.privateMotiveSummary;
  // A parse failure or a budget gate is not a feeling. The engine writes those
  // in the same field, so they are filtered out rather than staged as thought.
  if (!motive || isEngineAuthoredMotive(motive)) return undefined;
  return {
    text: motive,
    ...(thinking.intentType ? { intentType: thinking.intentType } : {}),
    drivers: [...thinking.emotionDrivers, ...thinking.motivationDrivers],
  };
}

/** Everyone in the room except the actor, with whatever the pulse recorded about them. */
function reactionsIn(
  frame: LivePulseFrame,
  participantIds: readonly string[],
  actorId: string | undefined,
): Record<string, RecordedEmotion> | undefined {
  const reactions: Record<string, RecordedEmotion> = {};
  for (const id of participantIds) {
    if (id === actorId) continue;
    const emotion = toRecordedEmotion(frame.emotions[id]);
    if (emotion) reactions[id] = emotion;
  }
  return Object.keys(reactions).length > 0 ? reactions : undefined;
}

function membersOf(channels: readonly LiveChannel[], channelId: string): string[] {
  return channels.find((c) => c.id === channelId)?.memberAgentIds ?? [];
}

export type BeatContext = {
  channels: readonly LiveChannel[];
  /** Falls back to this when a beat's channel is unknown, e.g. a run-wide notice. */
  defaultChannelId: string;
};

export function pulseToBeats(frame: LivePulseFrame, context: BeatContext): StageBeat[] {
  const beats: StageBeat[] = [];
  const spoke = new Set<string>();

  for (const message of frame.messages) {
    const staging = stagingFor(message.eventType);
    if (staging === "hidden") continue;

    const emotion = toRecordedEmotion(frame.emotions[message.actorId]);
    const thought = toThought(frame.thinking[message.actorId]);
    const participantIds = membersOf(context.channels, message.channelId);
    const reactions = reactionsIn(frame, participantIds, message.actorId);

    if (staging === "action") {
      // A stage action is a movement, not a line: nobody said anything. The
      // display text on these events is the channel's name, and putting it in
      // a balloon read as the character saying "conversa_privada". The caption
      // tells the story; the beat holds only long enough to see who moved.
      beats.push({
        id: message.eventId,
        kind: "event",
        pulseIndex: frame.pulseIndex,
        channelId: message.channelId,
        actorId: message.actorId,
        text: "",
        audienceIds: message.visibleToAgents,
        participantIds,
        ...(emotion ? { emotion } : {}),
        ...(reactions ? { reactions } : {}),
        stageAction: { kind: STAGE_ACTIONS[message.eventType] ?? "invite", agentIds: [message.actorId] },
        duration: STAGE_ACTION_SECONDS,
        page: 0,
      });
      continue;
    }

    spoke.add(message.actorId);

    // A long line becomes several beats rather than one balloon that has to
    // cover the room. The page size is smaller than the video renderer's 220:
    // a balloon hangs above a figure's head and has a ceiling, where a caption
    // card in a 1080p frame does not.
    const pages = staging === "reaction" ? [message.text] : paginate(message.text, BALLOON_PAGE);
    pages.forEach((text, page) => {
      beats.push({
        id: pages.length > 1 ? `${message.eventId}:${page}` : message.eventId,
        kind: "message",
        pulseIndex: frame.pulseIndex,
        channelId: message.channelId,
        actorId: message.actorId,
        text,
        audienceIds: message.visibleToAgents,
        participantIds,
        ...(emotion ? { emotion } : {}),
        ...(reactions ? { reactions } : {}),
        duration: readingSeconds(text),
        page,
      });
    });

    // What they were actually after, after the line rather than over it.
    if (thought) {
      beats.push(
        ...thoughtBeats(thought, "aside", {
          idPrefix: message.eventId,
          pulseIndex: frame.pulseIndex,
          channelId: message.channelId,
          actorId: message.actorId,
          audienceIds: message.visibleToAgents,
          participantIds,
          emotion,
          reactions,
        }),
      );
    }
  }

  // An unfinished pulse can still commit a speaker's line. Do not stage their
  // intent as silence yet, or insert silence before later committed messages.
  if (frame.complete === false) return beats;

  // Whoever thought something and stayed quiet. This is the beat the frame log
  // could never show, and the reason the stage exists.
  for (const [agentId, thinking] of Object.entries(frame.thinking)) {
    if (spoke.has(agentId)) continue;
    const thought = toThought(thinking);
    if (!thought) continue;
    const emotion = toRecordedEmotion(frame.emotions[agentId]);
    const participantIds = membersOf(context.channels, context.defaultChannelId);
    beats.push(
      ...thoughtBeats(thought, "silence", {
        idPrefix: `${frame.pulseIndex}:silence:${agentId}`,
        pulseIndex: frame.pulseIndex,
        channelId: context.defaultChannelId,
        actorId: agentId,
        audienceIds: [],
        participantIds,
        emotion,
        reactions: reactionsIn(frame, participantIds, agentId),
      }),
    );
  }

  return beats;
}

/**
 * A thought, paginated the same way speech is. A model writes motives as long
 * as it likes and the bubble has a ceiling.
 */
function thoughtBeats(
  thought: StageThought,
  kind: "aside" | "silence",
  at: {
    idPrefix: string;
    pulseIndex: number;
    channelId: string;
    actorId: string;
    audienceIds: string[];
    participantIds: string[];
    emotion: RecordedEmotion | undefined;
    reactions: Record<string, RecordedEmotion> | undefined;
  },
): StageBeat[] {
  const pages = paginate(thought.text, THOUGHT_PAGE);
  return pages.map((text, page) => ({
    id: `${at.idPrefix}:thought:${page}`,
    kind,
    pulseIndex: at.pulseIndex,
    channelId: at.channelId,
    actorId: at.actorId,
    text: "",
    audienceIds: at.audienceIds,
    participantIds: at.participantIds,
    ...(at.emotion ? { emotion: at.emotion } : {}),
    ...(at.reactions ? { reactions: at.reactions } : {}),
    // Drivers belong with the last page, where the caption sits.
    thought: { ...thought, text, ...(page < pages.length - 1 ? { drivers: [] } : {}) },
    duration: readingSeconds(text),
    page,
  }));
}

/** Seeded history, so the stage does not open on an empty room. */
export function priorEventsToBeats(priorEvents: readonly LiveMessage[], context: BeatContext): StageBeat[] {
  return priorEvents
    .filter((message) => stagingFor(message.eventType) !== "hidden")
    .map((message) => ({
    id: message.eventId,
    kind: "message" as const,
    pulseIndex: -1,
    channelId: message.channelId,
    actorId: message.actorId,
    text: message.text,
    audienceIds: message.visibleToAgents,
    participantIds: membersOf(context.channels, message.channelId),
    duration: readingSeconds(message.text),
    page: 0,
  }));
}
