import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALL_PERSONA_PACKS,
  personaProvenanceUseProblem,
  validatePersonaProvenance,
} from "@perfectman/shared";
import { loadSimulationConfig } from "../simulation-config.js";
import { assertRealModelProvenancePreflight } from "../../cli/llm-health-check.js";
import { nonLocalProviderEgress } from "../../llm/provider-egress.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../../../");
const QUICKSTART = "examples/simulations/live-quickstart";
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");
type FilePin = { path: string; sha256: string };
type QuickstartManifest = {
  id: string;
  kind: string;
  subset: { measurement: boolean; config: FilePin; personas: Array<FilePin & { requiredUse: string }> };
  measurementBoundary: { noLiveRunPerformedForRegistration: boolean };
  repositoryBinding: { baseCommitAtRegistration: string; commitCaptureRequiredAtRunTime: boolean };
  documentation: FilePin;
  serving: { serverScript: FilePin; requirements: FilePin };
  model: {
    servedModelId: string;
    repository: string;
    revision: string;
    file: string;
    bytes: number;
    sha256: string;
  };
};
const readJson = (path: string): QuickstartManifest => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as QuickstartManifest;

describe("registered non-measurement live quickstart", () => {
  it("pins the exact registered files and model identity in its manifest", () => {
    const manifest = readJson(`${QUICKSTART}/manifest.json`);
    expect(manifest.id).toBe("local-research-quickstart-qwen25-v1");
    expect(manifest.kind).toBe("nonmeasurement_live_quickstart_registration");
    expect(manifest.subset.measurement).toBe(false);
    expect(manifest.measurementBoundary.noLiveRunPerformedForRegistration).toBe(true);
    expect(manifest.repositoryBinding.baseCommitAtRegistration).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.repositoryBinding.commitCaptureRequiredAtRunTime).toBe(true);

    expect(sha256(manifest.subset.config.path)).toBe(manifest.subset.config.sha256);
    expect(sha256(manifest.documentation.path)).toBe(manifest.documentation.sha256);
    for (const persona of manifest.subset.personas) {
      expect(sha256(persona.path)).toBe(persona.sha256);
      expect(persona.requiredUse).toBe("research_local");
    }
    expect(sha256(manifest.serving.serverScript.path)).toBe(manifest.serving.serverScript.sha256);
    expect(sha256(manifest.serving.requirements.path)).toBe(manifest.serving.requirements.sha256);

    expect(manifest.model).toMatchObject({
      servedModelId: "qwen2.5-1.5b-instruct-q4_k_m",
      repository: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
      revision: "91cad51170dc346986eccefdc2dd33a9da36ead9",
      file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
      bytes: 1117320736,
      sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
    });
  });

  it("loads as a config and passes the production research_local preflight without network access", async () => {
    const config = await loadSimulationConfig(join(ROOT, QUICKSTART, "qwen25-local.example.json"));
    expect(config.agents.map((agent) => agent.id).sort()).toEqual(["mara", "pio"]);
    expect(() => assertRealModelProvenancePreflight(config)).not.toThrow();

    for (const agent of config.agents) {
      expect(agent.llm.providerType).toBe("openai-compatible");
      expect(agent.llm.modelName).toBe("qwen2.5-1.5b-instruct-q4_k_m");
      expect(nonLocalProviderEgress(agent.llm)).toBe(false);

      const provenance = agent.promptProfile.provenance;
      expect(validatePersonaProvenance(provenance).problems).toEqual([]);
      expect(provenance?.originKind).toBe("synthetic_original");
      expect(provenance?.personaId).toBe(agent.promptProfile.personaId);
      expect(personaProvenanceUseProblem(provenance, "research_local")).toBeUndefined();
      expect(personaProvenanceUseProblem(provenance, "published")).toContain("not cleared for published artifacts");
      expect(personaProvenanceUseProblem(provenance, "human_deployment")).toContain("not cleared for human deployment");
      expect(provenance?.permissions).toMatchObject({
        mayUseInLocalResearch: true,
        mayUseInPublishedArtifacts: false,
        mayUseInHumanDeployment: false,
      });
      expect(provenance?.sourceRefs.length).toBeGreaterThan(0);
      for (const source of provenance?.sourceRefs ?? []) {
        expect(["model_generated", "program_generated", "none"]).toContain(source.kind);
        expect(source.consentScope).toBe("none");
        expect(source.consentStatus).toBe("not_applicable");
        expect(source.ref).not.toMatch(/pre-round17|superseded|quarantin/i);
      }
    }
  });

  it("does not reuse the canonical legacy-lineage prompt bodies or style examples", async () => {
    const config = await loadSimulationConfig(join(ROOT, QUICKSTART, "qwen25-local.example.json"));
    for (const agent of config.agents) {
      expect(ALL_PERSONA_PACKS.map((pack) => pack.personaId)).not.toContain(agent.promptProfile.personaId);
      for (const pack of ALL_PERSONA_PACKS) {
        expect(agent.promptProfile.identityFrame).not.toBe(pack.identityFrame);
        expect(agent.promptProfile.voiceGuidelines).not.toEqual(pack.voiceGuidelines);
        for (const example of agent.promptProfile.styleExamples.default) {
          expect(pack.styleExamples).not.toContain(example);
        }
      }
    }
  });
});
