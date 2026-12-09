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

import { RunSpeechOps } from "./speech-hold.js";

export abstract class RunDramaOps extends RunSpeechOps {
  /**
   * The drama director of this run (packet P2): built whenever the manager gives the run a host, and inert until the link
   * negotiated `drama.v1` and the hotel said the room's state. The scenario's `drama` block, or free play without one, is its law.
   */
  protected override startDrama(): void {
    // Whether the scene has the conservative default, an author's block, `off` or none is told once, here and in the run summary.
    this.d.logger.info("scenario drama", { run: this.id, ...summarizeRunDrama(resolveRunDrama(this.body)) });
    const host = this.d.drama;
    if (!host) return;
    const world = mirrorWorld(this.space, () => [...this.agents].filter(([, a]) => !a.gone).map(([ref]) => ref), () => this.d.clock.now());
    this.director = new DramaDirector({
      run: this.id,
      clock: this.d.clock,
      link: host.link,
      world,
      scenario: resolveRunDrama(this.body),
      session: host.hub.lastSession ?? null,
      logger: this.d.logger,
      record: this.frames.record,
    });
    // One mechanism: the hub hands every frame of this run to the director first, then to the planner side (ledger, reactions, memory of acts).
    host.hub.attach(this.id, composeDramaSinks(...(this.human && this.human.likeness > 0 ? [this.director, this.dramaSink, this.human.sink] : [this.director, this.dramaSink])));
  }

  /**
   * A scenario compiled without a beat sheet (an older version, or the director step was off, timed out or failed at compile) gets one now when a model is
   * configured, inside the 25 s the contract allows; the run launches only after. Nothing here can fail the run: the reason is kept for `beat_sheet_fallback`.
   */
  protected override async writeSheetIfMissing(): Promise<void> {
    if (this.body.beat_sheet) return;
    const drama = resolveRunDrama(this.body);
    const wrote = await ensureSheet(this.body, { hotel: this.d.hotel, drama, hasDirector: this.d.drama !== undefined, logger: this.d.logger, run: this.id });
    this.body = wrote.body;
    if (wrote.fallback) this.sheetFallback = wrote.fallback;
  }

  /** The sheet and everything it needs from this run, built once the director and the body's executor exist. */
  protected override buildSheet(sheet: NonNullable<ScenarioBody["beat_sheet"]>): SheetRuntime {
    const cast = this.body.config.agents;
    return new SheetRuntime(sheet, {
      run: this.id,
      clock: this.d.clock,
      rng: this.d.rng,
      logger: this.d.logger,
      view: (ref, now) => this.space.view(ref, now),
      send: (cmds) => this.out.send(cmds),
      isOwn: (ref) => this.agents.has(ref),
      isGone: (ref) => this.agents.get(ref)?.gone === true || this.dramaSink.isDead(ref),
      port: () => this.director,
      drama: resolveRunDrama(this.body),
      wireOf: (ref) => this.space.avatarId(ref),
      walkCloser: (actor, target) => {
        const cmds = this.dramaSink.approach(actor, target, this.space.view(actor, this.d.clock.now())?.room, this.d.rng);
        if (cmds.length > 0) this.out.send(cmds);
        return cmds.length > 0;
      },
      record: (kind, data) => this.frames.record("out", this.params.room === undefined ? undefined : String(this.params.room), kind, data),
      ...(this.d.sheetCamera ? { camera: (intent: CameraIntent, beat: Extract<SheetBeat, { kind: "camera" }>) => this.d.sheetCamera?.(this.id, intent, beat) } : {}),
      names: new Map(cast.map((a) => [a.id, a.promptProfile.displayName])),
      language: cast[0]?.promptProfile.language === "en" ? "en" : "pt-BR",
    });
  }

  /** `beat_sheet_fallback`: the scene plays the generic spine, and says why (Contract A: no sheet, a sheet that did not hold, a generator that failed or timed out). */
  protected logSheetFallback(): void {
    const reason = this.sheetFallback ?? this.body.beat_sheet_error ?? sheetIneligible(this.body, resolveRunDrama(this.body), this.director !== undefined) ?? "absent";
    this.sheetFallback = reason;
    this.d.logger.warn("beat_sheet_fallback", { run: this.id, reason });
  }

  /**
   * The scenario's script starts when the cast is in and the run is live: its seconds count from here. Each beat goes through the director as a
   * scenario-origin act, so every gate still applies (SCN-3, SCN-4); nothing is played when drama is not negotiated, and a replay builds no player.
   */
  protected override startBeats(): void {
    if (this.sheet) {
      // Contract A: the scene's sheet is its script. The generic spine does not start (startSpine), the sheet's acts and cuts go through the same gates as any authored beat.
      try {
        this.sheet.start();
        this.space.setCraft((agent, now) => this.sheet?.craft(agent, now));
        const climax = this.body.beat_sheet?.arc.climax_at_ms;
        this.d.logger.info("beat sheet", { run: this.id, beats: this.body.beat_sheet?.beats.length, climax_at_ms: climax, generated_by: this.body.beat_sheet?.generated_by?.model });
        return;
      } catch (err) {
        // A sheet that cannot start is no reason to lose the scene: the spine plays instead.
        this.sheet.stop();
        this.sheet = undefined;
        this.director?.releaseSheetHold();
        this.sheetFallback = `error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200);
      }
    }
    this.logSheetFallback();
    const beats = this.body.beats ?? [];
    if (!this.director || beats.length === 0) return;
    const startedAt = this.d.clock.now();
    this.startBeatCraft(beats, startedAt);
    this.beatPlayer = new BeatPlayer({
      clock: this.d.clock,
      startedAt,
      port: () => this.director,
      beats,
      drama: resolveRunDrama(this.body),
      wireOf: (ref) => this.space.avatarId(ref),
      walkCloser: (actor, target) => {
        const cmds = this.dramaSink.approach(actor, target, this.space.view(actor, this.d.clock.now())?.room, this.d.rng);
        if (cmds.length > 0) this.out.send(cmds);
        return cmds.length > 0;
      },
      logger: this.d.logger,
      onReport: (r) => {
        if (r.outcome === "played") this.beatOutcomes.played += 1;
        else this.beatOutcomes.dropped.set(r.why, (this.beatOutcomes.dropped.get(r.why) ?? 0) + 1);
        this.d.logger.info("authored beat", { run: this.id, beat: r.beat.id, kind: r.beat.kind, outcome: r.outcome, why: r.why, ...(r.detail ? { detail: r.detail } : {}) });
      },
    });
    this.beatPlayer.start();
  }

  /**
   * The scene spine (docs/plans/script-likeness.md): a scene with no authored beats gets a four-step arc worked out here, once, from what its
   * scenario already carries, shown to each actor as one steering note while its step is current. Inert when the scene has beats (their own
   * craft feed owns the slot), when drama is off or not negotiated (the notes ride the drama block of the prompt), with one actor, or with
   * `PERFECTMAN_SCENE_SPINE=0`. The recorder runs either way: it is what the run's script-likeness score is read from.
   */
  protected override startSpine(): void {
    const cast = this.body.config.agents;
    this.sceneStart = this.d.clock.now();
    this.scene = new SceneRecorder(cast.map((a) => a.promptProfile.displayName));
    if (!sceneSpineEnabled() || !this.director || (this.body.beats ?? []).length > 0 || resolveRunDrama(this.body).off || this.sheet !== undefined) return;
    const language = cast[0]?.promptProfile.language === "en" ? "en" : "pt-BR";
    const built = buildSceneSpine({
      language,
      situation: cast[0]?.promptProfile.scenarioContext?.roomContext,
      cast: cast.map((a) => ({ id: a.id, name: a.promptProfile.displayName, objective: a.promptProfile.hiddenObjective })),
    });
    if (!built) return;
    // Errata P8: the turn and the decision open the ladder for a cast that was heard heating up (`PERFECTMAN_SPINE_ESCALATE=0` leaves the spine as it was).
    const escalation = spineEscalateEnabled() ? new SpineEscalation(this.dramaSink, built, language) : undefined;
    this.spine = new SceneSpine(built, this.scene, this.sceneStart, escalation?.onAdvance);
    const spine = this.spine;
    escalation?.attach(spine);
    this.escalation = escalation;
    this.space.setCraft((agent, now) => {
      const note = spine.textFor(agent, now);
      return escalation ? escalation.craftFor(agent, note) : note;
    });
    this.d.logger.info("scene spine", { run: this.id, steps: built.steps.length, roles: built.roles, escalate: escalation !== undefined });
  }

  /**
   * The slim KB's runtime feed (packages/kb README): when `PERFECTMAN_KB_CRAFT=1` (off by default, and independent of the draft prompt) and
   * `PERFECTMAN_KB_SLIM` points at a slim file, each authored beat that stands for a tactic gets up to two short style lines in the run's own
   * language, worked out here once and shown to that beat's actor only while the beat is near. Kept in memory for the run: never in the body,
   * the frame log or an artifact. Flag off, no file, no line in the run's language, or a file that does not read: nothing happens and no prompt changes.
   */
  protected startBeatCraft(beats: readonly ScenarioBeat[], startedAt: number): void {
    if (!beatCraftEnabled()) return;
    const kb = loadSlimKbFromEnv({ warn: (message) => this.d.logger.warn(message) });
    if (!kb) return;
    const language = this.body.config.agents[0]?.promptProfile.language === "en" ? "en" : "pt-BR";
    const craft = BeatCraft.build(beats, kb, { language, cast: this.body.config.agents.length });
    if (!craft) return;
    this.space.setCraft((agent, now) => craft.textFor(agent, now - startedAt));
    this.d.logger.info("beat craft", { run: this.id, beats: craft.size });
  }
}
