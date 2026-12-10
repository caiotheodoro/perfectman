import { LADDER_VERBS, ladderRung } from "@perfectman/shared";
import type { ActVerb } from "@perfectman/shared";

/**
 * The scenario `drama` block (docs/drama/act-contract.md section 7). `max_rung` is the highest ladder rung any act in the
 * scenario may reach; `may_target` the ordered pairs that may be the target of a rung 4 or higher act; `may_die` who a
 * `kill` or a standalone `die` may take; `permadeath` whether a killed actor stays gone at the scene cut. Refs are cast
 * names in the authoring form and agent ids (`person-N`) in the compiled body. `@human` is a reserved pseudo-ref: the
 * second element of a pair, or an entry of `may_die`, meaning any human in the room who opted in and answered the chip.
 */
export type ScenarioDrama = {
  max_rung: number;
  may_target: Array<[string, string]>;
  may_die: string[];
  permadeath: boolean;
  /**
   * The scene's one switch for acts on humans, as the hotel reads it (verb table rev 4: `DramaBlock.may_target_humans`, off by default there). The compile writes it explicitly
   * (`withHumansFlag`) so the hotel and the sidecar agree: `true` only when the scene opts in and exact `PERFECTMAN_HUMAN_TARGETS=1` permits it. Reading a body moves it into `drama_ext`, so the sidecar's
   * own `drama` stays these four keys.
   */
  may_target_humans?: boolean;
};

/** What the author writes: every key optional, `max_rung` also as a ladder verb id (`"slap"` means 4), refs by cast name. */
export type ScenarioFormDrama = {
  max_rung?: number | string;
  may_target?: Array<[string, string]>;
  may_die?: string[];
  permadeath?: boolean;
};

export const HUMAN_REF = "@human";

/**
 * What the sidecar reads beside the hotel's `drama` block and the hotel never sees (the hotel reads that block strictly: an unknown key makes the whole block invalid, so these
 * ride in the body as `drama_ext`). `may_target_humans` (default false): a human may be considered eligible for a consent prompt only when the scene explicitly writes true and the process explicitly sets `PERFECTMAN_HUMAN_TARGETS=1`. It never drops GATE-6 or the per-act consent chip; the player's Block, rate limits and cosmetic-only constraints still apply. False, malformed, or absent means no human targeting.
 * `pressure_floor`: the scene has a climax deadline (`climax_at_ms` on the scene clock, a beat sheet's `arc.climax_at_ms`), so the ladder's volition gets a floor that rises
 * toward it (`DramaTuning.pressure`); absent is free play, no floor. `max` caps the floor (default `DramaTuning.pressure.floor.max`).
 */
export type PressureFloor = { climax_at_ms: number; max?: number };
export type DramaExt = { may_target_humans?: boolean; pressure_floor?: PressureFloor };

/** The env switch that permits human-target eligibility for the whole process. Only exact `PERFECTMAN_HUMAN_TARGETS=1` permits it; absent, malformed, or any other value fails closed. */
export const HUMAN_TARGETS_ENV = "PERFECTMAN_HUMAN_TARGETS";

const MAX_CLIMAX_MS = 900_000;

/** No block (free play) and `drama:{}` read the same keys the same way (SCN-1, SCN-2): rungs 1 to 3 between actors, no kills. */
export const FREE_PLAY_DRAMA: ScenarioDrama = { max_rung: 3, may_target: [], may_die: [], permadeath: false };

/**
 * `drama: off` (the scenario's opt-out): no act of any kind is started, proposed or scripted. It is written as the
 * strictest block the hotel already reads (`max_rung` 0: not even a glare) plus the body's `drama_mode: "off"`, which only the sidecar reads
 * and which also shuts the off-ladder acts (cry, hug, storm off). The hotel, which ignores unknown body keys, sees an ordinary restrictive block.
 */
export const DRAMA_OFF: ScenarioDrama = { max_rung: 0, may_target: [], may_die: [], permadeath: false };

/**
 * How far a scene with no `drama` block may go: `glare`, `insult`, `shove` and `slap` (rungs 1 to 4). Never a `punch` or a `kill`, nobody may
 * die, there is no permadeath. Rungs 1 to 3 need no pair, so the ceiling is what makes the pairs below matter: rung 4 is the first that needs
 * `may_target` (SCN-3). This is a conservative product default, not the contract's free play (SCN-1, `max_rung` 3, which cannot slap).
 */
export const DEFAULT_SCENE_MAX_RUNG = 4;

/**
 * The block of a scene that declares none (the conservative default): every ordered pair of its bot actors may be the target of a rung 4 act,
 * `max_rung` is `DEFAULT_SCENE_MAX_RUNG`, nobody may die, there is no permadeath. A human is never in a pair (`@human` is not a ref here: a
 * slap at a person needs a block that says so). With fewer than two actors there is nobody to aim at and no block. It is the same strict shape
 * an author writes, so the sidecar's read (`cleanDrama`) and the hotel's (`parse_block`) take it as it is. An explicit block, even `{}`, or
 * `drama: off`, is never replaced by it: the callers use this only for a scene that wrote no `drama` key.
 */
export function defaultSceneDrama(actorIds: readonly string[]): ScenarioDrama | undefined {
  const ids = [...new Set(actorIds)];
  if (ids.length < 2) return undefined;
  const may_target: Array<[string, string]> = [];
  for (const a of ids) for (const b of ids) if (a !== b) may_target.push([a, b]);
  return { max_rung: DEFAULT_SCENE_MAX_RUNG, may_target, may_die: [], permadeath: false };
}

/** An act a script authors, as the block has to know it: who does it, the verb, and to whom (cast names or agent ids, whatever the block's refs are). */
export type AuthoredAct = { actor: string; verb: ActVerb; with?: string };

/**
 * The block a script of authored acts needs (GATE-5, SCN-3): `block` widened just enough that every one of `acts` passes the scenario gate and nothing else is looser. `max_rung`
 * rises to the highest ladder rung among them, a blow of rung 4 or more adds its `[actor, with]` pair to `may_target`, a `kill` adds its victim and a `die` its actor to `may_die`.
 * Never narrower than `block`; nothing is added for the verbs off the ladder (they need no block), and a pair or a victim already there is not repeated. The beat sheet's compile calls
 * it so a sheet-authored punch, kill or die is not refused by the hotel's own read of the same block for want of a pair the sheet implies.
 */
export function dramaForAuthoredActs(block: ScenarioDrama, acts: readonly AuthoredAct[]): ScenarioDrama {
  let max_rung = block.max_rung;
  const may_target = block.may_target.map(([a, v]): [string, string] => [a, v]);
  const may_die = [...block.may_die];
  for (const act of acts) {
    const rung = ladderRung(act.verb);
    if (rung !== undefined) max_rung = Math.max(max_rung, rung);
    if (rung !== undefined && rung >= 4 && act.with !== undefined && !may_target.some(([a, v]) => a === act.actor && v === act.with)) may_target.push([act.actor, act.with]);
    const victim = act.verb === "kill" ? act.with : act.verb === "die" ? act.actor : undefined;
    if (victim !== undefined && !may_die.includes(victim)) may_die.push(victim);
  }
  return { max_rung, may_target, may_die, permadeath: block.permadeath };
}

/** `drama: off` as an author or a body may write it: the word, any case, or `false`. */
export function isDramaOff(raw: unknown): boolean {
  return raw === false || (typeof raw === "string" && raw.trim().toLowerCase() === "off");
}

/** How a body's block came to be, for the run summary: written by the author, derived by `defaultSceneDrama`, or `off`. Absent is free play. */
export type DramaMode = "default" | "off";

export type DramaRow = { path: string; message: string };
export type DramaCompile = { drama?: ScenarioDrama; mode?: "off"; ext?: DramaExt; errors: DramaRow[]; warnings: DramaRow[] };

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** `pressure_floor` as an author or a body writes it; undefined when it is not one. */
function pressureOf(v: unknown): PressureFloor | undefined {
  if (!isRecord(v) || !isFiniteNumber(v["climax_at_ms"]) || v["climax_at_ms"] <= 0 || v["climax_at_ms"] > MAX_CLIMAX_MS) return undefined;
  const max = isFiniteNumber(v["max"]) && v["max"] > 0 && v["max"] <= 1 ? v["max"] : undefined;
  return { climax_at_ms: Math.round(v["climax_at_ms"]), ...(max !== undefined ? { max } : {}) };
}

/** `drama_ext` of a body, read strictly: a bad key is dropped, never a reason to loosen anything (an unreadable `may_target_humans` reads as the default). */
export function cleanDramaExt(raw: unknown): DramaExt | undefined {
  if (!isRecord(raw)) return undefined;
  const pressure = pressureOf(raw["pressure_floor"]);
  const ext: DramaExt = { ...(typeof raw["may_target_humans"] === "boolean" ? { may_target_humans: raw["may_target_humans"] } : {}), ...(pressure ? { pressure_floor: pressure } : {}) };
  return Object.keys(ext).length > 0 ? ext : undefined;
}

const KEYS = ["max_rung", "may_target", "may_die", "permadeath"] as const;
/** What a compiled body's block may carry beyond `KEYS` (the hotel's own switch, see `ScenarioDrama.may_target_humans`). */
const BODY_KEYS = [...KEYS, "may_target_humans"] as const;
/** The keys of the authoring form's `drama` that are not the hotel's block: they leave it for `drama_ext`. */
const EXT_KEYS = ["may_target_humans", "pressure_floor"] as const;
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The ladder verb ids are rungs 1 to 6 in order, so a verb id is its index plus one. */
function rungOf(value: unknown, allowVerb: boolean): number | undefined {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value <= 6 ? value : undefined;
  if (allowVerb && typeof value === "string") {
    const i = (LADDER_VERBS as readonly string[]).indexOf(value);
    return i < 0 ? undefined : i + 1;
  }
  return undefined;
}

/**
 * SCN-5, the form half. `cast` lists the cast names and, index for index, the agent ids they compile to. Errors and
 * warnings are `{path, message}` rows; a warning's message starts with its id (`drama.no_scene_cut`). `sceneCuts` is how
 * many scene cuts the scenario authors: the builder has no way to author one yet, so authoring passes 0 and every
 * scenario that can kill warns (SCN-6).
 */
export function compileDramaForm(raw: unknown, cast: { names: readonly string[]; ids: readonly string[] }, opts: { sceneCuts?: number } = {}): DramaCompile {
  const errors: DramaRow[] = [];
  const warnings: DramaRow[] = [];
  if (isDramaOff(raw)) return { drama: DRAMA_OFF, mode: "off", errors, warnings };
  if (!isRecord(raw)) return { errors: [{ path: "drama", message: 'drama must be an object, or "off"' }], warnings };
  for (const key of Object.keys(raw)) if (!(KEYS as readonly string[]).includes(key) && !(EXT_KEYS as readonly string[]).includes(key)) errors.push({ path: `drama.${key}`, message: `unknown key "${key}"` });
  const ext: DramaExt = {};
  if (raw["may_target_humans"] !== undefined) {
    if (typeof raw["may_target_humans"] === "boolean") ext.may_target_humans = raw["may_target_humans"];
    else errors.push({ path: "drama.may_target_humans", message: "may_target_humans must be true or false" });
  }
  if (raw["pressure_floor"] !== undefined) {
    const pressure = pressureOf(raw["pressure_floor"]);
    if (pressure) ext.pressure_floor = pressure;
    else errors.push({ path: "drama.pressure_floor", message: `pressure_floor must be {climax_at_ms: 1 to ${MAX_CLIMAX_MS}, max?: 0 to 1}` });
  }

  const idOf = (name: unknown, path: string, allowHuman: boolean, humanHint: string): string | undefined => {
    if (typeof name !== "string") {
      errors.push({ path, message: "a cast name was expected" });
      return undefined;
    }
    if (name === HUMAN_REF) {
      if (allowHuman) return HUMAN_REF;
      errors.push({ path, message: `${HUMAN_REF} ${humanHint}` });
      return undefined;
    }
    const at = cast.names.findIndex((n) => norm(n) === norm(name));
    const id = at < 0 ? undefined : cast.ids[at];
    if (id === undefined) errors.push({ path, message: `"${name}" is not in the cast` });
    return id;
  };

  let max_rung = FREE_PLAY_DRAMA.max_rung;
  if (raw["max_rung"] !== undefined) {
    const rung = rungOf(raw["max_rung"], true);
    if (rung === undefined) errors.push({ path: "drama.max_rung", message: "max_rung must be an integer from 0 to 6 or a ladder verb (glare, insult, shove, slap, punch, kill)" });
    else max_rung = rung;
  }

  const may_target: Array<[string, string]> = [];
  const pairs = raw["may_target"];
  if (pairs !== undefined && !Array.isArray(pairs)) errors.push({ path: "drama.may_target", message: "may_target must be a list of [aggressor, victim] pairs" });
  else if (Array.isArray(pairs)) {
    pairs.forEach((pair: unknown, i) => {
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some((p) => typeof p !== "string")) {
        errors.push({ path: `drama.may_target[${i}]`, message: "a may_target entry must be a pair [aggressor, victim] of cast names" });
        return;
      }
      const aggressor = idOf(pair[0], `drama.may_target[${i}][0]`, false, "cannot be an aggressor: only an actor can be");
      const victim = idOf(pair[1], `drama.may_target[${i}][1]`, true, "");
      if (aggressor && victim && !may_target.some(([a, v]) => a === aggressor && v === victim)) may_target.push([aggressor, victim]);
    });
  }

  const may_die: string[] = [];
  const dying = raw["may_die"];
  if (dying !== undefined && !Array.isArray(dying)) errors.push({ path: "drama.may_die", message: "may_die must be a list of cast names" });
  else if (Array.isArray(dying)) {
    dying.forEach((name: unknown, i) => {
      const id = idOf(name, `drama.may_die[${i}]`, true, "");
      if (id && !may_die.includes(id)) may_die.push(id);
    });
  }

  let permadeath = FREE_PLAY_DRAMA.permadeath;
  if (raw["permadeath"] !== undefined) {
    if (typeof raw["permadeath"] === "boolean") permadeath = raw["permadeath"];
    else errors.push({ path: "drama.permadeath", message: "permadeath must be true or false" });
  }

  if (errors.length > 0) return { errors, warnings };
  if (may_die.length > 0 && (opts.sceneCuts ?? 0) === 0) {
    warnings.push({ path: "drama.may_die", message: "drama.no_scene_cut: may_die is not empty but the scenario authors no scene cut, so a body stays until the run ends (SCN-6)" });
  }
  return { drama: { max_rung, may_target, may_die, permadeath }, ...(Object.keys(ext).length > 0 ? { ext } : {}), errors, warnings };
}

/**
 * SCN-5, the body half: the compiled block with agent ids, read strictly. Omitted keys take the defaults (SCN-2). A block that
 * fails (unknown key, `max_rung` that is not an integer 0 to 6, a pair that is not a pair, an id the cast does not have,
 * `@human` as an aggressor, a `permadeath` that is not a boolean) is dropped whole, which is free play: never a looser
 * reading than the author wrote. The hotel does the same with a block it cannot parse.
 */
export function cleanDrama(raw: unknown, agentIds: readonly string[]): { drama?: ScenarioDrama; humans?: boolean } {
  if (isDramaOff(raw)) return { drama: DRAMA_OFF };
  if (!isRecord(raw) || Object.keys(raw).some((k) => !(BODY_KEYS as readonly string[]).includes(k))) return {};
  const humans = raw["may_target_humans"];
  if (humans !== undefined && typeof humans !== "boolean") return {};
  const known = new Set(agentIds);
  const actor = (v: unknown): v is string => typeof v === "string" && known.has(v);
  const victim = (v: unknown): v is string => v === HUMAN_REF || actor(v);

  const max_rung = raw["max_rung"] === undefined ? FREE_PLAY_DRAMA.max_rung : rungOf(raw["max_rung"], false);
  if (max_rung === undefined) return {};
  const permadeath = raw["permadeath"] === undefined ? FREE_PLAY_DRAMA.permadeath : raw["permadeath"];
  if (typeof permadeath !== "boolean") return {};

  const pairs = raw["may_target"] ?? [];
  const dying = raw["may_die"] ?? [];
  if (!Array.isArray(pairs) || !Array.isArray(dying)) return {};
  const may_target: Array<[string, string]> = [];
  for (const pair of pairs as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2 || !actor(pair[0]) || !victim(pair[1])) return {};
    if (!may_target.some(([a, v]) => a === pair[0] && v === pair[1])) may_target.push([pair[0], pair[1]]);
  }
  const may_die: string[] = [];
  for (const id of dying as unknown[]) {
    if (!victim(id)) return {};
    if (!may_die.includes(id)) may_die.push(id);
  }
  return { drama: { max_rung, may_target, may_die, permadeath }, ...(humans !== undefined ? { humans } : {}) };
}

/**
 * The block as the hotel will read it: with `may_target_humans` written out, so the hotel and sidecar share the same fail-closed default. `true` only when the scene's `drama_ext` says true and `PERFECTMAN_HUMAN_TARGETS=1`; `drama: off` and a body with no block are left alone (nothing to target with).
 */
export function withHumansFlag(drama: ScenarioDrama | undefined, ext: DramaExt | undefined, mode: DramaMode | undefined, env: NodeJS.ProcessEnv = process.env): ScenarioDrama | undefined {
  if (drama === undefined || mode === "off") return drama;
  return { ...drama, may_target_humans: env[HUMAN_TARGETS_ENV]?.trim() === "1" && ext?.may_target_humans === true };
}

/**
 * What a run enforces: the block as the body carries it, or free play when there is none (SCN-1). Authored skips need a block, even an empty one (SCN-4).
 * `mode` says where the block came from (`authored` by the scenario, `default` derived at compile, `off`, or `free_play` for a body that has none: one
 * saved before the default existed). `off` shuts the director: nothing is originated, approved or played.
 */
export type RunDrama = {
  block: ScenarioDrama | undefined;
  effective: ScenarioDrama;
  freePlay: boolean;
  canSkip: boolean;
  mode: "authored" | "default" | "off" | "free_play";
  off: boolean;
  /** A human may be asked through the mandatory consent chip (`DramaExt.may_target_humans`, default false; exact `PERFECTMAN_HUMAN_TARGETS=1` plus scene true are required). */
  humansTargetable: boolean;
  /** The scene's climax deadline on its own clock (`DramaExt.pressure_floor`): the ladder's volition gets a floor that rises toward it. Absent: no floor. */
  pressure?: PressureFloor;
  /**
   * The scene has a beat sheet (LAD-11): the sheet owns the ladder's high rungs until the climax window opens (`DramaTuning.sheetHold`). `climax_at_ms` is the sheet's own.
   * Absent: no sheet, nothing held.
   */
  sheet?: { climax_at_ms: number };
};

/** What `resolveRunDrama` needs of a beat sheet: its climax second. */
export type SheetClimax = { arc: { climax_at_ms: number } };

export function resolveRunDrama(body: { drama?: ScenarioDrama; drama_mode?: DramaMode; drama_ext?: DramaExt; beat_sheet?: SheetClimax }, env: NodeJS.ProcessEnv = process.env): RunDrama {
  const off = body.drama_mode === "off";
  const block = off ? DRAMA_OFF : body.drama;
  const mode = off ? "off" : block === undefined ? "free_play" : body.drama_mode === "default" ? "default" : "authored";
  const humansTargetable = !off && env[HUMAN_TARGETS_ENV]?.trim() === "1" && body.drama_ext?.may_target_humans === true;
  // A beat sheet is a climax deadline of its own: the floor rises toward it unless the author wrote a different one.
  const sheetClimax = off ? undefined : pressureOf(body.beat_sheet ? { climax_at_ms: body.beat_sheet.arc.climax_at_ms } : undefined);
  const pressure = off ? undefined : (pressureOf(body.drama_ext?.pressure_floor) ?? sheetClimax);
  const sheet = sheetClimax ? { climax_at_ms: sheetClimax.climax_at_ms } : undefined;
  return { block, effective: block ?? FREE_PLAY_DRAMA, freePlay: block === undefined, canSkip: block !== undefined && !off, mode, off, humansTargetable, ...(pressure ? { pressure } : {}), ...(sheet ? { sheet } : {}) };
}

/** The run summary's line for the scenario's drama: where the block came from and what it allows. Numbers only, no names (`replay.json` `drama`). */
export type DramaSummary = { source: RunDrama["mode"]; max_rung: number; may_target_pairs: number; may_die: number; permadeath: boolean; humans_targetable?: false; climax_at_ms?: number };

export function summarizeRunDrama(run: RunDrama): DramaSummary {
  return { source: run.mode, max_rung: run.effective.max_rung, may_target_pairs: run.effective.may_target.length, may_die: run.effective.may_die.length, permadeath: run.effective.permadeath, ...(run.humansTargetable ? {} : { humans_targetable: false as const }), ...(run.pressure ? { climax_at_ms: run.pressure.climax_at_ms } : {}) };
}

/** A cast member as the compiled scenario names it: the agent id the run's refs use and the name a form would write. */
export type SceneCastMember = { id: string; displayName: string };

/**
 * The `drama` block of a markdown scenario's frontmatter (the presets under `examples/presets/scenes`). A markdown author writes the agent
 * ids the scene's `cast` already uses (`beatriz`), a form's author writes cast names (`Beatriz`); both read the same: an entry that
 * is an agent id is turned into that person's name, then the form's own compile (SCN-5) runs. `sceneCuts` is how many `beats` of the scene
 * cut the scene (SCN-6).
 */
export function compileSceneDrama(raw: unknown, cast: readonly SceneCastMember[], opts: { sceneCuts?: number } = {}): DramaCompile {
  const nameOfId = (v: unknown): unknown => {
    if (typeof v !== "string") return v;
    const hit = cast.find((c) => c.id.toLowerCase() === v.trim().toLowerCase());
    return hit ? hit.displayName : v;
  };
  const read = (o: unknown): unknown => {
    if (!isRecord(o)) return o;
    const out: Record<string, unknown> = { ...o };
    if (Array.isArray(o["may_target"])) out["may_target"] = (o["may_target"] as unknown[]).map((pair: unknown) => (Array.isArray(pair) ? (pair as unknown[]).map(nameOfId) : pair));
    if (Array.isArray(o["may_die"])) out["may_die"] = (o["may_die"] as unknown[]).map(nameOfId);
    return out;
  };
  return compileDramaForm(read(raw), { names: cast.map((c) => c.displayName), ids: cast.map((c) => c.id) }, opts);
}
