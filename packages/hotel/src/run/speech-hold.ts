import type { ActionEmotions, ActionIntent, AgentRuntimeInput, AgentState, BlockedReason, BodyHandleMap, BodyIntent, CommittedEvent, Memory, PairedActAbortedPayload, RoomId, SimulationEvent, SpaceView, SpeechMode } from "@perfectman/shared";
import { BeatCraft, SCRIPT_NORMS, normsFor } from "@perfectman/shared";
import type { ScriptScore } from "@perfectman/shared";
import {
  AgentRuntime,
  MockLLMProvider,
  PromptBuilder,
  applySeeds,
  buildConfiguredSimulation,
  beatCraftEnabled,
  createLLMProvider,
  loadSlimKbFromEnv,
  scrubConfigForArtifact,
} from "@perfectman/server/hotel";
import type { AgentCommitInfo, BuiltPrompt, ConfiguredSimulationHandle, GuardKind, HotelSimulationOptions, LLMConfig, LLMProvider, OnConsult, ResolvedBody, SimulationAppConfig } from "@perfectman/server/hotel";
import { join } from "node:path";
import { MockActMemory, withMockBody } from "../llm/mock-body.js";
import type { MockDrama } from "../llm/mock-body.js";
import { WallClockPulseLoop } from "../clock/wall-clock-pulse-loop.js";
import type { Clock, TimerHandle } from "../clock/clock.js";
import { sleepOn } from "../clock/clock.js";
import { linksOf } from "../config.js";
import type { HotelConfig, ModelPrice } from "../config.js";
import { CinematicDirector, MirrorCineWorld, Narrator, TrackFileSink, moodOfState } from "../director/cine/index.js";
import type { CineConfig, NarratorLlm } from "../director/cine/index.js";
import type { HotelFrame, PauseCause, RunMode, RunState, SidecarEndReason, SidecarMsg } from "../director/index.js";
import { resolveRunDrama, summarizeRunDrama } from "../authoring/scenario-drama.js";
import type { ScenarioBeat } from "../authoring/scenario-beats.js";
import type { RunDrama } from "../authoring/scenario-drama.js";
import { BeatPlayer, DramaDirector, composeDramaSinks, mirrorWorld } from "../director/drama/index.js";
import type { DramaDecisionPort, DramaHost, SceneAdvance } from "../director/drama/index.js";
import { BodyExecutor } from "../embodiment/body-executor.js";
import type { PairInfo } from "../embodiment/body-executor.js";
import { DramaBody } from "../embodiment/drama-body.js";
import { chooseSpeechMode, leaveDirective, namedIn, noteExchange, planFacing, updateMemory } from "../embodiment/plan.js";
import { pickTile } from "../embodiment/tiles.js";
import type { PlannedCommand, PlannerMemory } from "../embodiment/types.js";
import { HotelGateway } from "../gateway/hotel-gateway.js";
import type { CastEntry, GatewayExecutor, GatewayTiming } from "../gateway/hotel-gateway.js";
import { GuestIngestor } from "../ingest/guest-ingestor.js";
import { BreakerDriver } from "../llm/breaker.js";
import { COST_HEADER, LlmChain } from "../llm/chain.js";
import { AMBIENT_QUIET_MS, GENERATE_DEADLINE_MS, hostLlmConfig, pingLlm } from "../llm/env.js";
import { LlmGovernor } from "../llm/governor.js";
import { NARRATOR_CHAIN_DEADLINE_MS, makeNarratorLlm } from "../llm/narrator-llm.js";
import type { RunNarratorLlm } from "../llm/narrator-llm.js";
import { EXPERIMENTAL_CAST_WARN } from "../llm/chain-config.js";
import type { ModelTier } from "../llm/chain-config.js";
import { pickTier, pricesWithPick, withPickedModel } from "../llm/run-model.js";
import type { PickedModel } from "../llm/run-model.js";
import { LlmMeter } from "../llm/meter.js";
import { narratorChainAuthorizer, personaChainEgressAuthorizer } from "../llm/provenance-egress.js";
import { HOUSE_RULES_VERSION } from "../llm/guards.js";
import { chebyshev, tileKey } from "../space/geometry.js";
import { SAY_CLEAR_TILES } from "../space/hearing.js";
import type { HotelSpaceMirror } from "../space/space-mirror.js";
import type { ScopedMirror } from "../space/scoped-mirror.js";
import type { Logger } from "../util/log.js";
import { bodyDigest } from "../authoring/authoring-service.js";
import { DRAMA_LOG_FILE, GUARD_LOG_FILE, NdjsonEventSink, TRACK_FILE, writeRunArtifacts } from "./artifacts.js";
import { RunDramaLog, dramaLogEnabled } from "./drama-log.js";
import { BODY_LOG_FILE, RunBodyLog, bodyLogEnabled } from "./body-log.js";
import { HUMAN_PLAN_PREFIX, HumanBody, resolveHumanLikeness, seedOf } from "../embodiment/human/index.js";
import { GuardLog, guardLogEnabled } from "./guard-log.js";
import type { ReplayManifest } from "./artifacts.js";
import { MEMORY_ID_PREFIX, PlayerMemory } from "./player-memory.js";
import { SceneRecorder, SceneSpine, buildSceneSpine, sceneSpineEnabled, scriptGuardEnabled, scriptLikenessManifest } from "./scene-recorder.js";
import { SpineEscalation, spineEscalateEnabled } from "./spine-escalation.js";
import { SheetRuntime, ensureSheet, sheetIneligible } from "./sheet-run.js";
import type { CameraIntent, SheetBeat } from "@perfectman/shared";
import type { MemoryStore } from "./player-memory.js";
import type { WrittenArtifacts } from "./artifacts.js";
import { FrameLogRecorder } from "./frame-log.js";
import { createRuntimePort } from "./runtime-port.js";
import type { RuntimePort } from "./runtime-port.js";
import { HOST_MODEL_PLACEHOLDER, parseScenarioBody } from "./scenario-body.js";
import type { ScenarioBody } from "./scenario-body.js";

import {
  DEFERRED_TYPING_HEAD_START_MS,
  MAX_HELD_REWALKS,
  REWALK_GRACE_MS,
  RunCore,
  type PendingSpeech,
} from "./run-core.js";

export abstract class RunSpeechOps extends RunCore {
  // ---- held speech (move_then_speak) ------------------------------------------

  /**
   * The resolver held the line back until the speaker reaches the addressee
   * (`ResolvedBody.deferral`). The hotel keeps it; the walk's arrival releases it
   * through `resolveDeferred`, and a deadline drops it (embodiment.md 6.3).
   */
  protected override holdSpeech(ref: string, intent: ActionIntent, deferral: NonNullable<ResolvedBody["deferral"]>, cmds: PlannedCommand[]): void {
    this.dropPending(ref);
    const walkPlans = new Set<string>();
    for (const c of cmds) if (c.cmd === "walk" && c.plan) walkPlans.add(c.plan);
    if (walkPlans.size === 0) {
      // No walk was planned (no free tile beside the addressee, or no way there): nothing will bring the speaker, so the line is not held for the whole grace.
      // If the two have come within earshot since the line was decided it is said now; otherwise it is dropped, and counted.
      const gap = this.gapTo(ref, deferral.targetRef);
      if (gap !== undefined && gap <= SAY_CLEAR_TILES) {
        this.pending.set(ref, { intent, targetRef: deferral.targetRef, walkPlans, timer: this.d.clock.setTimer(() => undefined, 0), rewalks: 0 });
        void this.releaseSpeech(ref);
      } else void this.dropSpeech(ref, intent.id, gap === undefined ? "left_room" : "no_walk");
      return;
    }
    this.earshot.approaches++;
    const wait = Math.max(0, deferral.expiresAt - this.d.clock.now());
    const timer = this.d.clock.setTimer(() => void this.expireSpeech(ref, intent.id), wait);
    this.pending.set(ref, { intent, targetRef: deferral.targetRef, walkPlans, timer, rewalks: 0 });
    // The typing bubble would hang over a walk; it comes back at arrival.
    this.gateway.stopTyping(ref);
  }

  /**
   * A line that is not said because its speaker never got within earshot of the addressee (errata P7): counted by why (`earshot_drops_<why>`) and logged as the
   * operator's `body_blocked` with `not_in_earshot` and the why as its detail. `no_walk`: nothing could be planned; `expired`: the walk did not end in time;
   * `moved_off`: the addressee kept walking away; `left_room`: they are no longer in the room.
   */
  protected async dropSpeech(ref: string, intentId: string, why: "no_walk" | "expired" | "moved_off" | "left_room"): Promise<void> {
    this.earshot.drops++;
    this.earshot.dropped.set(why, (this.earshot.dropped.get(why) ?? 0) + 1);
    await this.appendBodyEvent("body_blocked", ref, { intentId, reasons: [{ code: "not_in_earshot", part: "speech", detail: why }] }, false);
  }

  protected override dropPending(ref: string): PendingSpeech | undefined {
    const held = this.pending.get(ref);
    held?.timer.cancel();
    this.pending.delete(ref);
    return held;
  }

  protected async expireSpeech(ref: string, intentId: string): Promise<void> {
    const held = this.pending.get(ref);
    if (held?.intent.id !== intentId) return;
    const gap = this.gapTo(ref, held.targetRef);
    // The speaker is within earshot by now, whatever the walk's own arrival said: the line is said, not dropped.
    if (gap !== undefined && gap <= SAY_CLEAR_TILES) return this.releaseSpeech(ref);
    // The walk did not end in time (it was replaced, or slow): one more walk before the line is given up, if the addressee is in the room and still out of earshot.
    if (gap !== undefined && (await this.rewalk(ref, held))) return;
    if (this.pending.get(ref) !== held) return;
    this.pending.delete(ref);
    await this.dropSpeech(ref, intentId, gap === undefined ? "left_room" : "expired");
  }

  /** Tiles between the speaker and the person a held line is for; undefined when they are not in the same room. */
  protected gapTo(ref: string, targetRef: string): number | undefined {
    const room = this.space.view(ref, this.d.clock.now())?.room;
    const me = room?.occupants.find((o) => o.ref === ref);
    const them = room?.occupants.find((o) => o.ref === targetRef);
    return me && them ? chebyshev(me.tile, them.tile) : undefined;
  }

  /**
   * The walk was planned toward where the addressee stood, and they may have moved since. The line goes out only when
   * the speaker is within the say radius of them now (the same measure as at commit); if not, the walk is planned again
   * a bounded number of times, and a line whose addressee left the room or keeps moving off is dropped like an expired one.
   */
  protected async rewalk(ref: string, held: PendingSpeech): Promise<boolean> {
    const handle = this.handle;
    if (!handle || held.rewalks >= MAX_HELD_REWALKS) return false;
    const now = this.d.clock.now();
    const space = this.space.view(ref, now);
    const state = await handle.repositories.agentStateRepo.get(handle.simulationId, ref);
    if (!space || !state || this.pending.get(ref) !== held) return false;
    held.rewalks++;
    const cmds = this.planFor(ref, state, [], space, { intent: held.intent, bodyIntent: { order: "move_then_speak", move: { kind: "approach", target: "p1", band: "personal" } }, handles: { p1: { kind: "person", ref: held.targetRef } } });
    let walking = false;
    for (const c of cmds) {
      if (c.cmd === "walk" && c.plan) {
        held.walkPlans.add(c.plan);
        walking = true;
      }
    }
    if (!walking) return false;
    this.earshot.approaches++;
    held.timer.cancel();
    held.timer = this.d.clock.setTimer(() => void this.expireSpeech(ref, held.intent.id), REWALK_GRACE_MS);
    return true;
  }

  protected override async releaseSpeech(ref: string): Promise<void> {
    const waiting = this.pending.get(ref);
    if (!waiting || this.state === "stopping" || this.state === "ended") {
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
    this.gateway.noteConsult(ref, this.d.clock.now() - DEFERRED_TYPING_HEAD_START_MS, true);
    try {
      const resolved = await this.port.resolveDeferred(ref, held.intent);
      if (resolved.committedEvents.some((e) => e.type === "repetition_blocked")) this.guardHits.set("held_repeat", (this.guardHits.get("held_repeat") ?? 0) + 1);
      this.noteSpoken(ref, held.intent, resolved.committedEvents);
      if (!resolved.committedEvents.some((e) => e.type === "message_sent" || e.type === "reply_sent")) this.gateway.stopTyping(ref);
    } catch (err) {
      this.gateway.stopTyping(ref);
      this.d.logger.warn("deferred line not resolved", { run: this.id, agent: ref, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
