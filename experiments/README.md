# Experiments

One folder, three experiments on the same question: is the engine's decision what holds a turn, or does whatever writes the turn hold it anyway.

| | Protocol | Results | Verdict |
|---|---|---|---|
| 1. Mock, 42 scenes | [`decision-gate/PRE-REGISTRATION.md`](decision-gate/PRE-REGISTRATION.md) | [`decision-gate/RESULTS.md`](decision-gate/RESULTS.md) | Descriptive. The mock repeats the engine's rule. |
| 2. Live, 8 scenes, knockout of the decision's view of inhibition | same file | same file | **Not established.** The registered separation depended on a harness fault and did not survive a rerun. |
| 3. Hold scenes: mock gate, and live `always-act` and `coin-act` floors | [`decision-gate/hold/PRE-REGISTRATION.md`](decision-gate/hold/PRE-REGISTRATION.md) | [`decision-gate/hold/RESULTS.md`](decision-gate/hold/RESULTS.md) | See the results file. It does not change the verdict of experiment 2. |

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

The server refuses to open its port when the file's sha256 differs from the one on its command line. No key and no paid service is used. The revision and checksum are those of the file experiment 3 ran on; experiment 2 recorded the same checksum in its call logs.

## Check what is committed (no model)

```bash
pnpm install --frozen-lockfile && pnpm -r build
(cd experiments/decision-gate/results && sha256sum -c --quiet SHA256SUMS)
(cd experiments/decision-gate/hold/results && sha256sum -c --quiet SHA256SUMS)
node experiments/decision-gate/report.mjs && git diff --exit-code experiments/decision-gate/RESULTS.md
node experiments/decision-gate/hold/report-hold.mjs --check
pnpm bench:decision                                   # the decision gate, about 4 CPU-seconds
node experiments/decision-gate/hold/select-holds.mjs  # the scene selection; exits 1 if it no longer gives the committed eight
node experiments/decision-gate/hold/kill-matrix.mjs   # which broken decision stages each gate rejects
```

## Run experiment 3's live part again

```bash
python3.11 -m venv /tmp/venv && /tmp/venv/bin/pip install -r experiments/decision-gate/requirements-live.txt
curl -L -o /tmp/q15.gguf \
  https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf
PYTHON=/tmp/venv/bin/python GGUF=/tmp/q15.gguf OUT=/tmp/hold-live NOT_AFTER=2099-01-01T00:00:00Z \
  experiments/decision-gate/hold/run-live.sh
```

The run is resumable: start the same command again and finished runs are skipped. It writes rows, the servers' call logs (every request and raw completion) and their stderr under `OUT`. A rerun will not match the committed rows line for line: the server does not always return the same completion for the same request and seed (`decision-gate/RESULTS.md`, "Limits").

## What none of this is

No human rated any output, and no person's data is used. The characters are fictional and the scenes are written for the tests. The experiments count messages; they do not show that the simulated behavior resembles people.
