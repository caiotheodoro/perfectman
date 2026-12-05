#!/usr/bin/env bash
# Resumable live run of experiment 4 (PRE-REGISTRATION.md in this folder). Rerun the same command
# after an interruption; rows already in the output files are skipped.
#
#   PYTHON=/path/to/venv/bin/python NODE=/path/to/node OUT=/tmp/pm-r12-live \
#   QWEN_GGUF=/path/qwen.gguf LLAMA_GGUF=/path/llama.gguf \
#   experiments/decision-gate/sampled/run-live.sh
#
# Two small local servers run at once, one thread each (two model-worker threads in all). Each model
# runs the same 15 sampled scenes x 5 arms x replicate 0. Needs `pnpm -r build` and
# llama-cpp-python==0.3.38 in $PYTHON. The two GGUF hashes below are checked before either port opens.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
: "${PYTHON:?}" "${OUT:?}" "${QWEN_GGUF:?}" "${LLAMA_GGUF:?}"
NODE="${NODE:-node}"
ARMS="engine,always-act,always-act-blind,always-act-state-blind,coin-act"
SCENES="hold_anxiety_vasco_dario,hold_anxiety_dario_renan,hold_anxiety_tomas_renan,hold_anxiety_lara_vasco,hold_anxiety_renan_dario,hold_exclusion_vasco_dario,hold_exclusion_dario_tomas,hold_exclusion_tomas_lara,hold_exclusion_lara_renan,hold_exclusion_renan_dario,hold_anxiety_shame_vasco_dario,hold_anxiety_shame_dario_tomas,hold_anxiety_shame_tomas_renan,hold_anxiety_shame_lara_renan,hold_anxiety_shame_renan_tomas"
PORT_QWEN="${PORT_QWEN:-18821}"
PORT_LLAMA="${PORT_LLAMA:-18822}"
THREADS="${THREADS_PER_SERVER:-1}"
CUTOFF="${CUTOFF:-2026-12-07T00:00:00Z}"
NOT_AFTER=$(date -u -d "$CUTOFF" +%s)
mkdir -p "$OUT"
pids=()
nice -n 10 "$PYTHON" "$HERE/../serve_llama.py" --port "$PORT_QWEN" --threads "$THREADS" --n-ctx 4096 --contexts 2 \
  --log "$OUT/calls-qwen15.jsonl" --model-id qwen2.5-1.5b-instruct-q4_k_m \
  --gguf "$QWEN_GGUF" --sha256 6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e \
  >>"$OUT/server-qwen15.log" 2>&1 &
pids+=($!)
nice -n 10 "$PYTHON" "$HERE/../serve_llama.py" --port "$PORT_LLAMA" --threads "$THREADS" --n-ctx 4096 --contexts 2 \
  --log "$OUT/calls-llama1b.jsonl" --model-id llama-3.2-1b-instruct-q4_k_m \
  --gguf "$LLAMA_GGUF" --sha256 6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83 \
  >>"$OUT/server-llama1b.log" 2>&1 &
pids+=($!)
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT
for port in "$PORT_QWEN" "$PORT_LLAMA"; do
  until curl -s -o /dev/null "http://127.0.0.1:$port/v1/models"; do sleep 2; done
done
echo "$(date -u +%FT%TZ) experiment 4 replicate 0 start; cutoff $CUTOFF" | tee -a "$OUT/live-run.log"
nice -n 10 "$NODE" "$HERE/run-sampled.mjs" --mode live --base-url "http://127.0.0.1:$PORT_QWEN/v1" \
  --model qwen2.5-1.5b-instruct-q4_k_m --arms "$ARMS" --scenes "$SCENES" --reps 0 \
  --not-after "$NOT_AFTER" --out "$OUT/rows-qwen15.jsonl" 2>>"$OUT/run-qwen15.log" &
qa=$!
nice -n 10 "$NODE" "$HERE/run-sampled.mjs" --mode live --base-url "http://127.0.0.1:$PORT_LLAMA/v1" \
  --model llama-3.2-1b-instruct-q4_k_m --arms "$ARMS" --scenes "$SCENES" --reps 0 \
  --not-after "$NOT_AFTER" --out "$OUT/rows-llama1b.jsonl" 2>>"$OUT/run-llama1b.log" &
qb=$!
wait "$qa" "$qb"
echo "$(date -u +%FT%TZ) experiment 4 replicate 0 runner exited" | tee -a "$OUT/live-run.log"
