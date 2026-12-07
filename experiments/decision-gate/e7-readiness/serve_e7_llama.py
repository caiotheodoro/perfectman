"""Experiment-7 readiness OpenAI-compatible local llama.cpp server.

This file is server implementation machinery only. It is not evidence and was
written for the measurement-readiness lane. It differs from the historical
experiment server in the ways the round-23 critique made mandatory:

- no per-persona or per-prefix llama context map exists;
- the single Llama object is reset before every inference request, so the
  registered reset granularity is REQUEST and no cross-row KV/persona reuse is
  intentional;
- GET /props is a real control-plane endpoint with model, hash, flag,
  chat-template, response-format, and cache-policy semantics;
- every other GET except /v1/models is 404 rather than a model-list-shaped
  false positive;
- the wire-level json_schema translation is stated plainly instead of being
  called strict-schema decoding.

Requires llama-cpp-python==0.3.38 in the interpreter that runs this file. The
repository does not install or vendor the model. A future experiment freeze
must supply --gguf and --sha256 for a locally pinned GGUF artifact; this script
refuses to open the port when the bytes do not match.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

IMPLEMENTATION_VERSION = "e7-llama-server-v2"
RESET_GRANULARITY = "every_inference_request"
CACHE_POLICY = "single_llama_object_reset_before_each_request_no_persona_keying_no_kv_reuse"
CHAT_TEMPLATE_POLICY = "gguf_embedded_chat_template_required_forced_chat_template.default_sha256_reported_no_override"
RESPONSE_FORMAT_SEMANTICS = (
    "wire json_schema is translated to llama-cpp-python response_format "
    "{type: json_object, schema: <schema>}; this is local llama-cpp guided-json "
    "behavior under the pinned implementation, not proof of OpenAI strict-schema decoding"
)
# The server implements these fields when present. Everything else fails
# closed with HTTP 400; silently dropping a sampling parameter would make the
# client-side configuration false.
IMPLEMENTED_REQUEST_FIELDS = {
    "max_tokens",
    "temperature",
    "top_p",
    "top_k",
    "min_p",
    "typical_p",
    "seed",
    "stop",
    "presence_penalty",
    "frequency_penalty",
    "repeat_penalty",
    "tfs_z",
    "mirostat_mode",
    "mirostat_tau",
    "mirostat_eta",
}
TRANSLATED_REQUEST_FIELDS = {"repetition_penalty": "repeat_penalty"}
PASS_THROUGH_REQUEST_FIELDS = {"model", "messages", "stream", "response_format"}
ALLOWED_REQUEST_FIELDS = IMPLEMENTED_REQUEST_FIELDS | TRANSLATED_REQUEST_FIELDS | PASS_THROUGH_REQUEST_FIELDS


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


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
        schema = fmt.get("json_schema", {}).get("schema") if isinstance(fmt.get("json_schema"), dict) else None
        if not isinstance(schema, dict):
            return None
        return {"type": "json_object", "schema": schema}
    if fmt.get("type") == "json_object":
        return {"type": "json_object"}
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--n-ctx", type=int, default=8192)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--model-id", required=True)
    parser.add_argument("--gguf", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    args = parser.parse_args()

    actual = sha256_of(args.gguf)
    if actual != args.sha256.lower():
        raise SystemExit(f"sha256 {actual} is not the declared {args.sha256}")

    import llama_cpp  # imported late: optional dependency

    if llama_cpp.__version__ != "0.3.38":
        raise SystemExit(f"llama-cpp-python must be exactly 0.3.38, got {llama_cpp.__version__}")

    script_path = Path(__file__).resolve()
    script_sha256 = sha256_of(script_path)
    llm = llama_cpp.Llama(
        model_path=str(args.gguf),
        n_ctx=args.n_ctx,
        n_threads=args.threads,
        n_threads_batch=args.threads,
        verbose=False,
        seed=0,
        # Do not let llama-cpp guess a named built-in format from similar
        # metadata. `chat_template.default` is the Jinja handler constructed
        # from the GGUF's own tokenizer.chat_template bytes in the pinned
        # implementation.
        chat_format="chat_template.default",
    )
    if getattr(llm, "chat_format", None) != "chat_template.default":
        raise SystemExit(f"embedded GGUF chat template handler was not selected: {getattr(llm, 'chat_format', None)!r}")
    if not hasattr(llm, "reset"):
        raise SystemExit("pinned llama-cpp object has no reset(); refusing because request cache reset cannot be enforced")
    metadata = getattr(llm, "metadata", {})
    if callable(metadata):
        metadata = metadata()
    chat_template = metadata.get("tokenizer.chat_template") if isinstance(metadata, dict) else None
    if not isinstance(chat_template, str) or not chat_template.strip():
        raise SystemExit("GGUF metadata has no non-empty tokenizer.chat_template; refusing because the chat template is not pinned")
    chat_template_bytes = chat_template.encode("utf-8")
    chat_template_sha256 = hashlib.sha256(chat_template_bytes).hexdigest()

    args.log.parent.mkdir(parents=True, exist_ok=True)
    log = args.log.open("a")

    def cpu_seconds() -> float:
        return sum(os.times()[:2])

    def props() -> dict:
        return {
            "implementation": IMPLEMENTATION_VERSION,
            "script_path": str(script_path),
            "script_sha256": script_sha256,
            "python": sys.version.split()[0],
            "llama_cpp_python": llama_cpp.__version__,
            "model_id": args.model_id,
            "model_path": str(args.gguf),
            "model_sha256": actual,
            "model_bytes": args.gguf.stat().st_size,
            "flags": {
                "port": args.port,
                "threads": args.threads,
                "n_ctx": args.n_ctx,
                "seed": 0,
                "verbose": False,
            },
            "chat_template_policy": CHAT_TEMPLATE_POLICY,
            "chat_format": llm.chat_format,
            "chat_template_sha256": chat_template_sha256,
            "chat_template_bytes": len(chat_template_bytes),
            "request_field_policy": {
                "implemented": sorted(IMPLEMENTED_REQUEST_FIELDS),
                "translated": TRANSLATED_REQUEST_FIELDS,
                "pass_through": sorted(PASS_THROUGH_REQUEST_FIELDS),
                "unknown_fields": "reject_http_400",
                "stream_true": "reject_http_400",
                "conflicting_repeat_penalty_fields": "reject_http_400",
            },
            "response_format_semantics": RESPONSE_FORMAT_SEMANTICS,
            "cache_policy": CACHE_POLICY,
            "reset_granularity": RESET_GRANULARITY,
        }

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

        def do_GET(self) -> None:  # noqa: N802 (http.server API)
            if self.path == "/props" or self.path == "/v1/props":
                self._send(200, props())
            elif self.path == "/v1/models" or self.path == "/models":
                self._send(200, {"object": "list", "data": [{"id": args.model_id, "object": "model"}]})
            else:
                self._send(404, {"error": {"message": f"unknown control-plane path {self.path}"}})

        def do_POST(self) -> None:  # noqa: N802
            if self.path not in ("/v1/chat/completions", "/chat/completions"):
                self._send(404, {"error": {"message": f"unknown inference path {self.path}"}})
                return
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            if body.get("model") != args.model_id:
                self._send(404, {"error": {"message": f"unknown model {body.get('model')!r}"}})
                return
            unsupported = sorted(set(body) - ALLOWED_REQUEST_FIELDS)
            if unsupported:
                self._send(400, {"error": {"message": f"unsupported request field(s) fail closed: {unsupported}", "unsupported_fields": unsupported}})
                return
            if body.get("stream") not in (False, None):
                self._send(400, {"error": {"message": "stream=true is unsupported in the pinned e7 server"}})
                return
            if "repetition_penalty" in body and "repeat_penalty" in body:
                self._send(400, {"error": {"message": "repetition_penalty and repeat_penalty are conflicting aliases"}})
                return
            kwargs: dict = {"messages": flatten(body["messages"])}
            for key in sorted(IMPLEMENTED_REQUEST_FIELDS):
                if key in body:
                    kwargs[key] = body[key]
            if "repetition_penalty" in body:
                kwargs["repeat_penalty"] = body["repetition_penalty"]
            fmt = response_format(body)
            if body.get("response_format") is not None and fmt is None:
                self._send(400, {"error": {"message": "unsupported or malformed response_format fails closed"}})
                return
            if fmt is not None:
                kwargs["response_format"] = fmt
            wall, cpu = time.perf_counter(), cpu_seconds()
            try:
                # Request-granularity reset is mandatory. There is deliberately
                # no key derivation from persona/system prompt and therefore no
                # way for one row's prefix state to be selected for a later row.
                llm.reset()
                response = llm.create_chat_completion(**kwargs)
            except Exception as err:  # context overflow and the like: report, do not repair
                log.write(json.dumps({"ts": time.time(), "error": repr(err), "request": body}) + "\n")
                log.flush()
                self._send(500, {"error": {"message": repr(err)}})
                return
            response["model"] = args.model_id
            log.write(
                json.dumps(
                    {
                        "ts": time.time(),
                        "implementation": IMPLEMENTATION_VERSION,
                        "model": args.model_id,
                        "gguf_sha256": actual,
                        "llama_cpp_python": llama_cpp.__version__,
                        "threads": args.threads,
                        "n_ctx": args.n_ctx,
                        "cache_policy": CACHE_POLICY,
                        "reset_granularity": RESET_GRANULARITY,
                        "wall_s": round(time.perf_counter() - wall, 4),
                        "cpu_s": round(cpu_seconds() - cpu, 4),
                        "usage": response["usage"],
                        "finish_reason": response["choices"][0].get("finish_reason"),
                        "loadavg_1m": os.getloadavg()[0],
                        "request": body,
                        "completion": response["choices"][0]["message"]["content"],
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )
            log.flush()
            self._send(200, response)

    print("ready", args.model_id, IMPLEMENTATION_VERSION, flush=True)
    HTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
