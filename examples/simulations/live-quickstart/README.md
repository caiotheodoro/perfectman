# Registered local-research live quickstart (non-measurement)

This directory is a small registered smoke path for the real local-model configuration route. It contains two clean-room synthetic personas (`mara` and `pio`), one two-agent hallway scene, a loopback OpenAI-compatible endpoint configuration, and a manifest pinning the input file bytes and exact model artifact identity.

It is **not** a behavioral measurement, benchmark cell, deployment approval, publication clearance, or safety claim. No live model was run to create this registration.

## What is registered

- `personas/mara.persona.json` and `personas/pio.persona.json` — original fictional personas with active v1 provenance ledgers. Their only declared sources are non-human-derived authoring records marked `consentScope: none` and `consentStatus: not_applicable`; they do not reuse the canonical pre-round-17 personas or prompt bodies.
- `qwen25-local.example.json` — a two-agent in-memory configuration using only `http://127.0.0.1:18881/v1`.
- `manifest.json` — exact sha256 pins for these files, the serving script, and the orchestration script, plus the exact GGUF repository, revision, file name, size, and sha256.

The loopback endpoint satisfies only the repository's boundary heuristic. It is not custody proof: operators remain responsible for verifying that the local service does not proxy prompts elsewhere.

## Exact model identity

The registered model is not an Ollama tag. It is this exact GGUF artifact:

- repository: `Qwen/Qwen2.5-1.5B-Instruct-GGUF`
- revision: `91cad51170dc346986eccefdc2dd33a9da36ead9`
- file: `qwen2.5-1.5b-instruct-q4_k_m.gguf`
- bytes: `1117320736`
- sha256: `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`
- runtime: `llama-cpp-python` 0.3.38 on CPU
- sampling in the config: temperature `0.7`, top_p `0.95`, seed `76`, max output tokens `400`

`experiments/decision-gate/serve_llama.py` refuses to open its port if the file hash differs.

## Static validation only

This command reads files and git metadata. It does not start a model or send a provider request:

```bash
node scripts/ci/check-live-quickstart.mjs
```

The focused semantic test parses the config through the production loader, applies the production preflight without network access, and checks the provenance boundary. The plumbing test uses injected/fake processes and an empty cache; neither test starts a model or sends a provider request:

```bash
pnpm --filter @perfectman/server exec vitest run src/config/__tests__/live-quickstart.test.ts
node --test examples/simulations/live-quickstart/test/plumbing.test.mjs
```

## Optional live plumbing and smoke run

Do this only if you intentionally want local setup plumbing or a local smoke run. These instructions are retained for replication infrastructure; they are not an instruction to treat the output as evidence about behavior.

1. Build the repository:

   ```bash
   pnpm install
   pnpm build
   ```

2. Run the offline setup check. This validates the registration, compares the quickstart model identity with `scripts/repro/models.json`, probes only whether the Python interpreter can import `llama_cpp`, checks whether the exact GGUF artifact already exists in the local cache, captures the checkout commit and worktree state, and writes `setup-report.json`. It does not download weights, start a server, or send a generation request:

   ```bash
   node examples/simulations/live-quickstart/run-live.mjs --out out/live-quickstart
   ```

   A missing runtime or weight is a setup blocker, so the command exits 2 and the report names the missing piece. A report is `setup_plumbing_only_non_measurement_non_evidence`, never behavior evidence. The committed manifest cannot contain the hash of the future commit that adds it; the runner's commit capture, worktree capture, registration envelope, and report are the run-time binding to repository identity. The capture is equivalent to recording `git rev-parse HEAD` and `git status --porcelain` beside the output.

3. If setup is blocked, prepare the exact model server environment and artifact. The artifact may either be fetched manually or verified/downloaded by passing `--fetch` to the runner (the fetch is public Hugging Face artifact retrieval, not a model API call):

   ```bash
   python3.11 -m venv /tmp/pm-liveq-venv
   /tmp/pm-liveq-venv/bin/pip install --require-hashes -r experiments/measurement-runtime/requirements-build.lock
   /tmp/pm-liveq-venv/bin/pip install --require-hashes --no-build-isolation -r experiments/measurement-runtime/requirements-live.lock
   node examples/simulations/live-quickstart/run-live.mjs \
     --out out/live-quickstart \
     --python /tmp/pm-liveq-venv/bin/python \
     --fetch
   ```

   The hash-locked measurement-runtime lock files are the forward runtime construction. The historical `experiments/decision-gate/requirements-live.txt` is not adequate for new confirmatory or replication runtime evidence because it is not hash-locked. The runner checks byte count and sha256 before any server can start. If a Hugging Face repository becomes gated, the fetch error must remain a credential/setup blocker; never commit or print a token.

4. To prove server wiring without inference, start only the hash-checked loopback server and wait for `GET /v1/models`. This still sends no chat completion:

   ```bash
   node examples/simulations/live-quickstart/run-live.mjs \
     --out out/live-quickstart \
     --python /tmp/pm-liveq-venv/bin/python \
     --start-server
   ```

   A successful outcome is exactly `server_ready_no_inference`. The orchestrator uses the non-measurement v1 serving script. It does not use the v2 measurement server, because that server correctly refuses ordinary quickstart requests that have no measurement row binding. `quickstart-setup-envelope.json` is a setup envelope, not a measurement envelope.

5. Only when a bounded local smoke run is intentionally wanted, add `--run-simulation`:

   ```bash
   node examples/simulations/live-quickstart/run-live.mjs \
     --out out/live-quickstart \
     --python /tmp/pm-liveq-venv/bin/python \
     --run-simulation --run-ms 30000
   ```

   This mode starts the simulation long enough to exercise the real configuration path and then sends SIGTERM. The simulation's own endpoint preflight sends a tiny generation, so this mode is local model inference even though no measurement is performed. The stdout transcript, `calls-qwen15.jsonl`, the setup and registration envelopes, the repository commit record, the worktree record, and `setup-report.json` belong together if the smoke output is inspected later. The output remains non-measurement plumbing evidence and must not be reported as actor behavior, benchmark evidence, deployment clearance, or a safety result.

## Measurement-shaped use is excluded

A no-op whose motive begins `Persona provenance blocked` is an engine/policy fallback, never actor-chosen silence and never a provider answer. Rows containing one are setup failures and are ineligible for measurement-shaped aggregation. They may be retained only as invalid-setup evidence explaining why a run did not measure the model.

This quickstart's personas are not cleared for publication, human deployment, or non-local provider egress. Passing `research_local` here means only that the self-declared synthetic ledger satisfies the repository's structural local-research gate.
