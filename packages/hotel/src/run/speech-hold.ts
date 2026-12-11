import type { GuardKind, ResolvedBody } from "@perfectman/server/hotel";
import type { ActionIntent, AgentState, BodyHandleMap, BodyIntent, CommittedEvent, SimulationEvent, SpaceView } from "@perfectman/shared";
import type { PlannedCommand } from "../embodiment/types.js";
import { chebyshev } from "../space/geometry.js";
import { SAY_CLEAR_TILES } from "../space/hearing.js";
import type { Clock } from "../clock/clock.js";
import type { RunState } from "../director/index.js";
import type { ScopedMirror } from "../space/scoped-mirror.js";
import type { Logger } from "../util/log.js";

import {
  DEFERRED_TYPING_HEAD_START_MS,
  MAX_HELD_REWALKS,
  REWALK_GRACE_MS,
  type PendingSpeech,
} from "./run-core.js";

type EarshotCounters = {
  approaches: number;
  drops: number;
  stripped: number;
  dropped: Map<string, number>;
};

/** Everything the held-speech seam reads or mutates outside its own pending map. */
export type SpeechHoldDeps = {
  runId: number;
  clock: Clock;
  logger: Logger;
  earshot: EarshotCounters;
  guardHits: Map<GuardKind, number>;
  space: ScopedMirror;
  state(): RunState;
  gatewayStopTyping(ref: string): void;
  gatewayNoteConsult(ref: string, startedAt: number, force: boolean): void;
  portResolveDeferred(ref: string, intent: ActionIntent): Promise<{ committedEvents: SimulationEvent[] }>;
  agentState(ref: string): Promise<AgentState | null>;
  planFor(
    ref: string,
    agentState: AgentState,
    committedEvents: CommittedEvent[],
    space: SpaceView,
    carried?: { intent?: ActionIntent; bodyIntent: BodyIntent; handles: BodyHandleMap },
  ): PlannedCommand[];
  appendBodyEvent(type: SimulationEvent["type"], agentId: string, payload: SimulationEvent["payload"], visible: boolean): Promise<void>;
  noteSpoken(ref: string, intent: ActionIntent | undefined, events: ReadonlyArray<Pick<SimulationEvent, "actorId" | "type" | "payload">>): void;
};

/**
 * Held speech (`move_then_speak`). The pending map is owned here; walking,
 * typing, planning and committing stay behind injected callbacks.
 */
export class SpeechHold {
  private readonly pending = new Map<string, PendingSpeech>();

  constructor(private readonly deps: SpeechHoldDeps) {}

  /**
   * The resolver held the line back until the speaker reaches the addressee
   * (`ResolvedBody.deferral`). The hotel keeps it; the walk's arrival releases it
   * through `resolveDeferred`, and a deadline drops it (embodiment.md 6.3).
   */
  hold(ref: string, intent: ActionIntent, deferral: NonNullable<ResolvedBody["deferral"]>, cmds: PlannedCommand[]): void {
    this.dropPending(ref);
    const walkPlans = new Set<string>();
    for (const c of cmds) if (c.cmd === "walk" && c.plan) walkPlans.add(c.plan);
    if (walkPlans.size === 0) {
      // No walk was planned (no free tile beside the addressee, or no way there): nothing will bring the speaker, so the line is not held for the whole grace.
      // If the two have come within earshot since the line was decided it is said now; otherwise it is dropped, and counted.
      const gap = this.gapTo(ref, deferral.targetRef);
      if (gap !== undefined && gap <= SAY_CLEAR_TILES) {
        this.pending.set(ref, { intent, targetRef: deferral.targetRef, walkPlans, timer: this.deps.clock.setTimer(() => undefined, 0), rewalks: 0 });
        void this.release(ref);
      } else void this.dropSpeech(ref, intent.id, gap === undefined ? "left_room" : "no_walk");
      return;
    }
    this.deps.earshot.approaches++;
    const wait = Math.max(0, deferral.expiresAt - this.deps.clock.now());
    const timer = this.deps.clock.setTimer(() => void this.expireSpeech(ref, intent.id), wait);
    this.pending.set(ref, { intent, targetRef: deferral.targetRef, walkPlans, timer, rewalks: 0 });
    // The typing bubble would hang over a walk; it comes back at arrival.
    this.deps.gatewayStopTyping(ref);
  }

  /**
   * A line that is not said because its speaker never got within earshot of the addressee (errata P7): counted by why (`earshot_drops_<why>`) and logged as the
   * operator's `body_blocked` with `not_in_earshot` and the why as its detail. `no_walk`: nothing could be planned; `expired`: the walk did not end in time;
   * `moved_off`: the addressee kept walking away; `left_room`: they are no longer in the room.
   */
  private async dropSpeech(ref: string, intentId: string, why: "no_walk" | "expired" | "moved_off" | "left_room"): Promise<void> {
    this.deps.earshot.drops++;
    this.deps.earshot.dropped.set(why, (this.deps.earshot.dropped.get(why) ?? 0) + 1);
    await this.deps.appendBodyEvent("body_blocked", ref, { intentId, reasons: [{ code: "not_in_earshot", part: "speech", detail: why }] }, false);
  }

  dropPending(ref: string): PendingSpeech | undefined {
    const held = this.pending.get(ref);
    held?.timer.cancel();
    this.pending.delete(ref);
    return held;
  }

  /** Cancel every held line during teardown. */
  clear(): void {
    for (const ref of [...this.pending.keys()]) this.dropPending(ref);
  }

  /** Whether this arrival completes the walk carrying a held line. */
  carriesWalk(ref: string, planId: string): boolean {
    return this.pending.get(ref)?.walkPlans.has(planId) === true;
  }

  private async expireSpeech(ref: string, intentId: string): Promise<void> {
    const held = this.pending.get(ref);
    if (held?.intent.id !== intentId) return;
    const gap = this.gapTo(ref, held.targetRef);
    // The speaker is within earshot by now, whatever the walk's own arrival said: the line is said, not dropped.
    if (gap !== undefined && gap <= SAY_CLEAR_TILES) return this.release(ref);
    // The walk did not end in time (it was replaced, or slow): one more walk before the line is given up, if the addressee is in the room and still out of earshot.
    if (gap !== undefined && (await this.rewalk(ref, held))) return;
    if (this.pending.get(ref) !== held) return;
    this.pending.delete(ref);
    await this.dropSpeech(ref, intentId, gap === undefined ? "left_room" : "expired");
  }

  /** Tiles between the speaker and the person a held line is for; undefined when they are not in the same room. */
  private gapTo(ref: string, targetRef: string): number | undefined {
    const room = this.deps.space.view(ref, this.deps.clock.now())?.room;
    const me = room?.occupants.find((o) => o.ref === ref);
    const them = room?.occupants.find((o) => o.ref === targetRef);
    return me && them ? chebyshev(me.tile, them.tile) : undefined;
  }

  /**
   * The walk was planned toward where the addressee stood, and they may have moved since. The line goes out only when
   * the speaker is within the say radius of them now (the same measure as at commit); if not, the walk is planned again
   * a bounded number of times, and a line whose addressee left the room or keeps moving off is dropped like an expired one.
   */
  private async rewalk(ref: string, held: PendingSpeech): Promise<boolean> {
    if (held.rewalks >= MAX_HELD_REWALKS) return false;
    const now = this.deps.clock.now();
    const space = this.deps.space.view(ref, now);
    const state = await this.deps.agentState(ref);
    if (!space || !state || this.pending.get(ref) !== held) return false;
    held.rewalks++;
    const cmds = this.deps.planFor(ref, state, [], space, { intent: held.intent, bodyIntent: { order: "move_then_speak", move: { kind: "approach", target: "p1", band: "personal" } }, handles: { p1: { kind: "person", ref: held.targetRef } } });
    let walking = false;
    for (const c of cmds) {
      if (c.cmd === "walk" && c.plan) {
        held.walkPlans.add(c.plan);
        walking = true;
      }
    }
    if (!walking) return false;
    this.deps.earshot.approaches++;
    held.timer.cancel();
    held.timer = this.deps.clock.setTimer(() => void this.expireSpeech(ref, held.intent.id), REWALK_GRACE_MS);
    return true;
  }

  async release(ref: string): Promise<void> {
    const waiting = this.pending.get(ref);
    const state = this.deps.state();
    if (!waiting || state === "stopping" || state === "ended") {
      this.dropPending(ref);
      return;
    }
    const gap = this.gapTo(ref, waiting.targetRef);
    if (gap === undefined || gap > SAY_CLEAR_TILES) {
      if (gap !== undefined && (await this.rewalk(ref, waiting))) return;
      this.dropPending(ref);
      await this.dropSpeech(ref, waiting.intent.id, gap === undefined ? "left_room" : "moved_off");
      return;
    }
    const held = this.dropPending(ref);
    if (!held) return;
    // Typing again, so the line lands after the persona's delay, as any other reply.
    // The walk already cost the time a typing bubble would: the line lands right away.
    this.deps.gatewayNoteConsult(ref, this.deps.clock.now() - DEFERRED_TYPING_HEAD_START_MS, true);
    try {
      const resolved = await this.deps.portResolveDeferred(ref, held.intent);
      if (resolved.committedEvents.some((e) => e.type === "repetition_blocked")) this.deps.guardHits.set("held_repeat", (this.deps.guardHits.get("held_repeat") ?? 0) + 1);
      this.deps.noteSpoken(ref, held.intent, resolved.committedEvents);
      if (!resolved.committedEvents.some((e) => e.type === "message_sent" || e.type === "reply_sent")) this.deps.gatewayStopTyping(ref);
    } catch (err) {
      this.deps.gatewayStopTyping(ref);
      this.deps.logger.warn("deferred line not resolved", { run: this.deps.runId, agent: ref, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
