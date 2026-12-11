"""OpenAI-compatible llama.cpp server with exact live-measurement row/call binding.

This is the v2 measurement serving contract. It is not a timestamping or
external-witnessing service. It binds every accepted model call to:

- one pre-generated row id in an explicit open row session;
- the startup envelope id, source commit, clean configuration digest, model
  artifact digest, and server instance id supplied at process start;
- a server-assigned ordinal whose call id is exactly `<row-id>/call/<ordinal>`.

A completion request without an open row, or whose `measurement` object does
not exactly match that row and process binding, is rejected before the model is
called. Messages, declared sampling fields, and response-format constraints pass
through to llama.cpp; the measurement object itself is never part of the model
input, and no completion is added, removed, or repaired. One request is served
at a time, as in the historical v1 server.

Needs `llama-cpp-python` in the interpreter that runs this file. It is not a
dependency of any package in this repository.
"""

from __future__ import annotations

import argparse
import hashlib
import math
import json
import os
import re
import resource
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROW_ID = re.compile(r"^row-[0-9a-f]{32}$")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
HEX40 = re.compile(r"^[0-9a-f]{40}$")
MEASUREMENT_FIELDS = {"envelopeId", "rowId", "serverInstanceId", "sourceCommit", "configSha256", "modelSha256"}


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def canonical_bytes(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def canonical_sha256(value: object) -> str:
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def flatten(messages: list[dict]) -> list[dict]:
    """Text parts of multi-part content joined; the engine sends no images here."""
    out = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, list):
            content = "".join(part.get("text", "") for part in content if part.get("type") == "text")
        out.append({"role": message["role"], "content": content})
    return out


def response_format(body: dict) -> dict | None:
    fmt = body.get("response_format")
    if not isinstance(fmt, dict):
        return None
    if fmt.get("type") == "json_schema":
        return {"type": "json_object", "schema": fmt["json_schema"]["schema"]}
    if fmt.get("type") == "json_object":
        return {"type": "json_object"}
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--n-ctx", type=int, default=8192)
    parser.add_argument("--contexts", type=int, default=5)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--sessions", type=Path, required=True)
    parser.add_argument("--model-id", required=True)
    parser.add_argument("--gguf", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--envelope-id", required=True)
    parser.add_argument("--server-instance-id", required=True)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--config-sha256", required=True)
    parser.add_argument("--max-cpu-seconds", type=float, default=None,
                        help="optional hard host-protection RLIMIT_CPU cap; reaching it kills the server and invalidates the measurement attempt")
    args = parser.parse_args()

    if args.max_cpu_seconds is not None:
        if args.max_cpu_seconds <= 0:
            raise SystemExit("--max-cpu-seconds must be positive when supplied")
        hard = math.ceil(args.max_cpu_seconds)
        resource.setrlimit(resource.RLIMIT_CPU, (hard, hard))

    if not HEX40.fullmatch(args.source_commit):
        raise SystemExit("--source-commit must be a full lowercase commit hash")
    if not HEX64.fullmatch(args.config_sha256):
        raise SystemExit("--config-sha256 must be a lowercase sha256 hex digest")

    actual = sha256_of(args.gguf)
    if actual != args.sha256.lower():
        raise SystemExit(f"sha256 {actual} is not the declared {args.sha256}")

    import llama_cpp  # imported late: optional dependency

    contexts: dict[str, object] = {}
    active_row: dict | None = None
    completed_rows: set[str] = set()
    row_call_counts: dict[str, int] = {}

    def context_for(messages: list[dict]):
        system = next((message["content"] for message in messages if message["role"] == "system"), "")
        key = hashlib.sha256((system or "")[:1024].encode()).hexdigest()
        llm = contexts.pop(key, None)
        if llm is None:
            if len(contexts) >= args.contexts:
                contexts.pop(next(iter(contexts))).close()
            llm = llama_cpp.Llama(
                model_path=str(args.gguf),
                n_ctx=args.n_ctx,
                n_threads=args.threads,
                n_threads_batch=args.threads,
                verbose=False,
                seed=0,
            )
        contexts[key] = llm
        return llm

    args.log.parent.mkdir(parents=True, exist_ok=True)
    args.sessions.parent.mkdir(parents=True, exist_ok=True)
    log = args.log.open("a")
    sessions = args.sessions.open("a")

    def cpu_seconds() -> float:
        return sum(os.times()[:2])

    def process_binding() -> dict:
        return {
            "envelopeId": args.envelope_id,
            "serverInstanceId": args.server_instance_id,
            "sourceCommit": args.source_commit,
            "configSha256": args.config_sha256,
            "modelSha256": actual,
        }

    def write_session(event: str, row_id: str, **extra: object) -> None:
        record = {
            "kind": "perfectman-live-row-session-v2",
            "event": event,
            "rowId": row_id,
            "ts": time.time(),
            **process_binding(),
            **extra,
        }
        sessions.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")
        sessions.flush()

    def binding_error(measurement: object, row: dict) -> str | None:
        if not isinstance(measurement, dict):
            return "request.measurement is missing or not an object"
        if set(measurement) != MEASUREMENT_FIELDS:
            return "request.measurement must contain exactly the six binding fields"
        expected = {"rowId": row["rowId"], **process_binding()}
        for key, value in expected.items():
            if measurement.get(key) != value:
                return f"request.measurement.{key} does not match the active row/process binding"
        return None

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_: object) -> None:
            pass

        def _send(self, status: int, payload: dict) -> None:
            out = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def _json_body(self) -> dict:
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            except Exception as err:
                raise ValueError(f"request body is not parseable JSON: {err}") from err
            if not isinstance(body, dict):
                raise ValueError("request body is not a JSON object")
            return body

        def do_GET(self) -> None:  # noqa: N802 (http.server API)
            if urlsplit(self.path).path != "/v1/models":
                self._send(404, {"error": {"message": "unknown endpoint"}})
                return
            self._send(200, {"object": "list", "data": [{"id": args.model_id, "object": "model"}]})

        def do_POST(self) -> None:  # noqa: N802
            nonlocal active_row
            path = urlsplit(self.path).path
            if path == "/measurement/rows/open":
                self.open_row()
                return
            if path == "/measurement/rows/close":
                self.close_row()
                return
            if path != "/v1/chat/completions":
                self._send(404, {"error": {"message": "unknown endpoint"}})
                return
            self.complete()

        def open_row(self) -> None:
            nonlocal active_row
            try:
                body = self._json_body()
            except ValueError as err:
                self._send(400, {"error": {"message": str(err)}})
                return
            if set(body) != MEASUREMENT_FIELDS:
                self._send(400, {"error": {"message": "open body must contain exactly the row/process binding fields"}})
                return
            if not ROW_ID.fullmatch(str(body["rowId"])):
                self._send(400, {"error": {"message": "rowId is malformed"}})
                return
            for key, value in process_binding().items():
                if body.get(key) != value:
                    self._send(409, {"error": {"message": f"open {key} does not match this server process"}})
                    return
            if active_row is not None:
                self._send(409, {"error": {"message": f"row {active_row['rowId']} is already open"}})
                return
            if body["rowId"] in completed_rows:
                self._send(409, {"error": {"message": "rowId has already been closed and cannot be reused"}})
                return
            active_row = {"rowId": body["rowId"]}
            row_call_counts[body["rowId"]] = 0
            write_session("open", body["rowId"])
            self._send(200, {"ok": True, "rowId": body["rowId"]})

        def close_row(self) -> None:
            nonlocal active_row
            try:
                body = self._json_body()
            except ValueError as err:
                self._send(400, {"error": {"message": str(err)}})
                return
            if set(body) != {"rowId", "expectedCallCount"}:
                self._send(400, {"error": {"message": "close body must contain exactly rowId and expectedCallCount"}})
                return
            if active_row is None or active_row["rowId"] != body.get("rowId"):
                self._send(409, {"error": {"message": "the named row is not open"}})
                return
            if not isinstance(body["expectedCallCount"], int) or body["expectedCallCount"] < 0:
                self._send(400, {"error": {"message": "expectedCallCount must be a non-negative integer"}})
                return
            row_id = active_row["rowId"]
            actual_count = row_call_counts.get(row_id, 0)
            expected_count = body["expectedCallCount"]
            write_session("close", row_id, expectedCallCount=expected_count, actualCallCount=actual_count)
            completed_rows.add(row_id)
            active_row = None
            if actual_count != expected_count:
                self._send(409, {"error": {"message": f"exact call count mismatch: harness expected {expected_count}, server accepted {actual_count}"}})
                return
            self._send(200, {"ok": True, "rowId": row_id, "callCount": actual_count})

        def complete(self) -> None:
            try:
                body = self._json_body()
            except ValueError as err:
                self._send(400, {"error": {"message": str(err)}})
                return
            if active_row is None:
                self._send(409, {"error": {"message": "no measurement row is open"}})
                return
            problem = binding_error(body.get("measurement"), active_row)
            if problem is not None:
                self._send(409, {"error": {"message": problem}})
                return
            if body.get("model") != args.model_id:
                self._send(404, {"error": {"message": f"unknown model {body.get('model')!r}"}})
                return
            if not isinstance(body.get("messages"), list):
                self._send(400, {"error": {"message": "messages must be a list"}})
                return

            row_id = active_row["rowId"]
            ordinal = row_call_counts[row_id] + 1
            row_call_counts[row_id] = ordinal
            call_id = f"{row_id}/call/{ordinal}"
            kwargs: dict = {"messages": flatten(body["messages"])}
            for key in ("max_tokens", "temperature", "top_p", "seed"):
                if key in body:
                    kwargs[key] = body[key]
            fmt = response_format(body)
            if fmt is not None:
                kwargs["response_format"] = fmt
            wall, cpu = time.perf_counter(), cpu_seconds()
            base_record = {
                "kind": "perfectman-live-call-v2",
                "schemaVersion": 2,
                "ts": time.time(),
                "timestampAuthority": "self_asserted_not_external",
                "rowId": row_id,
                "callOrdinal": ordinal,
                "callId": call_id,
                **process_binding(),
                "model": args.model_id,
                "gguf_sha256": actual,
                "llama_cpp_python": llama_cpp.__version__,
                "threads": args.threads,
                "request": body,
                "requestCanonicalSha256": canonical_sha256(body),
            }
            try:
                response = context_for(kwargs["messages"]).create_chat_completion(**kwargs)
            except Exception as err:  # report; do not repair or hide a model-call failure
                log.write(json.dumps({**base_record, "error": repr(err)}, ensure_ascii=False, sort_keys=True) + "\n")
                log.flush()
                self._send(500, {"error": {"message": repr(err)}, "measurement": {"rowId": row_id, "callId": call_id}})
                return
            response["model"] = args.model_id
            completion = response["choices"][0]["message"]["content"]
            log.write(
                json.dumps(
                    {
                        **base_record,
                        "wall_s": round(time.perf_counter() - wall, 4),
                        "cpu_s": round(cpu_seconds() - cpu, 4),
                        "usage": response["usage"],
                        "finish_reason": response["choices"][0].get("finish_reason"),
                        "loadavg_1m": os.getloadavg()[0],
                        "completion": completion,
                        "completionSha256": hashlib.sha256(str(completion).encode("utf-8")).hexdigest(),
                    },
                    ensure_ascii=False,
                    sort_keys=True,
                )
                + "\n"
            )
            log.flush()
            response["measurement"] = {"rowId": row_id, "callId": call_id, "callOrdinal": ordinal}
            self._send(200, response)

    print("ready", args.model_id, flush=True)
    HTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
