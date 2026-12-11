# Experiments

One folder, four experiments on the same question: is the engine's decision what holds a turn, or does whatever writes the turn hold it anyway.

| | Protocol | Results | Verdict |
|---|---|---|---|
| 1. Mock, 42 scenes | [`decision-gate/PRE-REGISTRATION.md`](decision-gate/PRE-REGISTRATION.md) | [`decision-gate/RESULTS.md`](decision-gate/RESULTS.md) | Descriptive. The mock repeats the engine's rule. |
| 2. Live, 8 scenes, knockout of the decision's view of inhibition | same file | same file | **Not established.** The registered separation depended on a harness fault and did not survive a rerun. |
| 3. Hold scenes: mock gate, and live `always-act` and `coin-act` floors | [`decision-gate/hold/PRE-REGISTRATION.md`](decision-gate/hold/PRE-REGISTRATION.md) | [`decision-gate/hold/RESULTS.md`](decision-gate/hold/RESULTS.md) | **Not established.** One replicate; P1 and P3 were not separated. It does not change the verdict of experiment 2. |
| 4. Sampled hold scenes, two local models, consult-equal controls | [`decision-gate/sampled/PRE-REGISTRATION.md`](decision-gate/sampled/PRE-REGISTRATION.md) | [`decision-gate/sampled/RESULTS.md`](decision-gate/sampled/RESULTS.md) | **Mixed bounded live evidence.** Qwen meets the registered rule on these sampled scenes; Llama does not. The primary contrasts have unequal holder-consult exposure and no consult-rate-matched random-decision arm, so opportunity to speak remains a confound. Neither consult-equal control separates, and the 6-of-15 scene-validity caveat remains. |

Changes after a freeze are dated entries in [`decision-gate/DECISIONS.md`](decision-gate/DECISIONS.md).

## The model

| | |
|---|---|
| Repository | <https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF> |
| Revision | `91cad51170dc346986eccefdc2dd33a9da36ead9` |
| File | `qwen2.5-1.5b-instruct-q4_k_m.gguf`, 1,117,320,736 bytes |
| sha256 | `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` |
| Licence | Apache-2.0, as declared on the model page |
| Runtime | `llama-cpp-python` 0.3.38, CPU, no GPU ([`decision-gate/requirements-live.txt`](decision-gate/requirements-live.txt)) |
| Decoding | temperature 0.7, top_p 0.95, at most 400 output tokens, JSON response format, seed = the run's seed |

The server refuses to open its port when the file's sha256 differs from the one on its command line. No key and no paid service is used. The revision and checksum above are those of the file experiment 3 ran on; experiment 2 recorded the same checksum in its call logs. Experiment 4 uses that Qwen file and a second public open-weight model, Llama-3.2-1B-Instruct Q4_K_M; its exact repository, revision, size, hash and licence are in `decision-gate/sampled/PRE-REGISTRATION.md`.

## Check what is committed (no model)

```bash
pnpm install --frozen-lockfile && pnpm -r build
node scripts/repro/checksums.mjs \
  experiments/decision-gate/results experiments/decision-gate/hold/results \
  experiments/decision-gate/sampled/results experiments/decision-gate/sampled/pilot \
  experiments/decision-gate/stakes/results
node experiments/decision-gate/report.mjs && git diff --exit-code experiments/decision-gate/RESULTS.md
node experiments/decision-gate/hold/report-hold.mjs --check
pnpm bench:decision                                   # the decision gate, about 4 CPU-seconds
node experiments/decision-gate/hold/select-holds.mjs  # the scene selection; exits 1 if it no longer gives the committed eight
node experiments/decision-gate/hold/kill-matrix.mjs   # which broken decision stages each gate rejects
pnpm check:sampled-decision                          # experiment 4 selection, power, mock rows and generated report
```

## Current live-rerun boundary

The live commands below are retained as the frozen protocols' reproduction instructions, not as a currently usable measurement path. At this revision the canonical experiment persona packs still carry an unresolved unknown-consent source, so the runtime's `research_local` gate blocks real model inference. A run in this state can produce provenance-blocked no-op rows rather than evidence about the model; do not treat such rows as a rerun or bypass the gate to make them look cleaner. Those blocked rows are engine-authored setup failures and are excluded from provider-answer/provider-silence accounting and measurement-shaped aggregation.

The separate `examples/simulations/live-quickstart/` subset is not a repair of these experiments: it uses different clean-room synthetic personas and a different non-measurement scene, so passing its replication smoke path would not make the frozen experiment personas, scenes, rows, or causal claims usable.

## Run experiment 3's live part again

```bash
python3.11 -m venv /tmp/venv && /tmp/venv/bin/pip install -r experiments/decision-gate/requirements-live.txt
curl -L -o /tmp/q15.gguf \
  https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf
PYTHON=/tmp/venv/bin/python GGUF=/tmp/q15.gguf OUT=/tmp/hold-live NOT_AFTER=2099-01-01T00:00:00Z \
  experiments/decision-gate/hold/run-live.sh
```

The run is resumable: start the same command again and finished runs are skipped. It writes rows, the servers' call logs (every request and raw completion) and their stderr under `OUT`. A rerun will not match the committed rows line for line: the server does not always return the same completion for the same request and seed (`decision-gate/RESULTS.md`, "Limits").

## Run experiment 4's registered live part

Experiment 4 uses two local models. Download the exact GGUF files named in
[`decision-gate/sampled/PRE-REGISTRATION.md`](decision-gate/sampled/PRE-REGISTRATION.md), then:

```bash
PYTHON=/tmp/venv/bin/python NODE=$(which node) OUT=/tmp/sampled-live \
QWEN_GGUF=/tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf \
LLAMA_GGUF=/tmp/Llama-3.2-1B-Instruct-Q4_K_M.gguf \
experiments/decision-gate/sampled/run-live.sh
```

The script starts one server per model at one worker thread each, appends rows one at a time, and is safe to resume with the same command. Its fixed cutoff is in the pre-registration; partial rows are checkpoint evidence only.

## What none of this is

No human rated any output. The active persona packs were rewritten as synthetic composites, but their ledgers still carry an unresolved pre-round-17 source whose consent status is unknown, and the repository documents historical real-person-derived lineage; the stronger claim that no person's data was ever used in that lineage is not supported. The test scenes themselves are synthetic, and the experiments count messages; they do not show that the simulated behavior resembles people.
