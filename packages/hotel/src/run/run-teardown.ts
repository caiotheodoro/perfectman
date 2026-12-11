import { scrubConfigForArtifact } from "@perfectman/server/hotel";
import type { CommittedEvent, ScriptScore } from "@perfectman/shared";
import { SCRIPT_NORMS, normsFor } from "@perfectman/shared";
import type { ConfiguredSimulationHandle } from "@perfectman/server/hotel";
import { bodyDigest } from "../authoring/authoring-service.js";
import { resolveRunDrama, summarizeRunDrama } from "../authoring/scenario-drama.js";
import { sleepOn, type TimerHandle } from "../clock/clock.js";
import type { RunState, SidecarEndReason } from "../director/index.js";
import type { WallClockPulseLoop } from "../clock/wall-clock-pulse-loop.js";
import type { BeatPlayer } from "../director/drama/index.js";
import type { CinematicDirector, TrackFileSink, Narrator } from "../director/cine/index.js";
import type { BodyExecutor } from "../embodiment/body-executor.js";
import type { DramaBody } from "../embodiment/drama-body.js";
import type { HumanBody } from "../embodiment/human/index.js";
import type { HotelGateway } from "../gateway/hotel-gateway.js";
import type { BreakerDriver } from "../llm/breaker.js";
import type { LlmChain } from "../llm/chain.js";
import type { LlmMeter } from "../llm/meter.js";
import type { NdjsonEventSink, ReplayManifest } from "./artifacts.js";
import { writeRunArtifacts } from "./artifacts.js";
import type { RunBodyLog } from "./body-log.js";
import type { RunDramaLog } from "./drama-log.js";
import type { FrameLogRecorder } from "./frame-log.js";
import type { GuardLog } from "./guard-log.js";
import type { PlayerMemory } from "./player-memory.js";
import { MEMORY_FLUSH_BOUND_MS, SPAWN_DEFAULTS, type RunDeps, type RunStartParams, type StopOptions } from "./run-core.js";
import type { RuntimePort } from "./runtime-port.js";
import type { ScenarioBody } from "./scenario-body.js";
import { scriptLikenessManifest } from "./scene-recorder.js";
import type { SceneRecorder, SceneSpine } from "./scene-recorder.js";
import type { SheetRuntime } from "./sheet-run.js";
import type { SpineEscalation } from "./spine-escalation.js";
import type { ScopedMirror } from "../space/scoped-mirror.js";

type Slot<T> = {
  get(): T;
  set(value: T): void;
};

type ActorEntry = { name: string; spawned: boolean; gone: boolean };

/** Explicit state and callbacks used by teardown and its summary-counter builders. */
export type RunTeardownDeps = {
  runId: number;
  params: RunStartParams;
  runDeps: RunDeps;
  state: Slot<RunState>;
  pendingEnd: Slot<SidecarEndReason | undefined>;
  drained: Slot<boolean>;
  scriptScore: Slot<ScriptScore | undefined>;
  body: Slot<ScenarioBody>;
  handle(): ConfiguredSimulationHandle | undefined;
  port(): RuntimePort | undefined;
  gateway(): HotelGateway | undefined;
  executor(): BodyExecutor | undefined;
  breaker(): BreakerDriver | undefined;
  beatPlayer(): BeatPlayer | undefined;
  sheet(): SheetRuntime | undefined;
  unsubscribeBudget(): (() => void) | undefined;
  arrivalTimers: Set<TimerHandle>;
  pendingArrivals: Set<string>;
  arrivalChain(): Promise<void>;
  loop(): WallClockPulseLoop | undefined;
  cine(): CinematicDirector | undefined;
  trackSink(): TrackFileSink | undefined;
  guardLog(): GuardLog | undefined;
  dramaLog(): RunDramaLog | undefined;
  human(): HumanBody | undefined;
  bodyLog(): RunBodyLog | undefined;
  dramaSink: DramaBody;
  playerMemory(): PlayerMemory | undefined;
  meter: LlmMeter;
  chain(): LlmChain | undefined;
  pickNote(): { model: string; tier: string; actors: number } | undefined;
  narrator(): Narrator | undefined;
  spine(): SceneSpine | undefined;
  escalation(): SpineEscalation | undefined;
  scene(): SceneRecorder | undefined;
  sceneStart(): number;
  agents: ReadonlyMap<string, ActorEntry>;
  space: ScopedMirror;
  eventSink(): NdjsonEventSink | undefined;
  frames: FrameLogRecorder;
  startedAt(): number;
  beatOutcomes: { played: number; dropped: Map<string, number> };
  sheetFallback(): string | undefined;
  earshot: { approaches: number; drops: number; stripped: number; dropped: Map<string, number> };
  speechClear(): void;
  walkOut(): Promise<void>;
  llmManifest(chain: LlmChain): NonNullable<ReplayManifest["llm"]>;
  guardCounters(): Record<string, number>;
  onEnded(reason: SidecarEndReason): void;
};

/** Run teardown and its score counters behind an explicit dependency object. */
export class RunTeardownOps {
  constructor(private readonly deps: RunTeardownDeps) {}

  async teardown(reason: SidecarEndReason, summary: string | undefined, opts: StopOptions): Promise<void> {
    const { deps } = this;
    const { link, clock, hotel } = deps.runDeps;
    const mirror = deps.space;
    deps.state.set("stopping");
    deps.pendingEnd.set(reason);
    try {
      deps.breaker()?.dispose();
      deps.beatPlayer()?.stop();
      deps.sheet()?.stop();
      deps.unsubscribeBudget()?.();
      // Nobody walks in after a stop; one already spawning is waited for (bounded), so the walk-out below sees it.
      for (const timer of deps.arrivalTimers) timer.cancel();
      deps.arrivalTimers.clear();
      deps.pendingArrivals.clear();
      await Promise.race([deps.arrivalChain(), sleepOn(clock, (deps.runDeps.timing?.spawnTimeoutMs ?? SPAWN_DEFAULTS.spawnTimeoutMs) + 500)]);
      deps.speechClear();
      deps.drained.set((await deps.loop()?.stop()) ?? true);
      // The film plays out its buffer only when the scenario ended itself; an admin stop closes it now.
      const cine = deps.cine();
      if (cine && link.connected) await cine.stop(reason, reason === "completed");
      else await cine?.stop(reason, false);
      await deps.trackSink()?.flush();
      await deps.guardLog()?.flush();
      await deps.dramaLog()?.flush();
      deps.human()?.dispose();
      await deps.bodyLog()?.flush();

      // Walk-out (bounded). When the hotel ended the run it walks them out itself; a dead link cannot.
      if (!opts.byHotel && link.connected) await deps.walkOut();
      deps.gateway()?.dispose();
      deps.executor()?.dispose();
      deps.dramaSink.dispose();

      let events: CommittedEvent[] = [];
      try {
        events = (await deps.port()?.getEvents()) ?? [];
        await deps.port()?.stop();
      } catch (err) {
        deps.runDeps.logger.warn("runtime stop failed", { run: deps.runId, error: err instanceof Error ? err.message : String(err) });
      }
      // The people's rows are saved before the run is closed (bounded: a slow hotel does not hold the stop).
      const playerMemory = deps.playerMemory();
      if (playerMemory) {
        await Promise.race([playerMemory.flush().catch(() => 0), sleepOn(clock, MEMORY_FLUSH_BOUND_MS)]);
      }
      const m = deps.meter.snapshot();
      const sl = this.scoreScene();
      deps.scriptScore.set(sl);
      const chain = deps.chain();
      const pickNote = deps.pickNote();
      if (chain) deps.runDeps.logger.info("run llm usage", { run: deps.runId, calls: m.calls, costUsd: m.costUsd, p50Ms: m.p50Ms, p95Ms: m.p95Ms, ...(pickNote ? { pickedTier: pickNote.tier } : {}), ...(sl ? { scriptLikeness: sl.score } : {}), chain: chain.snapshot() });
      if (sl) deps.runDeps.logger.info("run script likeness", { run: deps.runId, ...scriptLikenessManifest(sl), ...(deps.spine() ? { spineStep: deps.spine()?.step } : {}) });
      try {
        const sheet = deps.sheet();
        const body = deps.body.get();
        const spine = deps.spine();
        const escalation = deps.escalation();
        const narrator = deps.narrator();
        const written = await writeRunArtifacts(hotel.dataDir, deps.runId, events, deps.frames.log, {
          run: deps.runId,
          simulationId: deps.handle()?.simulationId ?? `hotel-run-${deps.runId}`,
          scenarioVersion: deps.params.scenarioVersion,
          scenarioSha256: bodyDigest(body ? scrubConfigForArtifact(body.config) : null),
          finalState: opts.interrupted ? "interrupted" : reason === "failed" ? "failed" : "ended",
          stopReason: opts.interrupted ? "sidecar_shutdown" : reason,
          startedAt: deps.startedAt(),
          mode: deps.params.mode,
          home: deps.params.room,
          actors: Object.fromEntries([...deps.agents.keys()].flatMap((ref) => {
            const id = mirror.avatarId(ref);
            return id === undefined ? [] : [[ref, id] as const];
          })),
          endedAt: clock.now(),
          pulse: deps.port()?.pulseIndex() ?? 0,
          ...(chain ? { llm: deps.llmManifest(chain) } : {}),
          ...(sl ? { script_likeness: scriptLikenessManifest(sl) } : {}),
          ...(spine ? { scene_spine: { step: spine.step, advances: spine.advances.map((a) => ({ step: a.step, at_ms: a.atMs, via: a.via })), ...(escalation ? { unlocks: escalation.manifest(deps.sceneStart()) } : {}) } } : {}),
          counters: { llm_calls: m.calls, llm_failures: m.failures, ...(chain?.counters() ?? {}), ...deps.guardCounters(), ...this.scriptScoreCounters(), ...(narrator ? { narrator_calls: narrator.calls, narrator_fallbacks: narrator.fallbacks, narrator_repaired: narrator.repaired } : {}), undelivered_committed: deps.gateway()?.undeliveredCommitted ?? 0, commands_sent: deps.executor()?.stats.sent ?? 0, ...this.scriptCounters(), ...this.bodyCounters() },
          drama: summarizeRunDrama(resolveRunDrama(body)),
          ...(sheet && body.beat_sheet ? { beat_sheet: { ...(body.beat_sheet.generated_by ? { generated_by: { model: body.beat_sheet.generated_by.model, cost_usd: body.beat_sheet.generated_by.cost_usd, ms: body.beat_sheet.generated_by.ms, ...(body.beat_sheet.generated_by.mock ? { mock: true as const } : {}) } } : {}), arc: body.beat_sheet.arc, ...sheet.summary() } } : {}),
          ...(deps.drained.get() ? {} : { dirty: true as const }),
        }, deps.eventSink());
        await link.registerArtifacts(deps.runId, written);
        // The run can be shown again (D39): the admin's panel gets its Replay button.
        link.send({ t: "ui_push", run: deps.runId, to: { admin: deps.params.admin.id }, ui: { k: "replay_ready", run: deps.runId } });
      } catch (err) {
        deps.runDeps.logger.warn("artifacts not written", { run: deps.runId, error: err instanceof Error ? err.message : String(err) });
      }
      await deps.handle()?.close();
    } finally {
      deps.runDeps.drama?.hub.detach(deps.runId);
      for (const ref of deps.agents.keys()) mirror.unregisterActor(ref);
      link.untrackRun(deps.runId);
      deps.state.set(reason === "failed" ? "failed" : "ended");
      // An interrupted run says nothing: a run_end would read as a deliberate stop. The hotel marks it `interrupted` itself
      // (grace expiry, or the next hello_ack that does not resume it; D41).
      if (!opts.byHotel && !opts.interrupted) link.send({ t: "run_end", run: deps.runId, reason, ...(summary ? { summary } : {}) });
      deps.onEnded(reason);
    }
  }

  /** The run's script-likeness as flat counters (`script_likeness_score`, `_percentile`, one per sub-score) and how far the scene spine got. */
  scriptScoreCounters(): Record<string, number> {
    const { deps } = this;
    const out: Record<string, number> = {};
    const sl = deps.scriptScore.get();
    if (sl) {
      out["script_likeness_score"] = Math.round(sl.score);
      out["script_likeness_percentile"] = Math.round(sl.percentile);
      for (const [k, v] of Object.entries(sl.sub)) out[`script_likeness_${k}`] = Math.round(v);
    }
    const spine = deps.spine();
    if (spine) {
      out["scene_spine_step"] = spine.step;
      out["scene_spine_released"] = spine.advances.filter((a) => a.via === "released").length;
    }
    return out;
  }

  /** The score of what the actors said and did this run against the norms from real plays; undefined when there was nothing to score or no norms for the language. */
  private scoreScene(): ScriptScore | undefined {
    const { deps } = this;
    const scene = deps.scene();
    const body = deps.body.get();
    if (!scene || !body || scene.turns.length === 0) return undefined;
    try {
      const language = body.config.agents[0]?.promptProfile.language === "en" ? "en" : "pt";
      if (!normsFor(SCRIPT_NORMS, language)) return undefined;
      return scene.score({ norms: SCRIPT_NORMS, language, medium: deps.params.mode === "cinematic" ? "CINEMA" : "THEATRE", frames: deps.frames.log.frames, startedAt: deps.sceneStart() });
    } catch (err) {
      deps.runDeps.logger.warn("script likeness not scored", { run: deps.runId, error: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  }

  /**
   * The script's and the film's drops as flat counters for the run summary (`replay.json`): authored beats played, dropped, and dropped for each reason
   * (`beats_dropped_veto_cooldown`), and the cinematic buffer's drops by reason (`cine_dropped_stale`). The two lists are separate: a track `drop` is a buffer
   * item (a walk, a door, a hug that waited too long to be filmed; its command still went out), never an authored beat.
   */
  scriptCounters(): Record<string, number> {
    const { deps } = this;
    const out: Record<string, number> = {};
    const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const dropped = [...deps.beatOutcomes.dropped.values()].reduce((a, b) => a + b, 0);
    const sheet = deps.sheet();
    if (sheet) Object.assign(out, sheet.counters());
    else if (deps.sheetFallback() !== undefined) out["beat_sheet_fallback"] = 1;
    if (deps.beatPlayer()) {
      out["beats_played"] = deps.beatOutcomes.played;
      out["beats_dropped"] = dropped;
      for (const [why, n] of deps.beatOutcomes.dropped) out[`beats_dropped_${key(why)}`] = n;
    }
    for (const e of deps.cine()?.track.entries ?? []) if (e.k === "drop") out[`cine_dropped_${key(e.why)}`] = (out[`cine_dropped_${key(e.why)}`] ?? 0) + 1;
    return out;
  }

  /**
   * The body's own counters for the run summary (errata P7), only the ones that are not zero: grievance raised from talk (`grievance_raised`, by kind), the
   * refusals told to the model (`act_blocked_notes`), lines walked to their addressee (`earshot_approaches`) or dropped for want of one (`earshot_drops`,
   * `earshot_drops_<why>`), unknown body handles stripped from a block that kept the rest (`unknown_ref_stripped`), and walks the hotel found no route for
   * (`no_route_retries` to the nearest reachable tile, `no_route_dropped` when none was).
   */
  bodyCounters(): Record<string, number> {
    const { deps } = this;
    const all: Record<string, number> = { ...deps.dramaSink.counters(), earshot_approaches: deps.earshot.approaches, earshot_drops: deps.earshot.drops, unknown_ref_stripped: deps.earshot.stripped, ...deps.executor()?.routeCounters() };
    for (const [why, n] of deps.earshot.dropped) all[`earshot_drops_${why}`] = n;
    return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0));
  }
}
