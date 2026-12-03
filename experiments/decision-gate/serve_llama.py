"""OpenAI-compatible /chat/completions endpoint over llama.cpp, for the live arm.

Serves one GGUF file on 127.0.0.1 so the engine's own `OpenAiCompatibleProvider`
can call an open-weight model on a CPU with no key and no spend. Deliberately small:

- the weights' sha256 is checked against the value on the command line before the
  port opens, so a run cannot be served by a different file;
- one request at a time; the request's messages, temperature, top_p, seed,
  max_tokens and response_format (json_object or json_schema) pass through, and
  nothing is added, removed or repaired on either side;
- one llama.cpp context is kept per character (keyed by the first 1,024 characters
  of the system message, which hold the persona's identity; at most `--contexts`,
  least recently used dropped), so the part of a character's prompt that did not
  change since its last turn is not evaluated again. This changes cost only: each
  completion is still sampled from the full prompt with the request's seed;
- every call appends one JSON line to `--log`: the full request body, the full
  raw completion, token usage, wall and CPU seconds, and the 1-minute load.
  That file is the raw-output record and the effort record of the run.

Needs `llama-cpp-python` (0.3.38 was used) in the interpreter that runs this
file. It is not a dependency of any package in this repository.

    python experiments/decision-gate/serve_llama.py --port 18777 --threads 4 \
        --log out/calls.jsonl --model-id qwen2.5-1.5b-instruct-q4_k_m \
        --gguf /models/q15.gguf --sha256 <64 hex>
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def flatten(messages: list[dict]) -> list[dict]:
    """Text parts of multi-part content joined; the engine sends no images here."""
    out = []
    for m in messages:
        content = m.get("content")
        if isinstance(content, list):
            content = "".join(p.get("text", "") for p in content if p.get("type") == "text")
        out.append({"role": m["role"], "content": content})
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
    parser.add_argument("--model-id", required=True)
    parser.add_argument("--gguf", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    args = parser.parse_args()

    actual = sha256_of(args.gguf)
    if actual != args.sha256.lower():
        raise SystemExit(f"sha256 {actual} is not the declared {args.sha256}")

    import llama_cpp  # imported late: optional dependency

    contexts: dict[str, object] = {}  # sha256 of the system message's head -> Llama, least recently used first

    def context_for(messages: list[dict]):
        system = next((m["content"] for m in messages if m["role"] == "system"), "")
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
    log = args.log.open("a")

    def cpu_seconds() -> float:
        return sum(os.times()[:2])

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
            self._send(200, {"object": "list", "data": [{"id": args.model_id, "object": "model"}]})

        def do_POST(self) -> None:  # noqa: N802
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            if body.get("model") != args.model_id:
                self._send(404, {"error": {"message": f"unknown model {body.get('model')!r}"}})
                return
            kwargs: dict = {"messages": flatten(body["messages"])}
            for key in ("max_tokens", "temperature", "top_p", "seed"):
                if key in body:
                    kwargs[key] = body[key]
            fmt = response_format(body)
            if fmt is not None:
                kwargs["response_format"] = fmt
            wall, cpu = time.perf_counter(), cpu_seconds()
            try:
                response = context_for(kwargs["messages"]).create_chat_completion(**kwargs)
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
                        "model": args.model_id,
                        "gguf_sha256": actual,
                        "llama_cpp_python": llama_cpp.__version__,
                        "threads": args.threads,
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

    print("ready", args.model_id, flush=True)
    HTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
