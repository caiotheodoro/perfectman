import { beatCraftEnabled, loadSlimKbFromEnv } from "@perfectman/server/hotel";
import type { CameraIntent, SheetBeat } from "@perfectman/shared";
import { BeatCraft } from "@perfectman/shared";
import type { ScenarioBeat } from "../authoring/scenario-beats.js";
import { resolveRunDrama, summarizeRunDrama } from "../authoring/scenario-drama.js";
import { BeatPlayer, DramaDirector, composeDramaSinks, mirrorWorld } from "../director/drama/index.js";
import type { ScenarioBody } from "./scenario-body.js";
import { SceneRecorder, SceneSpine, buildSceneSpine, sceneSpineEnabled } from "./scene-recorder.js";
import { SheetRuntime, ensureSheet, sheetIneligible } from "./sheet-run.js";
import { SpineEscalation, spineEscalateEnabled } from "./spine-escalation.js";
import type { HumanBody } from "../embodiment/human/index.js";
import type { DramaBody } from "../embodiment/drama-body.js";
import type { GatewayExecutor } from "../gateway/hotel-gateway.js";
import type { FrameLogRecorder } from "./frame-log.js";
import type { RunDeps, RunStartParams } from "./run-core.js";
import type { ScopedMirror } from "../space/scoped-mirror.js";

type Slot<T> = {
  get(): T;
  set(value: T): void;
};

type ActorEntry = { name: string; spawned: boolean; gone: boolean };

/** Explicit state and callbacks used by the drama, beat-sheet and spine seam. */
export type RunDramaDeps = {
  runId: number;
  params: RunStartParams;
  runDeps: RunDeps;
  body: Slot<ScenarioBody>;
  director: Slot<DramaDirector | undefined>;
  sheet: Slot<SheetRuntime | undefined>;
  sheetFallback: Slot<string | undefined>;
  beatPlayer: Slot<BeatPlayer | undefined>;
  beatOutcomes: { played: number; dropped: Map<string, number> };
  sceneStart: Slot<number>;
  scene: Slot<SceneRecorder | undefined>;
  spine: Slot<SceneSpine | undefined>;
  escalation: Slot<SpineEscalation | undefined>;
  space: ScopedMirror;
  agents: ReadonlyMap<string, ActorEntry>;
  frames: FrameLogRecorder;
  human(): HumanBody | undefined;
  dramaSink: DramaBody;
  out(): GatewayExecutor;
};

/** Drama startup and scripted-scene startup behind an explicit dependency object. */
export class RunDramaOps {
  constructor(private readonly deps: RunDramaDeps) {}

  /**
   * The drama director of this run (packet P2): built whenever the manager gives the run a host, and inert until the link
   * negotiated `drama.v1` and the hotel said the room's state. The scenario's `drama` block, or free play without one, is its law.
   */
  startDrama(): void {
    const { deps } = this;
    // Whether the scene has the conservative default, an author's block, `off` or none is told once, here and in the run summary.
    deps.runDeps.logger.info("scenario drama", { run: deps.runId, ...summarizeRunDrama(resolveRunDrama(deps.body.get())) });
    const host = deps.runDeps.drama;
    if (!host) return;
    const world = mirrorWorld(deps.space, () => [...deps.agents].filter(([, a]) => !a.gone).map(([ref]) => ref), () => deps.runDeps.clock.now());
    const director = new DramaDirector({
      run: deps.runId,
      clock: deps.runDeps.clock,
      link: host.link,
      world,
      scenario: resolveRunDrama(deps.body.get()),
      session: host.hub.lastSession ?? null,
      logger: deps.runDeps.logger,
      record: deps.frames.record,
    });
    deps.director.set(director);
    const human = deps.human();
    // One mechanism: the hub hands every frame of this run to the director first, then to the planner side (ledger, reactions, memory of acts).
    host.hub.attach(deps.runId, composeDramaSinks(...(human && human.likeness > 0 ? [director, deps.dramaSink, human.sink] : [director, deps.dramaSink])));
  }

  /**
   * A scenario compiled without a beat sheet (an older version, or the director step was off, timed out or failed at compile) gets one now when a model is
   * configured, inside the 25 s the contract allows; the run launches only after. Nothing here can fail the run: the reason is kept for `beat_sheet_fallback`.
   */
  async writeSheetIfMissing(): Promise<void> {
    const { deps } = this;
    const body = deps.body.get();
    if (body.beat_sheet) return;
    const drama = resolveRunDrama(body);
    const wrote = await ensureSheet(body, { hotel: deps.runDeps.hotel, drama, hasDirector: deps.runDeps.drama !== undefined, logger: deps.runDeps.logger, run: deps.runId });
    deps.body.set(wrote.body);
    if (wrote.fallback) deps.sheetFallback.set(wrote.fallback);
  }

  /** The sheet and everything it needs from this run, built once the director and the body's executor exist. */
  buildSheet(sheet: NonNullable<ScenarioBody["beat_sheet"]>): SheetRuntime {
    const { deps } = this;
    const cast = deps.body.get().config.agents;
    return new SheetRuntime(sheet, {
      run: deps.runId,
      clock: deps.runDeps.clock,
      rng: deps.runDeps.rng,
      logger: deps.runDeps.logger,
      view: (ref, now) => deps.space.view(ref, now),
      send: (cmds) => deps.out().send(cmds),
      isOwn: (ref) => deps.agents.has(ref),
      isGone: (ref) => deps.agents.get(ref)?.gone === true || deps.dramaSink.isDead(ref),
      port: () => deps.director.get(),
      drama: resolveRunDrama(deps.body.get()),
      wireOf: (ref) => deps.space.avatarId(ref),
      walkCloser: (actor, target) => {
        const cmds = deps.dramaSink.approach(actor, target, deps.space.view(actor, deps.runDeps.clock.now())?.room, deps.runDeps.rng);
        if (cmds.length > 0) deps.out().send(cmds);
        return cmds.length > 0;
      },
      record: (kind, data) => deps.frames.record("out", deps.params.room === undefined ? undefined : String(deps.params.room), kind, data),
      ...(deps.runDeps.sheetCamera ? { camera: (intent: CameraIntent, beat: Extract<SheetBeat, { kind: "camera" }>) => deps.runDeps.sheetCamera?.(deps.runId, intent, beat) } : {}),
      names: new Map(cast.map((a) => [a.id, a.promptProfile.displayName])),
      language: cast[0]?.promptProfile.language === "en" ? "en" : "pt-BR",
    });
  }

  /** `beat_sheet_fallback`: the scene plays the generic spine, and says why (Contract A: no sheet, a sheet that did not hold, a generator that failed or timed out). */
  private logSheetFallback(): void {
    const { deps } = this;
    const reason = deps.sheetFallback.get() ?? deps.body.get().beat_sheet_error ?? sheetIneligible(deps.body.get(), resolveRunDrama(deps.body.get()), deps.director.get() !== undefined) ?? "absent";
    deps.sheetFallback.set(reason);
    deps.runDeps.logger.warn("beat_sheet_fallback", { run: deps.runId, reason });
  }

  /**
   * The scenario's script starts when the cast is in and the run is live: its seconds count from here. Each beat goes through the director as a
   * scenario-origin act, so every gate still applies (SCN-3, SCN-4); nothing is played when drama is not negotiated, and a replay builds no player.
   */
  startBeats(): void {
    const { deps } = this;
    const existingSheet = deps.sheet.get();
    if (existingSheet) {
      // Contract A: the scene's sheet is its script. The generic spine does not start (startSpine), the sheet's acts and cuts go through the same gates as any authored beat.
      try {
        existingSheet.start();
        deps.space.setCraft((agent, now) => deps.sheet.get()?.craft(agent, now));
        const climax = deps.body.get().beat_sheet?.arc.climax_at_ms;
        deps.runDeps.logger.info("beat sheet", { run: deps.runId, beats: deps.body.get().beat_sheet?.beats.length, climax_at_ms: climax, generated_by: deps.body.get().beat_sheet?.generated_by?.model });
        return;
      } catch (err) {
        // A sheet that cannot start is no reason to lose the scene: the spine plays instead.
        existingSheet.stop();
        deps.sheet.set(undefined);
        deps.director.get()?.releaseSheetHold();
        deps.sheetFallback.set(`error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
      }
    }
    this.logSheetFallback();
    const beats = deps.body.get().beats ?? [];
    if (!deps.director.get() || beats.length === 0) return;
    const startedAt = deps.runDeps.clock.now();
    this.startBeatCraft(beats, startedAt);
    const beatPlayer = new BeatPlayer({
      clock: deps.runDeps.clock,
      startedAt,
      port: () => deps.director.get(),
      beats,
      drama: resolveRunDrama(deps.body.get()),
      wireOf: (ref) => deps.space.avatarId(ref),
      walkCloser: (actor, target) => {
        const cmds = deps.dramaSink.approach(actor, target, deps.space.view(actor, deps.runDeps.clock.now())?.room, deps.runDeps.rng);
        if (cmds.length > 0) deps.out().send(cmds);
        return cmds.length > 0;
      },
      logger: deps.runDeps.logger,
      onReport: (r) => {
        if (r.outcome === "played") deps.beatOutcomes.played += 1;
        else deps.beatOutcomes.dropped.set(r.why, (deps.beatOutcomes.dropped.get(r.why) ?? 0) + 1);
        deps.runDeps.logger.info("authored beat", { run: deps.runId, beat: r.beat.id, kind: r.beat.kind, outcome: r.outcome, why: r.why, ...(r.detail ? { detail: r.detail } : {}) });
      },
    });
    deps.beatPlayer.set(beatPlayer);
    beatPlayer.start();
  }

  /**
   * The scene spine (docs/plans/script-likeness.md): a scene with no authored beats gets a four-step arc worked out here, once, from what its
   * scenario already carries, shown to each actor as one steering note while its step is current. Inert when the scene has beats (their own
   * craft feed owns the slot), when drama is off or not negotiated (the notes ride the drama block of the prompt), with one actor, or with
   * `PERFECTMAN_SCENE_SPINE=0`. The recorder runs either way: it is what the run's script-likeness score is read from.
   */
  startSpine(): void {
    const { deps } = this;
    const cast = deps.body.get().config.agents;
    const sceneStart = deps.runDeps.clock.now();
    deps.sceneStart.set(sceneStart);
    const scene = new SceneRecorder(cast.map((a) => a.promptProfile.displayName));
    deps.scene.set(scene);
    if (!sceneSpineEnabled() || !deps.director.get() || (deps.body.get().beats ?? []).length > 0 || resolveRunDrama(deps.body.get()).off || deps.sheet.get() !== undefined) return;
    const language = cast[0]?.promptProfile.language === "en" ? "en" : "pt-BR";
    const built = buildSceneSpine({
      language,
      situation: cast[0]?.promptProfile.scenarioContext?.roomContext,
      cast: cast.map((a) => ({ id: a.id, name: a.promptProfile.displayName, objective: a.promptProfile.hiddenObjective })),
    });
    if (!built) return;
    // Errata P8: the turn and the decision open the ladder for a cast that was heard heating up (`PERFECTMAN_SPINE_ESCALATE=0` leaves the spine as it was).
    const escalation = spineEscalateEnabled() ? new SpineEscalation(deps.dramaSink, built, language) : undefined;
    const spine = new SceneSpine(built, scene, sceneStart, escalation?.onAdvance);
    deps.spine.set(spine);
    escalation?.attach(spine);
    deps.escalation.set(escalation);
    deps.space.setCraft((agent, now) => {
      const note = spine.textFor(agent, now);
      return escalation ? escalation.craftFor(agent, note) : note;
    });
    deps.runDeps.logger.info("scene spine", { run: deps.runId, steps: built.steps.length, roles: built.roles, escalate: escalation !== undefined });
  }

  /**
   * The slim KB's runtime feed (packages/kb README): when `PERFECTMAN_KB_CRAFT=1` (off by default, and independent of the draft prompt) and
   * `PERFECTMAN_KB_SLIM` points at a slim file, each authored beat that stands for a tactic gets up to two short style lines in the run's own
   * language, worked out here once and shown to that beat's actor only while the beat is near. Kept in memory for the run: never in the body,
   * the frame log or an artifact. Flag off, no file, no line in the run's language, or a file that does not read: nothing happens and no prompt changes.
   */
  private startBeatCraft(beats: readonly ScenarioBeat[], startedAt: number): void {
    const { deps } = this;
    if (!beatCraftEnabled()) return;
    const kb = loadSlimKbFromEnv({ warn: (message) => deps.runDeps.logger.warn(message) });
    if (!kb) return;
    const language = deps.body.get().config.agents[0]?.promptProfile.language === "en" ? "en" : "pt-BR";
    const craft = BeatCraft.build(beats, kb, { language, cast: deps.body.get().config.agents.length });
    if (!craft) return;
    deps.space.setCraft((agent, now) => craft.textFor(agent, now - startedAt));
    deps.runDeps.logger.info("beat craft", { run: deps.runId, beats: craft.size });
  }
}
