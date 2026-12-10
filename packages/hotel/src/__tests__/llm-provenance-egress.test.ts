import type { BuiltPrompt, LLMConfig, LLMProvider } from "@perfectman/server/hotel";
import type { PersonaProvenance } from "@perfectman/shared";
import { describe, expect, it } from "vitest";
import { ChainExhaustedError, LlmChain } from "../llm/chain.js";
import type { MakeProvider } from "../llm/chain.js";
import type { LlmLink } from "../llm/chain-config.js";
import { LlmGovernor } from "../llm/governor.js";
import { narratorChainAuthorizer, personaChainEgressAuthorizer, personaChainLinkEgressProblem } from "../llm/provenance-egress.js";
import { compiledGeneratedRoomScenario, compiledScenario } from "../testing/helpers.js";
import { ManualClock } from "../testing/manual-clock.js";

const provenance = (over: Partial<PersonaProvenance> = {}): PersonaProvenance => ({
  schemaVersion: 1,
  personaId: "maya",
  displayName: "Maya",
  originKind: "synthetic_original",
  status: "active",
  authoredBy: "test",
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
  sourceRefs: [{ kind: "program_generated", ref: "generator", consentScope: "none", consentStatus: "not_applicable" }],
  transformation: { method: "synthetic_rewrite", identifiersRemoved: true, incidentsRemovedOrFictionalized: true, relationshipGraphFictionalized: true, styleParaphrased: true },
  sensitivity: { psychologicalInferences: false, relationshipInferences: false, incidentReferences: false, directStyleEvidence: false },
  permissions: { mayUseInLocalResearch: true, mayUseInPublishedArtifacts: true, mayUseInHumanDeployment: true },
  decisionRefs: ["test"],
  ...over,
});

const profile = (p: PersonaProvenance | undefined = provenance()) => ({ personaId: "maya", ...(p ? { provenance: p } : {}) });

describe("persona chain provider-egress authorization", () => {
  it("keeps actual generated-room personas closed for loopback and egress while the explicit synthetic chain fixture reaches only loopback", () => {
    type Compiled = { config: { agents: Array<{ promptProfile: { personaId: string; provenance?: PersonaProvenance } }> } };
    const local = { baseUrl: "http://127.0.0.1:11434/v1" };
    const hosted = { baseUrl: "https://hosted.invalid/v1" };
    const generated = (compiledGeneratedRoomScenario().body as Compiled).config.agents.map((a) => a.promptProfile);
    expect(generated).toHaveLength(3);
    for (const profile of generated) {
      expect(profile.provenance).toMatchObject({
        originKind: "unknown",
        permissions: { mayUseInLocalResearch: false, mayUseInPublishedArtifacts: false, mayUseInHumanDeployment: false },
      });
      expect(personaChainLinkEgressProblem(local, profile)).toContain("not cleared for local research use");
      expect(personaChainLinkEgressProblem(hosted, profile)).toContain("unknown provenance may not be sent to a non-local provider");
    }

    const synthetic = (compiledScenario().body as Compiled).config.agents.map((a) => a.promptProfile);
    expect(synthetic).toHaveLength(3);
    for (const profile of synthetic) {
      expect(profile.provenance).toMatchObject({ originKind: "synthetic_original" });
      expect(personaChainLinkEgressProblem(local, profile)).toBeUndefined();
      expect(personaChainLinkEgressProblem(hosted, profile)).toContain("explicit provider_egress consent");
    }
  });

  it("fails real loopback and hosted provider use closed without a profile", () => {
    expect(personaChainLinkEgressProblem({ baseUrl: "http://127.0.0.1:11434/v1" }, undefined)).toContain("unavailable");
    expect(personaChainLinkEgressProblem({ baseUrl: "https://hosted.invalid/v1" }, undefined)).toContain("unavailable");
  });

  it("permits research-cleared loopback inference and rejects unknown or withdrawn research-local consent", () => {
    const local = { baseUrl: "http://127.0.0.1:11434/v1" };
    expect(personaChainLinkEgressProblem(local, profile())).toBeUndefined();
    for (const consentStatus of ["unknown", "withdrawn"] as const) {
      const p = provenance({ sourceRefs: [{ kind: "interview", ref: "old", consentScope: "research_local", consentStatus }] });
      expect(personaChainLinkEgressProblem(local, profile(p))).toContain("derived input");
    }
  });

  it("disables hosted narrator traffic and requires every cast profile for loopback narrator traffic", () => {
    const auth = narratorChainAuthorizer(() => [profile()]);
    expect(auth("narrator", { name: "hosted", baseUrl: "https://hosted.invalid/v1", apiKeyEnv: "K", model: "m" }, "prompt")).toContain("hosted narrator model use is disabled");
    expect(auth("narrator", { name: "local", baseUrl: "http://127.0.0.1:11434/v1", apiKeyEnv: "K", model: "m" }, "prompt")).toBeUndefined();
    expect(narratorChainAuthorizer(() => undefined)("narrator", { name: "local", baseUrl: "http://127.0.0.1:11434/v1", apiKeyEnv: "K", model: "m" }, "prompt")).toContain("unavailable");
  });

  it("permits an egress-cleared synthetic persona and rejects a mismatched ledger or missing machine-leaving permission", () => {
    const hosted = { baseUrl: "https://hosted.invalid/v1" };
    expect(personaChainLinkEgressProblem(hosted, profile())).toBeUndefined();

    const noEgress = provenance({ permissions: { mayUseInLocalResearch: true, mayUseInPublishedArtifacts: true, mayUseInHumanDeployment: false } });
    expect(personaChainLinkEgressProblem(hosted, profile(noEgress))).toContain("not cleared");

    const mismatched = provenance({ personaId: "someone-else" });
    expect(personaChainLinkEgressProblem(hosted, profile(mismatched))).toContain("someone-else");
  });

  it("never lets a loopback first link launder a hosted failover: policy is enforced before the failover attempt", async () => {
    const local: LlmLink = { name: "local", baseUrl: "http://127.0.0.1:11434/v1", apiKeyEnv: "K", model: "local-model" };
    const hosted: LlmLink = { name: "hosted", baseUrl: "https://hosted.invalid/v1", apiKeyEnv: "K", model: "hosted-model" };
    const base: LLMConfig = {
      providerType: "openai-compatible",
      baseUrl: local.baseUrl,
      apiKeyEnv: "K",
      modelName: local.model,
      maxInputTokens: 6000,
      maxOutputTokens: 400,
      temperature: 0.8,
      timeoutMs: 5000,
      retryCount: 0,
    };
    const prompt: BuiltPrompt = { system: "You are Maya.", user: "Place.", inputTokensEstimate: 20, purpose: "action_intent", version: "v", templateVersion: "t" };
    const input = { agentId: "maya", perceptionPacket: { visibleContextEvents: [] } };
    const constructed: string[] = [];
    const make: MakeProvider = (config) => {
      constructed.push(config.modelName);
      const provider: LLMProvider = {
        generateIntent: async () => {
          if (config.modelName === "local-model") throw new Error("local link down");
          return { content: JSON.stringify({ intentType: "send_message", visibleContent: "hosted answer", privateMotiveSummary: "x" }), usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1, model: config.modelName };
        },
      };
      return provider;
    };
    const denied = provenance({ permissions: { mayUseInLocalResearch: true, mayUseInPublishedArtifacts: true, mayUseInHumanDeployment: false } });
    const clock = new ManualClock();
    const chain = new LlmChain({
      links: [local, hosted],
      clock,
      runId: 1,
      simulationId: "s",
      governor: new LlmGovernor(clock),
      prices: {},
      env: { K: "k" } as NodeJS.ProcessEnv,
      makeProvider: make,
      authorizeLink: personaChainEgressAuthorizer(() => profile(denied)),
    });

    await expect(chain.provider(base, "maya").generateIntent(input as never, undefined as never, prompt)).rejects.toBeInstanceOf(ChainExhaustedError);
    expect(constructed).toEqual(["local-model"]);
    expect(chain.snapshot().links[1]?.skipped).toMatchObject({ unauthorized: 1 });
    expect(chain.counters()["llm_skipped_hosted_unauthorized"]).toBe(1);
  });

  it("fails closed when the authorization hook itself throws", async () => {
    const hosted: LlmLink = { name: "hosted", baseUrl: "https://hosted.invalid/v1", apiKeyEnv: "K", model: "hosted-model" };
    const constructed: string[] = [];
    const make: MakeProvider = (config) => {
      constructed.push(config.modelName);
      return { generateIntent: async () => ({ content: "{}", usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1, model: config.modelName }) };
    };
    const clock = new ManualClock();
    const chain = new LlmChain({
      links: [hosted],
      clock,
      runId: 1,
      simulationId: "s",
      governor: new LlmGovernor(clock),
      prices: {},
      env: { K: "k" } as NodeJS.ProcessEnv,
      makeProvider: make,
      authorizeLink: () => { throw new Error("profile lookup exploded"); },
    });
    const base = { providerType: "openai-compatible", baseUrl: hosted.baseUrl, apiKeyEnv: "K", modelName: hosted.model, maxInputTokens: 6000, maxOutputTokens: 400, temperature: 0, timeoutMs: 1000, retryCount: 0 } satisfies LLMConfig;
    const prompt = { system: "s", user: "u", inputTokensEstimate: 2, purpose: "action_intent", version: "v", templateVersion: "t" } satisfies BuiltPrompt;

    await expect(chain.provider(base, "maya").generateIntent({} as never, undefined as never, prompt)).rejects.toBeInstanceOf(ChainExhaustedError);
    expect(constructed).toEqual([]);
    expect(chain.snapshot().links[0]?.skipped).toMatchObject({ unauthorized: 1 });
  });

  it("reauthorizes inside the governor after a wait/retry and blocks the second provider attempt after revocation", async () => {
    const hosted: LlmLink = { name: "hosted", baseUrl: "https://hosted.invalid/v1", apiKeyEnv: "K", model: "hosted-model" };
    let denied = false;
    let auth = 0;
    let calls = 0;
    const make: MakeProvider = () => ({
      generateIntent: async () => {
        calls++;
        denied = true;
        throw Object.assign(new Error("rate limited"), { status: 429 });
      },
    });
    const clock = new ManualClock();
    const chain = new LlmChain({
      links: [hosted],
      clock,
      runId: 1,
      simulationId: "s",
      governor: new LlmGovernor(clock, () => 0.5),
      prices: {},
      env: { K: "k" } as NodeJS.ProcessEnv,
      makeProvider: make,
      authorizeLink: () => (auth++, denied ? "consent withdrawn" : undefined),
    });
    const base = { providerType: "openai-compatible", baseUrl: hosted.baseUrl, apiKeyEnv: "K", modelName: hosted.model, maxInputTokens: 6000, maxOutputTokens: 400, temperature: 0, timeoutMs: 1000, retryCount: 1 } satisfies LLMConfig;
    const prompt = { system: "s", user: "u", inputTokensEstimate: 2, purpose: "action_intent", version: "v", templateVersion: "t" } satisfies BuiltPrompt;
    const pending = chain.provider(base, "maya").generateIntent({} as never, undefined as never, prompt).catch((e: unknown) => e);
    await clock.advance(2000);
    const err = await pending;
    expect(err).toBeInstanceOf(ChainExhaustedError);
    expect(calls).toBe(1);
    expect(auth).toBeGreaterThanOrEqual(3);
    expect(chain.snapshot().links[0]?.skipped.unauthorized).toBe(1);
  });
});
