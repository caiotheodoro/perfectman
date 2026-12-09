import { isValidStoryClockStart, type StoryClockConfig } from "../simulation/story-clock.js";
import { isSceneProp, isSceneSetting, MAX_SCENE_PROPS, MAX_SCENE_ROOMS, SCENE_SETTINGS, type SceneLook } from "@perfectman/shared";
import type { ScenarioContextBlock as ParsedScenarioContextBlock, AgentObjective as ParsedAgentObjective } from "@perfectman/shared";
import type {
  AgentState,
  ChannelType,
  CoreMood,
  GoalLayerConfig,
  JudgeAppConfig,
  PersonaConfig,
  PresenceMode,
  RelationalState,
  SimulationSettings,
  SocialEmotions,
} from "@perfectman/shared";
import {
  ChannelTypeSchema,
  CoreMoodSchema,
  GoalLayerConfigSchema,
  JudgeAppConfigSchema,
  PresenceModeSchema,
  RelationalStateSchema,
  SimulationSettingsSchema,
  SocialEmotionsSchema,
  getPersonaById,
  validatePersonaProvenance,
} from "@perfectman/shared";
import type { PersonaPromptProfile } from "../agent/persona-prompt-profile.js";
import type { LLMConfig } from "../llm/llm-config.js";
import type {
  AgentConfig,
  ConfigPersona,
  DebugConfig,
  DeliveryGatewayConfig,
  InitialChannelConfig,
  PersistenceConfig,
  SimulationAppConfig,
} from "./simulation-config.types.js";

function parseSceneLook(config: Record<string, unknown>): SceneLook | undefined {
  // A compiled scene carries its look under `look`; a hand-written config may put the three fields at the top.
  const root = config["look"] !== undefined ? asRecord(config["look"], "look") : config;
  const look: SceneLook = {};
  if (root["setting"] !== undefined) {
    if (!isSceneSetting(root["setting"])) throw new Error(`setting must be one of ${SCENE_SETTINGS.join(", ")}.`);
    look.setting = root["setting"];
  }
  if (root["props"] !== undefined) {
    const props = root["props"];
    if (!Array.isArray(props) || !props.every(isSceneProp) || props.length > MAX_SCENE_PROPS) {
      throw new Error(`props must be a list of at most ${MAX_SCENE_PROPS} lowercase names.`);
    }
    look.props = props;
  }
  if (root["rooms"] !== undefined) {
    const rooms = root["rooms"];
    if (!Array.isArray(rooms) || !rooms.every(isSceneSetting) || rooms.length > MAX_SCENE_ROOMS) {
      throw new Error(`rooms must be a list of at most ${MAX_SCENE_ROOMS} of ${SCENE_SETTINGS.join(", ")}.`);
    }
    look.rooms = rooms;
  }
  return Object.keys(look).length > 0 ? look : undefined;
}

function parseStoryClock(value: unknown): StoryClockConfig | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value, "storyClock");
  const start = requiredString(record["start"], "storyClock.start");
  if (!isValidStoryClockStart(start)) {
    throw new Error('storyClock.start must be 24-hour "HH:MM".');
  }
  const minutesPerPulse = record["minutesPerPulse"];
  if (typeof minutesPerPulse !== "number" || !(minutesPerPulse > 0)) {
    throw new Error("storyClock.minutesPerPulse must be a positive number.");
  }
  return { start, minutesPerPulse };
}

const DEFAULT_SOCIAL_SENSITIVITY = 1;

// To be reviewed
const DEFAULT_PERSONA_CALIBRATION: Omit<PersonaConfig, keyof ConfigPersona> = {
  baselineValence: 0,
  baselineArousal: 0.3,
  baselineStability: 0.7,
  baselineEnergy: 0.6,
  emotionalReactivity: 1,
  moodInertia: 0.5,
  maxMoodRotation: 0.4,
  energyRegen: 0.04,
  exclusionSensitivity: 1,
  praiseSensitivity: 1,
  conflictSensitivity: 1,
  boredomSensitivity: 1,
  intimacySensitivity: 1,
  socialSensitivities: {
    jealousy: DEFAULT_SOCIAL_SENSITIVITY,
    envy: DEFAULT_SOCIAL_SENSITIVITY,
    humiliation: DEFAULT_SOCIAL_SENSITIVITY,
    pride: DEFAULT_SOCIAL_SENSITIVITY,
    shame: DEFAULT_SOCIAL_SENSITIVITY,
    affection: DEFAULT_SOCIAL_SENSITIVITY,
    resentment: DEFAULT_SOCIAL_SENSITIVITY,
    suspicion: DEFAULT_SOCIAL_SENSITIVITY,
    admiration: DEFAULT_SOCIAL_SENSITIVITY,
    contempt: DEFAULT_SOCIAL_SENSITIVITY,
    neediness: DEFAULT_SOCIAL_SENSITIVITY,
    socialAnxiety: DEFAULT_SOCIAL_SENSITIVITY,
    fearOfExclusion: 2.6,
    desireForStatus: DEFAULT_SOCIAL_SENSITIVITY,
    desireForIntimacy: DEFAULT_SOCIAL_SENSITIVITY,
  },
};


export type ParseSimulationConfigOptions = {
  /**
   * Skip the "at least one delivery gateway" rule. For callers that inject
   * gateways as instances via `BuildConfiguredSimulationOptions.extraGateways`
   * — those have no file representation, so a config that names none is still
   * going to deliver somewhere. File-loaded configs keep the rule.
   */
  allowNoGateways?: boolean;
};

export function parseSimulationConfig(
  input: unknown,
  options: ParseSimulationConfigOptions = {},
): SimulationAppConfig {
  const root = asRecord(input, "config");
  const simulation = asRecord(root["simulation"], "simulation");
  const settings = parseWithSchema<SimulationSettings>(
    SimulationSettingsSchema,
    simulation["settings"],
    "simulation.settings",
  );

  const config: SimulationAppConfig = {
    simulation: {
      id: optionalString(simulation["id"], "simulation.id"),
      name: requiredString(simulation["name"], "simulation.name"),
      seed: requiredInteger(simulation["seed"], "simulation.seed"),
      settings,
    },
    persistence: parsePersistence(root["persistence"]),
    debug: parseDebug(root["debug"]),
    deliveryGateways: parseGateways(root["deliveryGateways"]),
    channels: parseChannels(root["channels"]),
    agents: parseAgents(root["agents"]),
    judge:
      root["judge"] === undefined
        ? undefined
        : parseWithSchema<JudgeAppConfig>(
            JudgeAppConfigSchema,
            root["judge"],
            "judge",
          ),
    goalLayer:
      root["goalLayer"] === undefined
        ? undefined
        : parseWithSchema<GoalLayerConfig>(
            GoalLayerConfigSchema,
            root["goalLayer"],
            "goalLayer",
          ),
    storyClock: parseStoryClock(root["storyClock"]),
    look: parseSceneLook(root),
  };

  validateCrossReferences(config, options.allowNoGateways === true);
  return config;
}

function parsePersistence(input: unknown): PersistenceConfig {
  const persistence = asRecord(input ?? { type: "memory" }, "persistence");
  const type = requiredString(persistence["type"], "persistence.type");
  if (type === "memory") return { type };
  if (type === "sqlite") {
    return {
      type,
      path: requiredString(persistence["path"], "persistence.path"),
    };
  }
  throw new Error(`Unsupported persistence.type: ${type}`);
}

function parseDebug(input: unknown): DebugConfig | undefined {
  if (input === undefined) return undefined;
  const debug = asRecord(input, "debug");
  return {
    operatorEvents: optionalBoolean(
      debug["operatorEvents"],
      "debug.operatorEvents",
    ),
    pulseMetrics: optionalBoolean(debug["pulseMetrics"], "debug.pulseMetrics"),
    stdoutDelivery: optionalBoolean(
      debug["stdoutDelivery"],
      "debug.stdoutDelivery",
    ),
  };
}

function parseGateways(input: unknown): DeliveryGatewayConfig[] {
  const gateways = asArray(input, "deliveryGateways");
  return gateways.map((value, index) => {
    const gateway = asRecord(value, `deliveryGateways[${index}]`);
    const id = requiredString(gateway["id"], `deliveryGateways[${index}].id`);
    const type = requiredString(
      gateway["type"],
      `deliveryGateways[${index}].type`,
    );
    if (type === "mock") return { id, type };
    if (type === "html-snapshot") {
      return {
        id,
        type,
        outputPath: requiredString(
          gateway["outputPath"],
          `deliveryGateways[${index}].outputPath`,
        ),
      };
    }
    if (type === "stdout") {
      return {
        id,
        type,
        debug: optionalBoolean(
          gateway["debug"],
          `deliveryGateways[${index}].debug`,
        ),
      };
    }
    if (type === "discord") {
      const guildId = requiredString(
        gateway["guildId"],
        `deliveryGateways[${index}].guildId`,
      );
      const personaBots = asArray(
        gateway["personaBots"],
        `deliveryGateways[${index}].personaBots`,
      ).map((bot, bi) => {
        const b = asRecord(bot, `deliveryGateways[${index}].personaBots[${bi}]`);
        return {
          agentId: requiredString(b["agentId"], `deliveryGateways[${index}].personaBots[${bi}].agentId`),
          tokenEnv: requiredString(b["tokenEnv"], `deliveryGateways[${index}].personaBots[${bi}].tokenEnv`),
        };
      });
      const setupModeRaw = optionalString(
        gateway["setupMode"],
        `deliveryGateways[${index}].setupMode`,
      );
      const setupMode =
        setupModeRaw === "readonly_existing" || setupModeRaw === "manage_channels"
          ? setupModeRaw
          : undefined;
      if (setupModeRaw !== undefined && setupMode === undefined) {
        throw new Error(
          `deliveryGateways[${index}].setupMode must be "readonly_existing" or "manage_channels"`,
        );
      }
      return {
        id,
        type,
        guildId,
        personaBots,
        managerBotTokenEnv: optionalString(
          gateway["managerBotTokenEnv"],
          `deliveryGateways[${index}].managerBotTokenEnv`,
        ),
        setupMode,
      };
    }
    throw new Error(`Unsupported deliveryGateways[${index}].type: ${type}`);
  });
}

function parseChannels(input: unknown): InitialChannelConfig[] {
  return asArray(input, "channels").map((value, index) => {
    const channel = asRecord(value, `channels[${index}]`);
    const type = parseWithSchema<ChannelType>(
      ChannelTypeSchema,
      channel["type"],
      `channels[${index}].type`,
    );
    return {
      id: requiredString(channel["id"], `channels[${index}].id`),
      type,
      name: requiredString(channel["name"], `channels[${index}].name`),
      memberAgentIds: asStringArray(
        channel["memberAgentIds"],
        `channels[${index}].memberAgentIds`,
      ),
      default: optionalBoolean(
        channel["default"],
        `channels[${index}].default`,
      ),
      createdBy: optionalString(
        channel["createdBy"],
        `channels[${index}].createdBy`,
      ),
      spectatorVisible: optionalBoolean(
        channel["spectatorVisible"],
        `channels[${index}].spectatorVisible`,
      ),
      operatorVisible: optionalBoolean(
        channel["operatorVisible"],
        `channels[${index}].operatorVisible`,
      ),
      createdForMotives:
        channel["createdForMotives"] === undefined
          ? undefined
          : asStringArray(
              channel["createdForMotives"],
              `channels[${index}].createdForMotives`,
            ),
    };
  });
}

function parseAgents(input: unknown): AgentConfig[] {
  return asArray(input, "agents").map((value, index) => {
    const agent = asRecord(value, `agents[${index}]`);
    return {
      id: requiredString(agent["id"], `agents[${index}].id`),
      presence:
        agent["presence"] === undefined
          ? undefined
          : parseWithSchema<PresenceMode>(
              PresenceModeSchema,
              agent["presence"],
              `agents[${index}].presence`,
            ),
      persona: parseConfigPersona(agent["persona"], `agents[${index}].persona`),
      promptProfile: parsePromptProfile(
        agent["promptProfile"],
        `agents[${index}].promptProfile`,
      ),
      llm: parseLLMConfig(agent["llm"], `agents[${index}].llm`),
      initialCoreMood:
        agent["initialCoreMood"] === undefined
          ? undefined
          : parseWithSchema<CoreMood>(
              CoreMoodSchema,
              agent["initialCoreMood"],
              `agents[${index}].initialCoreMood`,
            ),
      initialSocialEmotions:
        agent["initialSocialEmotions"] === undefined
          ? undefined
          : parseWithSchema<SocialEmotions>(
              SocialEmotionsSchema,
              agent["initialSocialEmotions"],
              `agents[${index}].initialSocialEmotions`,
            ),
      relationalStates: parseRelationalStates(
        agent["relationalStates"],
        `agents[${index}].relationalStates`,
      ),
      arrivalPulse: optionalNullableInteger(
        agent["arrivalPulse"],
        `agents[${index}].arrivalPulse`,
      ),
    };
  });
}

export function inflatePersonaConfig(persona: ConfigPersona): PersonaConfig {
  // Canonical personas carry their calibration in constants/personas.ts —
  // resolve it by id so config files stay lean AND the persona thresholds
  // actually reach the engine (persona-as-thresholds, not persona-as-cosmetics).
  const canonical = getPersonaById(persona.id);
  if (canonical) {
    return {
      ...persona,
      baselineValence: canonical.baselineValence,
      baselineArousal: canonical.baselineArousal,
      baselineStability: canonical.baselineStability,
      baselineEnergy: canonical.baselineEnergy,
      emotionalReactivity: canonical.emotionalReactivity,
      moodInertia: canonical.moodInertia,
      maxMoodRotation: canonical.maxMoodRotation,
      energyRegen: canonical.energyRegen,
      exclusionSensitivity: canonical.exclusionSensitivity,
      praiseSensitivity: canonical.praiseSensitivity,
      conflictSensitivity: canonical.conflictSensitivity,
      boredomSensitivity: canonical.boredomSensitivity,
      intimacySensitivity: canonical.intimacySensitivity,
      styleExamples: [...persona.styleExamples],
      socialSensitivities: { ...canonical.socialSensitivities },
    };
  }
  return {
    ...persona,
    ...DEFAULT_PERSONA_CALIBRATION,
    styleExamples: [...persona.styleExamples],
    socialSensitivities: { ...DEFAULT_PERSONA_CALIBRATION.socialSensitivities },
  };
}

function parseConfigPersona(input: unknown, path: string): ConfigPersona {
  const persona = asRecord(input, path);
  rejectSimulationCalibrationFields(persona, path);
  return {
    id: requiredString(persona["id"], `${path}.id`),
    name: requiredString(persona["name"], `${path}.name`),
    archetype: requiredString(persona["archetype"], `${path}.archetype`),
    writingStyle: requiredString(
      persona["writingStyle"],
      `${path}.writingStyle`,
    ),
    styleExamples: asStringArray(
      persona["styleExamples"],
      `${path}.styleExamples`,
    ),
  };
}

function rejectSimulationCalibrationFields(
  persona: Record<string, unknown>,
  path: string,
): void {
  const forbidden = [
    "baselineValence",
    "baselineArousal",
    "baselineStability",
    "baselineEnergy",
    "emotionalReactivity",
    "moodInertia",
    "maxMoodRotation",
    "energyRegen",
    "exclusionSensitivity",
    "praiseSensitivity",
    "conflictSensitivity",
    "boredomSensitivity",
    "intimacySensitivity",
    "socialSensitivities",
  ];
  for (const field of forbidden) {
    if (field in persona) {
      throw new Error(
        `${path}.${field} is simulation calibration and must not be defined in persona config`,
      );
    }
  }
}

function parseResponseDelay(value: unknown, path: string): [number, number] {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    typeof value[0] !== "number" ||
    typeof value[1] !== "number" ||
    value[0] < 0 ||
    value[1] < value[0]
  ) {
    throw new Error(`${path} must be a [min, max] pair of milliseconds with 0 <= min <= max`);
  }
  return [value[0], value[1]];
}

function parseMessageLength(value: unknown, path: string): NonNullable<PersonaPromptProfile["messageLength"]> {
  if (value === "short" || value === "medium" || value === "long" || value === "rapid_fire") return value;
  throw new Error(`${path} must be short, medium, long or rapid_fire`);
}

function parsePromptProfile(
  input: unknown,
  path: string,
): PersonaPromptProfile {
  const profile = asRecord(input, path);
  const language = requiredString(profile["language"], `${path}.language`);
  if (language !== "pt-BR" && language !== "en") {
    throw new Error(`${path}.language must be pt-BR or en`);
  }

  return {
    personaId: requiredString(profile["personaId"], `${path}.personaId`),
    displayName: requiredString(profile["displayName"], `${path}.displayName`),
    language,
    identityFrame: requiredString(
      profile["identityFrame"],
      `${path}.identityFrame`,
    ),
    coreTraits: optionalStringArray(profile["coreTraits"], `${path}.coreTraits`),
    valuesAndMotivations: optionalStringArray(
      profile["valuesAndMotivations"],
      `${path}.valuesAndMotivations`,
    ),
    socialPresence: optionalStringArray(
      profile["socialPresence"],
      `${path}.socialPresence`,
    ),
    cognitiveStyle: optionalStringArray(
      profile["cognitiveStyle"],
      `${path}.cognitiveStyle`,
    ),
    emotionalPatterns: optionalStringArray(
      profile["emotionalPatterns"],
      `${path}.emotionalPatterns`,
    ),
    conflictStyle: optionalStringArray(
      profile["conflictStyle"],
      `${path}.conflictStyle`,
    ),
    affectionStyle: optionalStringArray(
      profile["affectionStyle"],
      `${path}.affectionStyle`,
    ),
    publicPrivateDelta: optionalStringArray(
      profile["publicPrivateDelta"],
      `${path}.publicPrivateDelta`,
    ),
    voiceGuidelines: asStringArray(
      profile["voiceGuidelines"],
      `${path}.voiceGuidelines`,
    ),
    styleExamples: parsePromptStyleExamples(
      profile["styleExamples"],
      `${path}.styleExamples`,
    ),
    privateMotivePatterns: optionalStringArray(
      profile["privateMotivePatterns"],
      `${path}.privateMotivePatterns`,
    ),
    hardAvoids: optionalStringArray(profile["hardAvoids"], `${path}.hardAvoids`),
    relationshipBiases: parsePromptRelationshipBiases(
      profile["relationshipBiases"] ?? {},
      `${path}.relationshipBiases`,
    ),
    sourceRefs: parsePromptSourceRefs(
      profile["sourceRefs"] ?? { assessmentIds: [], lastCompiledAt: "manual-config" },
      `${path}.sourceRefs`,
    ),
    ...(profile["messageLength"] !== undefined
      ? { messageLength: parseMessageLength(profile["messageLength"], `${path}.messageLength`) }
      : {}),
    ...(profile["responseDelayMs"] !== undefined
      ? { responseDelayMs: parseResponseDelay(profile["responseDelayMs"], `${path}.responseDelayMs`) }
      : {}),
    ...(profile["scenarioContext"] !== undefined
      ? { scenarioContext: parseScenarioContext(profile["scenarioContext"], `${path}.scenarioContext`) }
      : {}),
    ...(profile["hiddenObjective"] !== undefined
      ? { hiddenObjective: parseHiddenObjective(profile["hiddenObjective"], `${path}.hiddenObjective`) }
      : {}),
    ...(profile["provenance"] !== undefined
      ? { provenance: parsePromptProvenance(profile["provenance"], `${path}.provenance`) }
      : {}),
  };
}

function parsePromptProvenance(input: unknown, path: string): PersonaPromptProfile["provenance"] {
  const parsed = validatePersonaProvenance(input);
  if (parsed.value === undefined) {
    const first = parsed.problems[0];
    throw new Error(`${path}${first ? `.${first.path}: ${first.message}` : " is invalid"}`);
  }
  return parsed.value;
}

/**
 * File-config parity for the two scene fields the eval runner threads
 * programmatically (`AgentSeedSpec.scenarioContext` / `.hiddenObjective`):
 * without these a `pnpm simulation` run could never carry a hidden objective.
 */
function parseScenarioContext(input: unknown, path: string): ParsedScenarioContextBlock {
  const ctx = asRecord(input, path);
  const castMapRaw = ctx["castMap"];
  let castMap: Record<string, string> | undefined;
  if (castMapRaw !== undefined) {
    const record = asRecord(castMapRaw, `${path}.castMap`);
    castMap = {};
    for (const [peer, target] of Object.entries(record)) {
      castMap[peer] = requiredString(target, `${path}.castMap.${peer}`);
    }
  }
  const customNotes = ctx["customNotes"] === undefined ? undefined : asStringArray(ctx["customNotes"], `${path}.customNotes`);
  return {
    roomContext: requiredString(ctx["roomContext"], `${path}.roomContext`),
    startingMood: requiredString(ctx["startingMood"], `${path}.startingMood`),
    introBehaviorInstruction: requiredString(ctx["introBehaviorInstruction"], `${path}.introBehaviorInstruction`),
    ...(optionalString(ctx["firstMoveGuidance"], `${path}.firstMoveGuidance`) !== undefined
      ? { firstMoveGuidance: optionalString(ctx["firstMoveGuidance"], `${path}.firstMoveGuidance`) }
      : {}),
    ...(customNotes !== undefined ? { customNotes } : {}),
    ...(optionalString(ctx["hostStartingMessage"], `${path}.hostStartingMessage`) !== undefined
      ? { hostStartingMessage: optionalString(ctx["hostStartingMessage"], `${path}.hostStartingMessage`) }
      : {}),
    ...(optionalString(ctx["displayName"], `${path}.displayName`) !== undefined
      ? { displayName: optionalString(ctx["displayName"], `${path}.displayName`) }
      : {}),
    ...(castMap !== undefined ? { castMap } : {}),
  };
}

function parseHiddenObjective(input: unknown, path: string): ParsedAgentObjective {
  const o = asRecord(input, path);
  const optional = (key: "constraint" | "costOfExposure" | "breakingPoint") => {
    const v = optionalString(o[key], `${path}.${key}`);
    return v !== undefined ? { [key]: v } : {};
  };
  return {
    description: requiredString(o["description"], `${path}.description`),
    scarceResourceId: requiredString(o["scarceResourceId"], `${path}.scarceResourceId`),
    ...optional("constraint"),
    ...optional("costOfExposure"),
    ...optional("breakingPoint"),
  };
}

function optionalStringArray(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  return asStringArray(value, path);
}

function parsePromptStyleExamples(
  value: unknown,
  path: string,
): PersonaPromptProfile["styleExamples"] {
  if (Array.isArray(value)) {
    return {
      default: asStringArray(value, path),
      animated: [],
      dryOrLowEnergy: [],
      conflict: [],
    };
  }

  const examples = asRecord(value, path);
  return {
    default: optionalStringArray(examples["default"], `${path}.default`),
    animated: optionalStringArray(examples["animated"], `${path}.animated`),
    dryOrLowEnergy: optionalStringArray(
      examples["dryOrLowEnergy"],
      `${path}.dryOrLowEnergy`,
    ),
    conflict: optionalStringArray(examples["conflict"], `${path}.conflict`),
  };
}

function parsePromptRelationshipBiases(
  value: unknown,
  path: string,
): PersonaPromptProfile["relationshipBiases"] {
  const record = asRecord(value, path);
  const result: PersonaPromptProfile["relationshipBiases"] = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === "string") {
      result[key] = {
        view: item,
        warmth: "medium",
        trust: "medium",
        likelyBehaviors: [],
        triggers: [],
      };
      continue;
    }

    const bias = asRecord(item, `${path}.${key}`);
    const warmth = requiredString(bias["warmth"], `${path}.${key}.warmth`);
    const trust = requiredString(bias["trust"], `${path}.${key}.trust`);
    if (warmth !== "low" && warmth !== "medium" && warmth !== "high") {
      throw new Error(`${path}.${key}.warmth must be low, medium, or high`);
    }
    if (trust !== "low" && trust !== "medium" && trust !== "high") {
      throw new Error(`${path}.${key}.trust must be low, medium, or high`);
    }

    result[key] = {
      view: requiredString(bias["view"], `${path}.${key}.view`),
      warmth,
      trust,
      likelyBehaviors: optionalStringArray(
        bias["likelyBehaviors"],
        `${path}.${key}.likelyBehaviors`,
      ),
      triggers: optionalStringArray(bias["triggers"], `${path}.${key}.triggers`),
    };
  }
  return result;
}

function parsePromptSourceRefs(
  value: unknown,
  path: string,
): PersonaPromptProfile["sourceRefs"] {
  const refs = asRecord(value, path);
  return {
    assessmentIds: optionalStringArray(refs["assessmentIds"], `${path}.assessmentIds`),
    notesPath: optionalString(refs["notesPath"], `${path}.notesPath`),
    lastCompiledAt: requiredString(refs["lastCompiledAt"], `${path}.lastCompiledAt`),
  };
}

/**
 * Ollama's native /api/chat honors extraBody.think (see ollama-provider.ts),
 * and Qwen3 models emit a <think>...</think> reasoning block by default —
 * left uncontrolled, that block eats the whole response and the agent
 * intent JSON never arrives (100% fallback to no-op, confirmed live).
 * Every example config sets extraBody.think: false explicitly per agent,
 * but nothing enforced that — a config that omits it hits the same bug in
 * real usage, not just the eval harness (where scenario-runner.ts already
 * defaults it in code). Default it here too, so it's not opt-in-by-copying.
 */
function parseExtraBody(
  value: unknown,
  providerType: string,
  path: string,
): Record<string, unknown> | undefined {
  const extraBody = value === undefined ? undefined : asRecord(value, `${path}.extraBody`);
  if (providerType !== "ollama") return extraBody;
  if (extraBody?.["think"] !== undefined) return extraBody;
  return { ...extraBody, think: false };
}

function parseLLMConfig(input: unknown, path: string): LLMConfig {
  const llm = asRecord(input, path);
  const providerType = requiredString(
    llm["providerType"],
    `${path}.providerType`,
  );
  if (
    providerType !== "mock" &&
    providerType !== "ollama" &&
    providerType !== "openai-compatible"
  ) {
    throw new Error(`${path}.providerType is unsupported: ${providerType}`);
  }
  if ("apiKey" in llm || "token" in llm || "botToken" in llm) {
    throw new Error(
      `${path} must reference secrets through env field names only`,
    );
  }
  return {
    providerType,
    baseUrl: optionalString(llm["baseUrl"], `${path}.baseUrl`),
    apiKeyEnv: optionalString(llm["apiKeyEnv"], `${path}.apiKeyEnv`),
    modelName: requiredString(llm["modelName"], `${path}.modelName`),
    maxInputTokens: requiredInteger(
      llm["maxInputTokens"],
      `${path}.maxInputTokens`,
    ),
    maxOutputTokens: requiredInteger(
      llm["maxOutputTokens"],
      `${path}.maxOutputTokens`,
    ),
    temperature: requiredNumber(llm["temperature"], `${path}.temperature`),
    timeoutMs: requiredInteger(llm["timeoutMs"], `${path}.timeoutMs`),
    retryCount: requiredInteger(llm["retryCount"], `${path}.retryCount`),
    responseFormatJson: optionalBoolean(
      llm["responseFormatJson"],
      `${path}.responseFormatJson`,
    ),
    extraBody: parseExtraBody(llm["extraBody"], providerType, path),
  };
}

function parseRelationalStates(
  input: unknown,
  path: string,
): Record<string, RelationalState> | undefined {
  if (input === undefined) return undefined;
  const raw = asRecord(input, path);
  const result: Record<string, RelationalState> = {};
  for (const [agentId, value] of Object.entries(raw)) {
    result[agentId] = parseWithSchema<RelationalState>(
      RelationalStateSchema,
      value,
      `${path}.${agentId}`,
    );
  }
  return result;
}

function validateCrossReferences(config: SimulationAppConfig, allowNoGateways = false): void {
  const agentIds = new Set<string>();
  for (const agent of config.agents) {
    if (agentIds.has(agent.id))
      throw new Error(`Duplicate agent id: ${agent.id}`);
    agentIds.add(agent.id);
    if (agent.persona.id !== agent.promptProfile.personaId) {
      // `persona.id` is an engine-calibration key; `promptProfile.personaId` is
      // the authored persona identity. They may differ only when the profile's
      // provenance ledger belongs exactly to this runtime agent id. Otherwise a
      // calibration rename would silently launder one persona's lineage into another.
      if (agent.promptProfile.provenance?.personaId !== agent.promptProfile.personaId) {
        throw new Error(
          `Agent ${agent.id} persona.id must match promptProfile.personaId unless the profile carries a provenance ledger for that same persona id`,
        );
      }
    }
  }

  const channelIds = new Set<string>();
  let defaultChannels = 0;
  for (const channel of config.channels) {
    if (channelIds.has(channel.id))
      throw new Error(`Duplicate channel id: ${channel.id}`);
    channelIds.add(channel.id);
    if (channel.default) defaultChannels += 1;
    for (const agentId of channel.memberAgentIds) {
      if (!agentIds.has(agentId))
        throw new Error(
          `Channel ${channel.id} references unknown agent: ${agentId}`,
        );
    }
  }
  if (defaultChannels > 1)
    throw new Error("Only one channel can be marked default");
  if (config.channels.length === 0)
    throw new Error("At least one channel is required");

  const gatewayIds = new Set<string>();
  for (const gateway of config.deliveryGateways) {
    if (gatewayIds.has(gateway.id))
      throw new Error(`Duplicate delivery gateway id: ${gateway.id}`);
    gatewayIds.add(gateway.id);
  }
  if (
    config.deliveryGateways.length === 0 &&
    !config.debug?.stdoutDelivery &&
    !allowNoGateways
  ) {
    throw new Error("At least one delivery gateway is required");
  }
}

function parseWithSchema<T>(
  schema: {
    safeParse(
      value: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { message: string } };
  },
  value: unknown,
  path: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`);
  return parsed.data;
}

export function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value;
}

function asStringArray(value: unknown, path: string): string[] {
  const values = asArray(value, path);
  const result: string[] = [];
  for (const item of values) {
    if (typeof item !== "string")
      throw new Error(`${path} must contain only strings`);
    result.push(item);
  }
  return result;
}

function asStringRecord(value: unknown, path: string): Record<string, string> {
  const record = asRecord(value, path);
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item !== "string")
      throw new Error(`${path}.${key} must be a string`);
    result[key] = item;
  }
  return result;
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${path} must be a non-empty string`);
  return value;
}

export function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, path);
}

function requiredNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${path} must be a finite number`);
  return value;
}

function requiredInteger(value: unknown, path: string): number {
  const number = requiredNumber(value, path);
  if (!Number.isInteger(number)) throw new Error(`${path} must be an integer`);
  return number;
}

function optionalNullableInteger(
  value: unknown,
  path: string,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return requiredInteger(value, path);
}

function optionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return value;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
