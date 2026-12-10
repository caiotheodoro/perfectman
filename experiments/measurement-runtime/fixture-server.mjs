#!/usr/bin/env node
/**
 * Synthetic v2-binding fixture server. It implements the row/session/call wire
 * contract without a model, so tests can exercise exact linkage with no live
 * inference and no measurement claim.
 */
import { createServer } from "node:http";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { canonicalJson, sha256Canonical, sha256Text, ROW_ID_PATTERN } from "./envelope.mjs";

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const MEASUREMENT_FIELDS = ["envelopeId", "rowId", "serverInstanceId", "sourceCommit", "configSha256", "modelSha256"].sort();

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i]] = argv[i + 1];
  return out;
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolvePromise, rejectPromise) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { data += chunk; });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(data || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("request body is not a JSON object");
        resolvePromise(parsed);
      } catch (err) {
        rejectPromise(err);
      }
    });
    req.on("error", rejectPromise);
  });
}

export function createFixtureBindingServer(options) {
  for (const field of ["envelopeId", "serverInstanceId", "sourceCommit", "configSha256", "modelSha256", "modelId", "callsPath", "sessionsPath"]) {
    if (!options[field]) throw new Error(`missing ${field}`);
  }
  if (!HEX40.test(options.sourceCommit)) throw new Error("sourceCommit must be a full lowercase commit hash");
  if (!HEX64.test(options.configSha256)) throw new Error("configSha256 must be a lowercase sha256 digest");
  if (!HEX64.test(options.modelSha256)) throw new Error("modelSha256 must be a lowercase sha256 digest");
  mkdirSync(dirname(options.callsPath), { recursive: true });
  mkdirSync(dirname(options.sessionsPath), { recursive: true });
  let activeRow = null;
  const completedRows = new Set();
  const rowCounts = new Map();
  const processBinding = () => ({
    envelopeId: options.envelopeId,
    serverInstanceId: options.serverInstanceId,
    sourceCommit: options.sourceCommit,
    configSha256: options.configSha256,
    modelSha256: options.modelSha256,
  });
  const writeSession = (event, rowId, extra = {}) => {
    appendFileSync(options.sessionsPath, `${canonicalJson({
      kind: "perfectman-live-row-session-v2",
      event,
      rowId,
      ts: 0,
      ...processBinding(),
      ...extra,
    })}\n`);
  };
  const exactMeasurement = (measurement, rowId) => {
    if (!measurement || typeof measurement !== "object" || Array.isArray(measurement)) return "request.measurement is missing or not an object";
    if (JSON.stringify(Object.keys(measurement).sort()) !== JSON.stringify(MEASUREMENT_FIELDS)) return "request.measurement must contain exactly the six binding fields";
    const expected = { rowId, ...processBinding() };
    for (const [key, value] of Object.entries(expected)) {
      if (measurement[key] !== value) return `request.measurement.${key} does not match the active row/process binding`;
    }
    return null;
  };

  return createServer(async (req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (req.method === "GET" && path === "/v1/models") {
      send(res, 200, { object: "list", data: [{ id: options.modelId, object: "model" }] });
      return;
    }
    if (req.method !== "POST" || !["/v1/chat/completions", "/measurement/rows/open", "/measurement/rows/close"].includes(path)) {
      send(res, 404, { error: { message: "unknown endpoint" } });
      return;
    }
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      send(res, 400, { error: { message: `request body is not parseable JSON: ${err.message}` } });
      return;
    }
    if (path === "/measurement/rows/open") {
      if (JSON.stringify(Object.keys(body).sort()) !== JSON.stringify(MEASUREMENT_FIELDS)) {
        send(res, 400, { error: { message: "open body must contain exactly the row/process binding fields" } });
        return;
      }
      if (!ROW_ID_PATTERN.test(body.rowId)) {
        send(res, 400, { error: { message: "rowId is malformed" } });
        return;
      }
      for (const [key, value] of Object.entries(processBinding())) {
        if (body[key] !== value) {
          send(res, 409, { error: { message: `open ${key} does not match this server process` } });
          return;
        }
      }
      if (activeRow) {
        send(res, 409, { error: { message: `row ${activeRow} is already open` } });
        return;
      }
      if (completedRows.has(body.rowId)) {
        send(res, 409, { error: { message: "rowId has already been closed and cannot be reused" } });
        return;
      }
      activeRow = body.rowId;
      rowCounts.set(body.rowId, 0);
      writeSession("open", body.rowId);
      send(res, 200, { ok: true, rowId: body.rowId });
      return;
    }
    if (path === "/measurement/rows/close") {
      if (JSON.stringify(Object.keys(body).sort()) !== JSON.stringify(["expectedCallCount", "rowId"])) {
        send(res, 400, { error: { message: "close body must contain exactly rowId and expectedCallCount" } });
        return;
      }
      if (activeRow !== body.rowId) {
        send(res, 409, { error: { message: "the named row is not open" } });
        return;
      }
      if (!Number.isInteger(body.expectedCallCount) || body.expectedCallCount < 0) {
        send(res, 400, { error: { message: "expectedCallCount must be a non-negative integer" } });
        return;
      }
      const actual = rowCounts.get(body.rowId) ?? 0;
      writeSession("close", body.rowId, { expectedCallCount: body.expectedCallCount, actualCallCount: actual });
      completedRows.add(body.rowId);
      activeRow = null;
      if (actual !== body.expectedCallCount) {
        send(res, 409, { error: { message: `exact call count mismatch: harness expected ${body.expectedCallCount}, server accepted ${actual}` } });
        return;
      }
      send(res, 200, { ok: true, rowId: body.rowId, callCount: actual });
      return;
    }

    if (!activeRow) {
      send(res, 409, { error: { message: "no measurement row is open" } });
      return;
    }
    const measurementProblem = exactMeasurement(body.measurement, activeRow);
    if (measurementProblem) {
      send(res, 409, { error: { message: measurementProblem } });
      return;
    }
    if (body.model !== options.modelId) {
      send(res, 404, { error: { message: `unknown model ${JSON.stringify(body.model)}` } });
      return;
    }
    const ordinal = (rowCounts.get(activeRow) ?? 0) + 1;
    rowCounts.set(activeRow, ordinal);
    const callId = `${activeRow}/call/${ordinal}`;
    const completion = JSON.stringify({ speech: null, syntheticFixture: true });
    appendFileSync(options.callsPath, `${canonicalJson({
      kind: "perfectman-live-call-v2",
      schemaVersion: 2,
      ts: 0,
      timestampAuthority: "self_asserted_not_external",
      rowId: activeRow,
      callOrdinal: ordinal,
      callId,
      ...processBinding(),
      model: options.modelId,
      gguf_sha256: options.modelSha256,
      llama_cpp_python: "synthetic-fixture",
      threads: 1,
      wall_s: 0,
      cpu_s: 0,
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      finish_reason: "stop",
      loadavg_1m: 0,
      request: body,
      requestCanonicalSha256: sha256Canonical(body),
      completion,
      completionSha256: sha256Text(completion),
    })}\n`);
    send(res, 200, {
      id: "synthetic-fixture-completion",
      object: "chat.completion",
      created: 0,
      model: options.modelId,
      choices: [{ index: 0, message: { role: "assistant", content: completion }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      measurement: { rowId: activeRow, callId, callOrdinal: ordinal },
    });
  });
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const server = createFixtureBindingServer({
    envelopeId: args["--envelope-id"],
    serverInstanceId: args["--server-instance-id"],
    sourceCommit: args["--source-commit"],
    configSha256: args["--config-sha256"],
    modelSha256: args["--model-sha256"],
    modelId: args["--model-id"],
    callsPath: args["--calls"],
    sessionsPath: args["--sessions"],
  });
  const port = Number(args["--port"] ?? 0);
  server.listen(port, "127.0.0.1", () => {
    console.log(`ready ${server.address().port}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
