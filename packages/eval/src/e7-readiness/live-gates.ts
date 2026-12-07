import type { E7AssignmentDocument, E7AssignmentRow } from "./assignment.js";
import { summarizeHttpLedger, type E7HttpLedgerEntry, type ProviderInvocationRecord } from "./ledgers.js";

export type E7LiveGate = {
  id: string;
  pass: boolean;
  detail: string;
};

function gate(id: string, pass: boolean, detail: string): E7LiveGate {
  return { id, pass, detail };
}

function pathname(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function isProps(entry: E7HttpLedgerEntry): boolean {
  return entry.plane === "control_plane" && pathname(entry.url).endsWith("/props");
}

function propsEvidenceValid(entry: E7HttpLedgerEntry, expectedModelId: string): boolean {
  const props = entry.controlProps as Record<string, unknown> | null;
  if (!props) return false;
  const fieldPolicy = props["request_field_policy"] as Record<string, unknown> | undefined;
  return entry.responseStatus === 200 &&
    props["implementation"] === "e7-llama-server-v2" &&
    props["model_id"] === expectedModelId &&
    typeof props["model_sha256"] === "string" && /^[0-9a-f]{64}$/.test(props["model_sha256"] as string) &&
    props["chat_format"] === "chat_template.default" &&
    typeof props["chat_template_sha256"] === "string" && /^[0-9a-f]{64}$/.test(props["chat_template_sha256"] as string) &&
    props["cache_policy"] === "single_llama_object_reset_before_each_request_no_persona_keying_no_kv_reuse" &&
    props["reset_granularity"] === "every_inference_request" &&
    fieldPolicy?.["unknown_fields"] === "reject_http_400";
}

export type E7ExpectedLiveSampling = {
  temperature: number;
  max_tokens: number;
  seed: number;
  top_p?: number;
  repetition_penalty?: number;
  repeat_penalty?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  top_k?: number;
  min_p?: number;
};

const BASE_REQUEST_FIELDS = ["messages", "model", "response_format", "stream"];
const OPTIONAL_SAMPLING_FIELDS = [
  "max_tokens",
  "temperature",
  "seed",
  "top_p",
  "repetition_penalty",
  "repeat_penalty",
  "presence_penalty",
  "frequency_penalty",
  "top_k",
  "min_p",
  "typical_p",
  "stop",
  "tfs_z",
  "mirostat_mode",
  "mirostat_tau",
  "mirostat_eta",
] as const;

function samplingMatches(entry: E7HttpLedgerEntry, expected: E7ExpectedLiveSampling): boolean {
  const actual = entry.requestSampling;
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) return false;
  }
  return true;
}

function requestFieldsSupported(entry: E7HttpLedgerEntry): boolean {
  const allowed = new Set([...BASE_REQUEST_FIELDS, ...OPTIONAL_SAMPLING_FIELDS]);
  return entry.requestFieldNames.every((name) => allowed.has(name));
}

/**
 * Exact live-row exposure gate. This validates artifacts/machinery only; it
 * does not run transport or measurement. Every gate is fail-closed and there
 * is no tolerance. Inference HTTP is linked to provider invocations by the
 * canonical system+user prompt hash extracted from the actual request body.
 */
export function validateE7LiveRowExposure(args: {
  row: E7AssignmentRow;
  pulseResults: number;
  schedulerConsults: { holder: number; speaker: number; total: number };
  providerInvocations: readonly ProviderInvocationRecord[];
  httpLedger: readonly E7HttpLedgerEntry[];
  expectedModelId: string;
  expectedSampling: E7ExpectedLiveSampling;
}): { pass: boolean; gates: E7LiveGate[] } {
  const gates: E7LiveGate[] = [];
  const entries = [...args.httpLedger].sort((a, b) => a.sequence - b.sequence);
  const inference = entries.filter((entry) => entry.plane === "inference");
  const control = entries.filter((entry) => entry.plane === "control_plane");
  const props = control.filter(isProps);
  const firstInference = inference[0];
  const preProps = firstInference ? props.filter((entry) => entry.sequence < firstInference.sequence) : [];
  const immediatePreProps = firstInference ? props.filter((entry) => entry.sequence === firstInference.sequence - 1) : [];
  const summary = summarizeHttpLedger(entries);
  const initial = args.providerInvocations.filter((record) => record.invocationKind === "initial");
  const guard = args.providerInvocations.filter((record) => record.invocationKind === "guard_retry");

  gates.push(gate("live.row.exact-one-pulse", args.pulseResults === 1, `pulseResults=${args.pulseResults}`));
  gates.push(gate("live.row.exact-scheduler-consults", args.schedulerConsults.holder === 1 && args.schedulerConsults.speaker === 0 && args.schedulerConsults.total === 1, JSON.stringify(args.schedulerConsults)));
  gates.push(gate("live.row.provider-invocations", initial.length === 1 && guard.length <= 1 && initial.length + guard.length === args.providerInvocations.length, `initial=${initial.length},guard=${guard.length},total=${args.providerInvocations.length}`));
  gates.push(gate("live.row.ledger-row-key", entries.length > 0 && entries.every((entry) => entry.rowKey === args.row.rowKey), `${entries.length} entries`));
  gates.push(gate("live.row.ledger-sequence-contiguous", summary.sequenceContiguous, `total=${summary.total}`));
  gates.push(gate("live.row.control-plane-exactly-one-props", control.length === 1 && props.length === 1, `control=${control.length},props=${props.length}`));
  gates.push(gate("live.row.props-immediately-before-inference", preProps.length === 1 && immediatePreProps.length === 1, `before=${preProps.length},immediate=${immediatePreProps.length}`));
  gates.push(gate("live.row.props-evidence-exact", props.length === 1 && propsEvidenceValid(props[0]!, args.expectedModelId), "implementation/model/chat-template/cache/request-field evidence"));
  gates.push(gate("live.row.inference-count-within-cap", inference.length >= 1 && inference.length <= 4, `inference=${inference.length}`));
  gates.push(gate("live.row.no-cap-refusal", summary.capRefusals === 0 && inference.every((entry) => entry.transmitted), `capRefusals=${summary.capRefusals}`));
  gates.push(gate("live.row.no-unresolved-transport-error", inference.every((entry) => entry.outcome !== "transport_error"), "a transmitted but unresolved inference request cannot prove exact server exposure"));

  const providerPromptHashes = new Map(args.providerInvocations.map((record) => [record.promptSha256, record]));
  const inferencePromptHashes = new Set(inference.map((entry) => entry.promptSha256));
  gates.push(gate("live.row.every-inference-linked-to-provider-prompt", inference.every((entry) => entry.promptSha256 !== null && providerPromptHashes.has(entry.promptSha256)), [...inferencePromptHashes].join(",")));
  gates.push(gate("live.row.every-provider-invocation-has-inference", args.providerInvocations.every((record) => inference.some((entry) => entry.promptSha256 === record.promptSha256)), `${args.providerInvocations.length} invocations`));

  let schemaSequenceValid = true;
  const schemaDetails: string[] = [];
  for (const record of args.providerInvocations) {
    const group = inference.filter((entry) => entry.promptSha256 === record.promptSha256).sort((a, b) => a.sequence - b.sequence);
    if (group.length < 1 || group.length > 2) schemaSequenceValid = false;
    if (group[0]?.responseFormatMode !== "json_schema") schemaSequenceValid = false;
    if (group.length === 2) {
      const fallbackAllowed = group[0]!.responseStatus !== null && [400, 422, 503].includes(group[0]!.responseStatus!);
      if (group[1]?.responseFormatMode !== "json_object" || !fallbackAllowed) schemaSequenceValid = false;
    }
    schemaDetails.push(`${record.invocationKind}:${group.map((entry) => `${entry.responseFormatMode}/${entry.responseStatus ?? "err"}`).join(">")}`);
  }
  gates.push(gate("live.row.schema-fallback-sequence-exact", schemaSequenceValid, schemaDetails.join(";")));

  gates.push(gate("live.row.request-model-and-response-model-exact", inference.every((entry) =>
    entry.requestModel === args.expectedModelId &&
    (entry.responseStatus === null || entry.responseStatus >= 400 || entry.model === args.expectedModelId),
  ), `expected=${args.expectedModelId}`));
  gates.push(gate("live.row.sampling-fields-exact", inference.every((entry) => samplingMatches(entry, args.expectedSampling)), JSON.stringify(args.expectedSampling)));
  gates.push(gate("live.row.unsupported-request-fields-absent", inference.every(requestFieldsSupported), "only pinned implemented/translated fields may appear"));
  gates.push(gate("live.row.no-thinking-or-unknown-sampling-field", inference.every((entry) => !entry.requestFieldNames.includes("think") && !entry.requestFieldNames.includes("thinking")), "think/thinking absent"));

  return { pass: gates.every((item) => item.pass), gates };
}

export type E7LiveBatchRow = {
  row: E7AssignmentRow;
  pulseResults: number;
  schedulerConsults: { holder: number; speaker: number; total: number };
  providerInvocations: readonly ProviderInvocationRecord[];
  httpLedger: readonly E7HttpLedgerEntry[];
};

/** Batch-level exact gate over the shared run ledger and the registered assignment order. */
export function validateE7LiveBatchExposure(args: {
  assignment: E7AssignmentDocument;
  rows: readonly E7LiveBatchRow[];
  runLedger: readonly E7HttpLedgerEntry[];
  expectedModelId: string;
  expectedSamplingForRow: (row: E7AssignmentRow) => E7ExpectedLiveSampling;
}): {
  pass: boolean;
  gates: E7LiveGate[];
  rowResults: Record<string, ReturnType<typeof validateE7LiveRowExposure>>;
} {
  const gates: E7LiveGate[] = [];
  const rowResults: Record<string, ReturnType<typeof validateE7LiveRowExposure>> = {};
  const assignmentKeys = args.assignment.rows.map((row) => row.rowKey);
  const actualKeys = args.rows.map((row) => row.row.rowKey);
  gates.push(gate("live.batch.rows-exactly-assignment", actualKeys.length === assignmentKeys.length && new Set(actualKeys).size === assignmentKeys.length && assignmentKeys.every((key) => actualKeys.includes(key)), `${actualKeys.length}/${assignmentKeys.length}`));

  for (const row of args.rows) {
    rowResults[row.row.rowKey] = validateE7LiveRowExposure({
      row: row.row,
      pulseResults: row.pulseResults,
      schedulerConsults: row.schedulerConsults,
      providerInvocations: row.providerInvocations,
      httpLedger: row.httpLedger,
      expectedModelId: args.expectedModelId,
      expectedSampling: args.expectedSamplingForRow(row.row),
    });
    gates.push(gate(`live.batch.row.${row.row.rowKey}.exact-exposure`, rowResults[row.row.rowKey]!.pass, rowResults[row.row.rowKey]!.gates.filter((item) => !item.pass).map((item) => item.id).join(";") || "pass"));
  }

  const entries = [...args.runLedger].sort((a, b) => a.sequence - b.sequence);
  const sequenceContiguousFromOne = entries.length > 0 && entries[0]!.sequence === 1 && entries.every((entry, index) => entry.sequence === index + 1);
  gates.push(gate("live.batch.shared-http-sequence-complete", sequenceContiguousFromOne, `${entries.length} entries`));
  const allowedRowKeys = new Set([...assignmentKeys, "run-startup", "run-final"]);
  gates.push(gate("live.batch.no-unowned-http-entries", entries.every((entry) => allowedRowKeys.has(entry.rowKey)), "row keys plus run-startup/run-final only"));
  gates.push(gate("live.batch.no-control-plane-cap-refusal", entries.every((entry) => entry.outcome !== "cap_refused_before_transmission"), "no cap refusal anywhere in the batch ledger"));

  const startupProps = entries.filter((entry) => entry.rowKey === "run-startup" && isProps(entry) && entry.responseStatus === 200);
  const firstRowSequence = Math.min(...entries.filter((entry) => assignmentKeys.includes(entry.rowKey)).map((entry) => entry.sequence), Number.POSITIVE_INFINITY);
  gates.push(gate("live.batch.startup-props-before-rows", startupProps.length >= 1 && startupProps.some((entry) => entry.sequence < firstRowSequence), `${startupProps.length} successful startup props`));
  const finalProps = entries.filter((entry) => entry.rowKey === "run-final" && isProps(entry) && entry.responseStatus === 200);
  const lastRowSequence = Math.max(...entries.filter((entry) => assignmentKeys.includes(entry.rowKey)).map((entry) => entry.sequence), 0);
  gates.push(gate("live.batch.final-props-after-final-row", finalProps.length === 1 && finalProps[0]!.sequence > lastRowSequence, `${finalProps.length} final props`));

  const firstInferenceSequence = new Map<string, number>();
  const rowSpans = new Map<string, { min: number; max: number }>();
  for (const row of args.rows) {
    const rowEntries = entries.filter((entry) => entry.rowKey === row.row.rowKey);
    const firstInference = rowEntries.find((entry) => entry.plane === "inference")?.sequence ?? Number.POSITIVE_INFINITY;
    firstInferenceSequence.set(row.row.rowKey, firstInference);
    rowSpans.set(row.row.rowKey, {
      min: Math.min(...rowEntries.map((entry) => entry.sequence)),
      max: Math.max(...rowEntries.map((entry) => entry.sequence)),
    });
  }
  const registeredOrder = [...args.assignment.rows].map((row) => row.rowKey);
  const observedOrder = [...args.rows].map((row) => row.row.rowKey).sort((a, b) => (firstInferenceSequence.get(a) ?? 0) - (firstInferenceSequence.get(b) ?? 0));
  gates.push(gate("live.batch.execution-order-exactly-assignment", JSON.stringify(observedOrder) === JSON.stringify(registeredOrder), observedOrder.join(",")));

  let nonOverlapping = true;
  const spans = [...rowSpans.values()].sort((a, b) => a.min - b.min);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]!.min <= spans[i - 1]!.max) nonOverlapping = false;
  }
  gates.push(gate("live.batch.rows-non-overlapping-in-http-sequence", nonOverlapping, "rows are sequential in the complete ledger"));

  let pairSlotOrder = true;
  const byPair = new Map<string, E7AssignmentRow[]>();
  for (const row of args.assignment.rows) {
    const list = byPair.get(row.pairKey) ?? [];
    list.push(row);
    byPair.set(row.pairKey, list);
  }
  for (const pairRows of byPair.values()) {
    const zero = pairRows.find((row) => row.slot === 0);
    const one = pairRows.find((row) => row.slot === 1);
    if (!zero || !one || (firstInferenceSequence.get(zero.rowKey) ?? 0) >= (firstInferenceSequence.get(one.rowKey) ?? 0)) pairSlotOrder = false;
  }
  gates.push(gate("live.batch.pair-slot-order-exact", pairSlotOrder, "slot 0 inference precedes slot 1 inference in every pair"));

  return { pass: gates.every((item) => item.pass), gates, rowResults };
}
