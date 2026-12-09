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

import { RunDramaOps } from "./run-drama.js";
import { MEMORY_FLUSH_BOUND_MS, SPAWN_DEFAULTS, type StopOptions } from "./run-core.js";

export abstract class RunTeardownOps extends RunDramaOps {
  protected override async teardown(reason: SidecarEndReason, summary: string | undefined, opts: StopOptions): Promise<void> {
    const { link, clock, hotel } = this.d;
    const mirror = this.space;
    this.state = "stopping";
    this.pendingEnd = reason;
    try {
      this.breaker?.dispose();
      this.beatPlayer?.stop();
      this.sheet?.stop();
      this.unsubscribeBudget?.();
      // Nobody walks in after a stop; one already spawning is waited for (bounded), so the walk-out below sees it.
      for (const timer of this.arrivalTimers) timer.cancel();
      this.arrivalTimers.clear();
      this.pendingArrivals.clear();
      await Promise.race([this.arrivalChain, sleepOn(clock, (this.d.timing?.spawnTimeoutMs ?? SPAWN_DEFAULTS.spawnTimeoutMs) + 500)]);
      for (const ref of [...this.pending.keys()]) this.dropPending(ref);
      this.drained = (await this.loop?.stop()) ?? true;
      // The film plays out its buffer only when the scenario ended itself; an admin stop closes it now.
      if (this.cine && link.connected) await this.cine.stop(reason, reason === "completed");
      else await this.cine?.stop(reason, false);
      await this.trackSink?.flush();
      await this.guardLog?.flush();
      await this.dramaLog?.flush();
      this.human?.dispose();
      await this.bodyLog?.flush();

      // Walk-out (bounded). When the hotel ended the run it walks them out itself; a dead link cannot.
      if (!opts.byHotel && link.connected) await this.walkOut();
      this.gateway?.dispose();
      this.executor?.dispose();
      this.dramaSink.dispose();

      let events: CommittedEvent[] = [];
      try {
        events = (await this.port?.getEvents()) ?? [];
        await this.port?.stop();
      } catch (err) {
        this.d.logger.warn("runtime stop failed", { run: this.id, error: err instanceof Error ? err.message : String(err) });
      }
      // The people's rows are saved before the run is closed (bounded: a slow hotel does not hold the stop).
      if (this.playerMemory) {
        await Promise.race([this.playerMemory.flush().catch(() => 0), sleepOn(clock, MEMORY_FLUSH_BOUND_MS)]);
      }
      const m = this.meter.snapshot();
      this.scriptScore = this.scoreScene();
      const sl = this.scriptScore;
      if (this.chain) this.d.logger.info("run llm usage", { run: this.id, calls: m.calls, costUsd: m.costUsd, p50Ms: m.p50Ms, p95Ms: m.p95Ms, ...(this.pickNote ? { pickedTier: this.pickNote.tier } : {}), ...(sl ? { scriptLikeness: sl.score } : {}), chain: this.chain.snapshot() });
      if (sl) this.d.logger.info("run script likeness", { run: this.id, ...scriptLikenessManifest(sl), ...(this.spine ? { spineStep: this.spine.step } : {}) });
      try {
        const written = await writeRunArtifacts(hotel.dataDir, this.id, events, this.frames.log, {
          run: this.id,
          simulationId: this.handle?.simulationId ?? `hotel-run-${this.id}`,
          scenarioVersion: this.params.scenarioVersion,
          scenarioSha256: bodyDigest(this.body ? scrubConfigForArtifact(this.body.config) : null),
          finalState: opts.interrupted ? "interrupted" : reason === "failed" ? "failed" : "ended",
          stopReason: opts.interrupted ? "sidecar_shutdown" : reason,
          startedAt: this.startedAt,
          mode: this.params.mode,
          home: this.params.room,
          actors: Object.fromEntries([...this.agents.keys()].flatMap((ref) => {
            const id = mirror.avatarId(ref);
            return id === undefined ? [] : [[ref, id] as const];
          })),
          endedAt: clock.now(),
          pulse: this.port?.pulseIndex() ?? 0,
          ...(this.chain ? { llm: this.llmManifest(this.chain) } : {}),
          ...(sl ? { script_likeness: scriptLikenessManifest(sl) } : {}),
          ...(this.spine ? { scene_spine: { step: this.spine.step, advances: this.spine.advances.map((a) => ({ step: a.step, at_ms: a.atMs, via: a.via })), ...(this.escalation ? { unlocks: this.escalation.manifest(this.sceneStart) } : {}) } } : {}),
          counters: { llm_calls: m.calls, llm_failures: m.failures, ...(this.chain?.counters() ?? {}), ...this.guardCounters(), ...this.scriptScoreCounters(), ...(this.narrator ? { narrator_calls: this.narrator.calls, narrator_fallbacks: this.narrator.fallbacks, narrator_repaired: this.narrator.repaired } : {}), undelivered_committed: this.gateway?.undeliveredCommitted ?? 0, commands_sent: this.executor?.stats.sent ?? 0, ...this.scriptCounters(), ...this.bodyCounters() },
          drama: summarizeRunDrama(resolveRunDrama(this.body)),
          ...(this.sheet && this.body.beat_sheet ? { beat_sheet: { ...(this.body.beat_sheet.generated_by ? { generated_by: { model: this.body.beat_sheet.generated_by.model, cost_usd: this.body.beat_sheet.generated_by.cost_usd, ms: this.body.beat_sheet.generated_by.ms, ...(this.body.beat_sheet.generated_by.mock ? { mock: true as const } : {}) } } : {}), arc: this.body.beat_sheet.arc, ...this.sheet.summary() } } : {}),
          ...(this.drained ? {} : { dirty: true as const }),
        }, this.eventSink);
        await link.registerArtifacts(this.id, written);
        // The run can be shown again (D39): the admin's panel gets its Replay button.
        link.send({ t: "ui_push", run: this.id, to: { admin: this.params.admin.id }, ui: { k: "replay_ready", run: this.id } });
      } catch (err) {
        this.d.logger.warn("artifacts not written", { run: this.id, error: err instanceof Error ? err.message : String(err) });
      }
      await this.handle?.close();
    } finally {
      this.d.drama?.hub.detach(this.id);
      for (const ref of this.agents.keys()) mirror.unregisterActor(ref);
      link.untrackRun(this.id);
      this.state = reason === "failed" ? "failed" : "ended";
      // An interrupted run says nothing: a run_end would read as a deliberate stop. The hotel marks it `interrupted` itself
      // (grace expiry, or the next hello_ack that does not resume it; D41).
      if (!opts.byHotel && !opts.interrupted) link.send({ t: "run_end", run: this.id, reason, ...(summary ? { summary } : {}) });
      this.d.onEnded(this, reason);
    }
  }

  /** The run's script-likeness as flat counters (`script_likeness_score`, `_percentile`, one per sub-score) and how far the scene spine got. */
  protected scriptScoreCounters(): Record<string, number> {
    const out: Record<string, number> = {};
    const sl = this.scriptScore;
    if (sl) {
      out["script_likeness_score"] = Math.round(sl.score);
      out["script_likeness_percentile"] = Math.round(sl.percentile);
      for (const [k, v] of Object.entries(sl.sub)) out[`script_likeness_${k}`] = Math.round(v);
    }
    if (this.spine) {
      out["scene_spine_step"] = this.spine.step;
      out["scene_spine_released"] = this.spine.advances.filter((a) => a.via === "released").length;
    }
    return out;
  }

  /** The score of what the actors said and did this run against the norms from real plays; undefined when there was nothing to score or no norms for the language. */
  protected scoreScene(): ScriptScore | undefined {
    const scene = this.scene;
    if (!scene || !this.body || scene.turns.length === 0) return undefined;
    try {
      const language = this.body.config.agents[0]?.promptProfile.language === "en" ? "en" : "pt";
      if (!normsFor(SCRIPT_NORMS, language)) return undefined;
      return scene.score({ norms: SCRIPT_NORMS, language, medium: this.params.mode === "cinematic" ? "CINEMA" : "THEATRE", frames: this.frames.log.frames, startedAt: this.sceneStart });
    } catch (err) {
      this.d.logger.warn("script likeness not scored", { run: this.id, error: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  }

  /**
   * The script's and the film's drops as flat counters for the run summary (`replay.json`): authored beats played, dropped, and dropped for each reason
   * (`beats_dropped_veto_cooldown`), and the cinematic buffer's drops by reason (`cine_dropped_stale`). The two lists are separate: a track `drop` is a buffer
   * item (a walk, a door, a hug that waited too long to be filmed; its command still went out), never an authored beat.
   */
  protected scriptCounters(): Record<string, number> {
    const out: Record<string, number> = {};
    const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const dropped = [...this.beatOutcomes.dropped.values()].reduce((a, b) => a + b, 0);
    if (this.sheet) Object.assign(out, this.sheet.counters());
    else if (this.sheetFallback !== undefined) out["beat_sheet_fallback"] = 1;
    if (this.beatPlayer) {
      out["beats_played"] = this.beatOutcomes.played;
      out["beats_dropped"] = dropped;
      for (const [why, n] of this.beatOutcomes.dropped) out[`beats_dropped_${key(why)}`] = n;
    }
    for (const e of this.cine?.track.entries ?? []) if (e.k === "drop") out[`cine_dropped_${key(e.why)}`] = (out[`cine_dropped_${key(e.why)}`] ?? 0) + 1;
    return out;
  }

  /**
   * The body's own counters for the run summary (errata P7), only the ones that are not zero: grievance raised from talk (`grievance_raised`, by kind), the
   * refusals told to the model (`act_blocked_notes`), lines walked to their addressee (`earshot_approaches`) or dropped for want of one (`earshot_drops`,
   * `earshot_drops_<why>`), unknown body handles stripped from a block that kept the rest (`unknown_ref_stripped`), and walks the hotel found no route for
   * (`no_route_retries` to the nearest reachable tile, `no_route_dropped` when none was).
   */
  protected bodyCounters(): Record<string, number> {
    const all: Record<string, number> = { ...this.dramaSink.counters(), earshot_approaches: this.earshot.approaches, earshot_drops: this.earshot.drops, unknown_ref_stripped: this.earshot.stripped, ...this.executor?.routeCounters() };
    for (const [why, n] of this.earshot.dropped) all[`earshot_drops_${why}`] = n;
    return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0));
  }
}
