import type { ActionIntent } from "@perfectman/shared";
import type { ResolvedBody } from "@perfectman/server/hotel";
import type { PlannedCommand } from "../embodiment/types.js";
import type { SidecarEndReason } from "../director/index.js";
import {
  RunCore,
  type PendingSpeech,
  type RunDeps,
  type RunStartParams,
  type StopOptions,
} from "./run-core.js";
import { RunDramaOps } from "./run-drama.js";
import { RunTeardownOps } from "./run-teardown.js";
import { SpeechHold } from "./speech-hold.js";
import type { ScenarioBody } from "./scenario-body.js";

export type {
  Arrival,
  PrepareResult,
  RunDeps,
  RunLink,
  RunStartParams,
  RunTiming,
  StopOptions,
} from "./run-core.js";
export {
  DEFAULT_ARRIVAL_STAGGER_MS,
  MAX_ACTOR_NAME_CHARS,
  actorNameError,
  arrivalSchedule,
  scenarioIdOf,
} from "./run-core.js";

type Slot<T> = {
  get(): T;
  set(value: T): void;
};

const slot = <T>(get: () => T, set: (value: T) => void): Slot<T> => ({ get, set });

/**
 * Public run shell. Lifecycle seams are composed objects with explicit
 * dependency surfaces; `RunCore` keeps orchestration and shared run state.
 */
export class Run extends RunCore {
  private readonly speech: SpeechHold;
  private readonly dramaOps: RunDramaOps;
  private readonly teardownOps: RunTeardownOps;

  constructor(params: RunStartParams, deps: RunDeps) {
    super(params, deps);

    this.speech = new SpeechHold({
      runId: this.id,
      clock: deps.clock,
      logger: deps.logger,
      earshot: this.earshot,
      guardHits: this.guardHits,
      space: this.space,
      state: () => this.state,
      gatewayStopTyping: (ref) => this.gateway.stopTyping(ref),
      gatewayNoteConsult: (ref, startedAt, force) => this.gateway.noteConsult(ref, startedAt, force),
      portResolveDeferred: (ref, intent) => this.port.resolveDeferred(ref, intent),
      agentState: async (ref) => {
        const handle = this.handle;
        return handle ? await handle.repositories.agentStateRepo.get(handle.simulationId, ref) : null;
      },
      planFor: (ref, state, events, space, carried) => this.planFor(ref, state, events, space, carried),
      appendBodyEvent: (type, agentId, payload, visible) => this.appendBodyEvent(type, agentId, payload, visible),
      noteSpoken: (ref, intent, events) => this.noteSpoken(ref, intent, events),
    });

    const dramaDeps = {
      runId: this.id,
      params,
      runDeps: deps,
      body: slot(() => this.body, (value: ScenarioBody) => { this.body = value; }),
      director: slot(() => this.director, (value) => { this.director = value; }),
      sheet: slot(() => this.sheet, (value) => { this.sheet = value; }),
      sheetFallback: slot(() => this.sheetFallback, (value) => { this.sheetFallback = value; }),
      beatPlayer: slot(() => this.beatPlayer, (value) => { this.beatPlayer = value; }),
      beatOutcomes: this.beatOutcomes,
      sceneStart: slot(() => this.sceneStart, (value) => { this.sceneStart = value; }),
      scene: slot(() => this.scene, (value) => { this.scene = value; }),
      spine: slot(() => this.spine, (value) => { this.spine = value; }),
      escalation: slot(() => this.escalation, (value) => { this.escalation = value; }),
      space: this.space,
      agents: this.agents,
      frames: this.frames,
      human: () => this.human,
      dramaSink: this.dramaSink,
      out: () => this.out,
    };
    this.dramaOps = new RunDramaOps(dramaDeps);

    this.teardownOps = new RunTeardownOps({
      runId: this.id,
      params,
      runDeps: deps,
      state: slot(() => this.state, (value) => { this.state = value; }),
      pendingEnd: slot(() => this.pendingEnd, (value) => { this.pendingEnd = value; }),
      drained: slot(() => this.drained, (value) => { this.drained = value; }),
      scriptScore: slot(() => this.scriptScore, (value) => { this.scriptScore = value; }),
      body: dramaDeps.body,
      handle: () => this.handle,
      port: () => this.port,
      gateway: () => this.gateway,
      executor: () => this.executor,
      breaker: () => this.breaker,
      beatPlayer: () => this.beatPlayer,
      sheet: () => this.sheet,
      unsubscribeBudget: () => this.unsubscribeBudget,
      arrivalTimers: this.arrivalTimers,
      pendingArrivals: this.pendingArrivals,
      arrivalChain: () => this.arrivalChain,
      loop: () => this.loop,
      cine: () => this.cine,
      trackSink: () => this.trackSink,
      guardLog: () => this.guardLog,
      dramaLog: () => this.dramaLog,
      human: () => this.human,
      bodyLog: () => this.bodyLog,
      dramaSink: this.dramaSink,
      playerMemory: () => this.playerMemory,
      meter: this.meter,
      chain: () => this.chain,
      pickNote: () => this.pickNote,
      narrator: () => this.narrator,
      spine: () => this.spine,
      escalation: () => this.escalation,
      scene: () => this.scene,
      sceneStart: () => this.sceneStart,
      agents: this.agents,
      space: this.space,
      eventSink: () => this.eventSink,
      frames: this.frames,
      startedAt: () => this.startedAt,
      beatOutcomes: this.beatOutcomes,
      sheetFallback: () => this.sheetFallback,
      earshot: this.earshot,
      speechClear: () => this.speech.clear(),
      walkOut: () => this.walkOut(),
      llmManifest: (chain) => this.llmManifest(chain),
      guardCounters: () => this.guardCounters(),
      onEnded: (reason) => deps.onEnded(this, reason),
    });
  }

  protected startDrama(): void {
    this.dramaOps.startDrama();
  }

  protected writeSheetIfMissing(): Promise<void> {
    return this.dramaOps.writeSheetIfMissing();
  }

  protected buildSheet(sheet: NonNullable<ScenarioBody["beat_sheet"]>) {
    return this.dramaOps.buildSheet(sheet);
  }

  protected startBeats(): void {
    this.dramaOps.startBeats();
  }

  protected startSpine(): void {
    this.dramaOps.startSpine();
  }

  protected holdSpeech(ref: string, intent: ActionIntent, deferral: NonNullable<ResolvedBody["deferral"]>, cmds: PlannedCommand[]): void {
    this.speech.hold(ref, intent, deferral, cmds);
  }

  protected dropPending(ref: string): PendingSpeech | undefined {
    return this.speech.dropPending(ref);
  }

  protected releaseSpeech(ref: string): Promise<void> {
    return this.speech.release(ref);
  }

  protected heldSpeechCarriesWalk(ref: string, planId: string): boolean {
    return this.speech.carriesWalk(ref, planId);
  }

  protected teardown(reason: SidecarEndReason, summary: string | undefined, opts: StopOptions): Promise<void> {
    return this.teardownOps.teardown(reason, summary, opts);
  }
}
