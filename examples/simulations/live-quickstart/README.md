# Registered local-research live quickstart (non-measurement)

This directory is a small registered smoke path for the real local-model configuration route. It contains two clean-room synthetic personas (`mara` and `pio`), one two-agent hallway scene, a loopback OpenAI-compatible endpoint configuration, and a manifest pinning the input file bytes and exact model artifact identity.

It is **not** a behavioral measurement, benchmark cell, deployment approval, publication clearance, or safety claim. No live model was run to create this registration.

## What is registered

- `personas/mara.persona.json` and `personas/pio.persona.json` — original fictional personas with active v1 provenance ledgers. Their only declared sources are non-human-derived authoring records marked `consentScope: none` and `consentStatus: not_applicable`; they do not reuse the canonical pre-round-17 personas or prompt bodies.
- `qwen25-local.example.json` — a two-agent in-memory configuration using only `http://127.0.0.1:18881/v1`.
- `manifest.json` — exact sha256 pins for these files and for the serving script, plus the exact GGUF repository, revision, file name, size, and sha256.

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

The focused semantic test parses the config through the production loader, applies the production preflight without network access, and checks the provenance boundary:

```bash
pnpm --filter @perfectman/server exec vitest run src/config/__tests__/live-quickstart.test.ts
```

## Optional live smoke run

Do this only if you intentionally want a local smoke run. These instructions are retained for replication infrastructure; they are not an instruction to treat the output as evidence about behavior.

1. Build the repository:

   ```bash
   pnpm install
   pnpm build
   ```

2. Capture the exact checkout before starting anything. Keep these records beside any output artifacts:

   ```bash
   mkdir -p out/live-quickstart
   git rev-parse HEAD | tee out/live-quickstart/repository-commit.txt
   git status --porcelain | tee out/live-quickstart/worktree-status.txt
   node scripts/ci/check-live-quickstart.mjs --emit out/live-quickstart/registration-envelope.json
   ```

   The committed manifest cannot contain the hash of the future commit that adds it. The commit capture and emitted envelope are the run-time binding to repository identity; the manifest's file hashes are the input-content binding.

3. Prepare the exact model server environment and artifact:

   ```bash
   python3.11 -m venv /tmp/pm-liveq-venv
   /tmp/pm-liveq-venv/bin/pip install -r experiments/decision-gate/requirements-live.txt
   curl -L -o /tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf \
     https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf
   ```

4. In one terminal, start the hash-checked loopback server:

   ```bash
   /tmp/pm-liveq-venv/bin/python experiments/decision-gate/serve_llama.py \
     --port 18881 --threads 1 \
     --log out/live-quickstart/calls.jsonl \
     --model-id qwen2.5-1.5b-instruct-q4_k_m \
     --gguf /tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf \
     --sha256 6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e
   ```

5. In another terminal, start the simulation:

   ```bash
   pnpm --filter @perfectman/server run simulation -- \
     --config examples/simulations/live-quickstart/qwen25-local.example.json
   ```

Stop it with Ctrl-C. The stdout transcript, `out/live-quickstart/calls.jsonl`, the emitted registration envelope, the repository commit record, and the worktree record belong together if the smoke output is inspected later.

## Measurement-shaped use is excluded

A no-op whose motive begins `Persona provenance blocked` is an engine/policy fallback, never actor-chosen silence and never a provider answer. Rows containing one are setup failures and are ineligible for measurement-shaped aggregation. They may be retained only as invalid-setup evidence explaining why a run did not measure the model.

This quickstart's personas are not cleared for publication, human deployment, or non-local provider egress. Passing `research_local` here means only that the self-declared synthetic ledger satisfies the repository's structural local-research gate.
