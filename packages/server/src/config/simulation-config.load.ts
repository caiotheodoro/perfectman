import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import type { SimulationAppConfig } from "./simulation-config.types.js";
import { asRecord, errorMessage, optionalString, parseSimulationConfig } from "./simulation-config.parse.js";

export const DEFAULT_SIMULATION_CONFIG_FILENAME = "config/index.json";

/** Walk up from `startDir` for the nearest ancestor containing `filename`. */
export function findUp(filename: string, startDir: string): string | null {
  let current = startDir;
  const root = parse(current).root;

  while (true) {
    const candidate = join(current, filename);
    if (existsSync(candidate)) return candidate;
    if (current === root) return null;
    current = dirname(current);
  }
}

export function findDefaultConfigPath(
  filename: string,
  startDir = process.cwd(),
): string {
  let current = startDir;
  const root = parse(current).root;

  while (true) {
    const candidate = join(current, filename);
    if (existsSync(candidate)) return candidate;
    if (current === root) break;
    current = dirname(current);
  }

  throw new Error(`Default config not found: ${filename}`);
}

export function findDefaultSimulationConfigPath(
  startDir = process.cwd(),
): string {
  return findDefaultConfigPath(DEFAULT_SIMULATION_CONFIG_FILENAME, startDir);
}

export async function loadSimulationConfig(
  path: string,
): Promise<SimulationAppConfig> {
  const raw = await readFile(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Invalid simulation config JSON at ${path}: ${errorMessage(err)}`,
    );
  }
  const hydrated = await hydrateAgentPersonaFiles(parsed, path);
  const config = parseSimulationConfig(hydrated);
  anchorHtmlSnapshotOutputPaths(config, path);
  return config;
}

/**
 * `html-snapshot` `outputPath` values are authored relative to the checkout,
 * but the simulation runs with `process.cwd()` at `packages/server`. Anchor
 * relative paths to the workspace root (the `pnpm-workspace.yaml` directory),
 * falling back to the config file's own directory outside a workspace.
 */
function anchorHtmlSnapshotOutputPaths(
  config: SimulationAppConfig,
  configPath: string,
): void {
  const configDir = dirname(configPath);
  const base = findWorkspaceRoot(configDir) ?? configDir;
  for (const gateway of config.deliveryGateways) {
    if (gateway.type === "html-snapshot" && !isAbsolute(gateway.outputPath)) {
      gateway.outputPath = resolve(base, gateway.outputPath);
    }
  }
}

function findWorkspaceRoot(startDir: string): string | undefined {
  const found = findUp("pnpm-workspace.yaml", startDir);
  return found ? dirname(found) : undefined;
}

async function hydrateAgentPersonaFiles(
  input: unknown,
  configPath: string,
): Promise<unknown> {
  const root = asRecord(input, "config");
  const agents = root["agents"];
  if (!Array.isArray(agents)) return input;
  const agentValues = agents as unknown[];

  const configDir = dirname(configPath);
  const hydratedAgents = await Promise.all(
    agentValues.map(async (value, index) => {
      const agent = asRecord(value, `agents[${index}]`);
      const personaFile = optionalString(
        agent["personaFile"],
        `agents[${index}].personaFile`,
      );
      if (!personaFile) return value;
      if (agent["persona"] !== undefined || agent["promptProfile"] !== undefined) {
        throw new Error(
          `agents[${index}] cannot define personaFile together with inline persona or promptProfile`,
        );
      }

      const personaPath = isAbsolute(personaFile)
        ? personaFile
        : resolve(configDir, personaFile);
      let rawPersona: string;
      try {
        rawPersona = await readFile(personaPath, "utf8");
      } catch (err) {
        throw new Error(
          `Unable to read agents[${index}].personaFile at ${personaPath}: ${errorMessage(err)}`,
        );
      }

      let parsedPersona: unknown;
      try {
        parsedPersona = JSON.parse(rawPersona);
      } catch (err) {
        throw new Error(
          `Invalid personaFile JSON at ${personaPath}: ${errorMessage(err)}`,
        );
      }

      const localPersona = asRecord(parsedPersona, `agents[${index}].personaFile`);
      return {
        ...localPersona,
        ...agent,
        persona: localPersona["persona"],
        promptProfile: localPersona["promptProfile"],
      };
    }),
  );

  return {
    ...root,
    agents: hydratedAgents,
  };
}
