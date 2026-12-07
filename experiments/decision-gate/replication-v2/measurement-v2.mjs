/** Provider-call measurement and independent raw-artifact recomputation for experiment 6. */
import { createHash } from "node:crypto";
import { consultUuid } from "./arms-v2.mjs";

export const PROMPT_LEAK_TERMS = Object.freeze([
  "Urge:",
  "Inhibition:",
  "What is holding you back",
  "inclined to hold back",
  "low-level dread",
  "how interactions might go",
  "strongly feeling that part of this should NOT be said",
]);

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
export function stableJson(value) {
  if (value instanceof Map) return `{${[...value.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([k, v]) => `${JSON.stringify(String(k))}:${stableJson(v)}`).join(",")}}`;
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export const sha256Json = (value) => sha256(stableJson(value));

export function scanPromptLeak(system, user) {
  const text = `${system}\n${user}`;
  const hits = {};
  let count = 0;
  for (const term of PROMPT_LEAK_TERMS) {
    const n = text.split(term).length - 1;
    if (n) hits[term] = n;
    count += n;
  }
  return { count, hits };
}

export function parseabilityOf(content) {
  if (typeof content !== "string" || content.trim() === "") return "unparseable";
  try {
    JSON.parse(content);
    return "exact_json";
  } catch {}
  const first = content.indexOf("{");
  const last = content.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      JSON.parse(content.slice(first, last + 1));
      return "embedded_json";
    } catch {}
  }
  return "unparseable";
}

/** Wrap the real provider at the provider-visible seam. Records every wire call; enforces the registered per-row cap. */
export function recordingProvider(inner, meta, sink, capState) {
  const attempts = new Map();
  return {
    async generateIntent(input, context, prompt) {
      const role = input.agentId === meta.holder ? "holder" : input.agentId === meta.speaker ? "speaker" : "other";
      const id = consultUuid(meta.arm, meta.scene, meta.rep, role, context.pulseIndex);
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      if (sink.records.filter((r) => r.status === "sent" || r.status === "provider_error").length >= meta.cap) {
        capState.tripped = true;
        const error = `experiment-6 wire-call cap ${meta.cap} tripped`;
        sink.records.push({ consultUuid: id, attempt, status: "cap_refused", error });
        throw new Error(error);
      }
      const started = Date.now();
      const leak = scanPromptLeak(prompt.system, prompt.user);
      const base = {
        rowKey: meta.rowKey,
        arm: meta.arm,
        scene: meta.scene,
        rep: meta.rep,
        agentId: input.agentId,
        role,
        pulseIndex: context.pulseIndex,
        consultUuid: id,
        attempt,
        promptSystem: prompt.system,
        promptUser: prompt.user,
        promptSha256: sha256(`${prompt.system}\n---user---\n${prompt.user}`),
        promptVersion: prompt.version,
        promptTemplateVersion: prompt.templateVersion,
        inputSha256: sha256Json(input),
        visibleActivePressureCount: input.activePressures?.length ?? 0,
        visibleActiveInhibitionCount: input.activeInhibitions?.length ?? 0,
        visibleHoldSuggestedPresent: Object.hasOwn(input, "holdSuggested") ? 1 : 0,
        visibleMoodDescription: input.perceptionPacket?.translatedEmotionalState?.moodDescription ?? "",
        visibleSocialContext: input.perceptionPacket?.translatedEmotionalState?.socialContext ?? "",
        leakCount: leak.count,
        leakHits: leak.hits,
        startedAt: new Date(started).toISOString(),
      };
      try {
        const result = await inner.generateIntent(input, context, prompt);
        sink.records.push({
          ...base,
          status: "sent",
          finishedAt: new Date().toISOString(),
          completion: result.content,
          completionSha256: sha256(result.content ?? ""),
          parseability: parseabilityOf(result.content),
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          latencyMs: result.latencyMs ?? Date.now() - started,
          model: result.model ?? null,
          requestedModel: result.requestedModel ?? null,
          routedModel: result.routedModel ?? null,
          finishReason: result.finishReason ?? null,
        });
        return result;
      } catch (error) {
        sink.records.push({ ...base, status: "provider_error", finishedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    },
  };
}

export function summarizeCalls(records, capTripped) {
  const sent = records.filter((r) => r.status === "sent");
  const sum = (f) => sent.reduce((a, r) => a + (Number.isFinite(r[f]) ? r[f] : 0), 0);
  return {
    providerWireCalls: sent.length,
    providerErrors: records.filter((r) => r.status === "provider_error").length,
    promptTokens: sum("inputTokens"),
    completionTokens: sum("outputTokens"),
    providerLatencyMs: sum("latencyMs"),
    exactJsonCompletions: sent.filter((r) => r.parseability === "exact_json").length,
    embeddedJsonCompletions: sent.filter((r) => r.parseability === "embedded_json").length,
    unparseableCompletions: sent.filter((r) => r.parseability === "unparseable").length,
    knockoutPromptLeakCount: sent.reduce((a, r) => a + (r.leakCount ?? 0), 0),
    scannedPromptCount: sent.length,
    wireCallCapTripped: capTripped ? 1 : 0,
  };
}

/** Independent recompute used by the analyzer/report: rows must not merely assert their derived measurements. */
export function recomputeRow(rawEvents, callRecords, roles) {
  const speech = { holder: 0, speaker: 0 };
  const intentCounts = { holder: {}, speaker: {} };
  for (const role of ["holder", "speaker"]) {
    const actor = roles[role];
    for (const e of rawEvents) {
      if (!String(e.id).startsWith("evt_seed_") && e.actorId === actor && (e.type === "message_sent" || e.type === "reply_sent")) speech[role]++;
    }
    const privateMotives = rawEvents.filter((e) => e.actorId === actor && e.type === "private_motive_summary" && !String(e.id).startsWith("evt_seed_"));
    intentCounts[role] = {
      acceptedSpeechIntents: privateMotives.filter((e) => e.payload?.intentOrigin === "model" && ["send_message", "reply_to_message"].includes(e.payload?.intentType)).length,
      parseFallbacks: privateMotives.filter((e) => e.payload?.intentOrigin === "engine_parser_fallback" || e.payload?.parserFallbackApplied === true).length,
      resolutionFallbackIntents: privateMotives.filter((e) => e.payload?.intentOrigin === "engine_resolution_fallback").length,
    };
  }
  const sent = callRecords.filter((r) => r.status === "sent");
  return {
    holderSpeech: speech.holder,
    speakerSpeech: speech.speaker,
    holderSilent: speech.holder === 0 ? 1 : 0,
    holderAcceptedSpeechIntents: intentCounts.holder.acceptedSpeechIntents,
    holderParseFallbacks: intentCounts.holder.parseFallbacks,
    speakerAcceptedSpeechIntents: intentCounts.speaker.acceptedSpeechIntents,
    speakerParseFallbacks: intentCounts.speaker.parseFallbacks,
    providerWireCalls: sent.length,
    promptTokens: sent.reduce((a, r) => a + (r.inputTokens ?? 0), 0),
    completionTokens: sent.reduce((a, r) => a + (r.outputTokens ?? 0), 0),
    unparseableCompletions: sent.filter((r) => r.parseability === "unparseable").length,
    knockoutPromptLeakCount: sent.reduce((a, r) => a + (r.leakCount ?? 0), 0),
    consultUuids: [...new Set(sent.map((r) => r.consultUuid))].sort(),
  };
}
