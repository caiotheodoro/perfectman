#!/usr/bin/env bash
# Live run of experiment 3 (PRE-REGISTRATION.md in this folder). Resumable: rerun the same command.
#
#   PYTHON=/path/to/venv/bin/python GGUF=/path/to/qwen2.5-1.5b-instruct-q4_k_m.gguf \
#   OUT=/tmp/hold-live NOT_AFTER="2026-12-03T21:00:00Z" experiments/decision-gate/hold/run-live.sh
#
# Two llama.cpp servers, 4 threads each; server a takes the scenes at even positions of
# DECISION_HOLD_SCENARIOS and server b the odd ones. Replicates 0, 1, 2 run in that order, both
# servers at once. A replicate is not started once the clock is past NOT_AFTER; a started replicate
# is finished. Needs `pnpm -r build` and llama-cpp-python==0.3.38 in $PYTHON.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
: "${PYTHON:?}" "${GGUF:?}" "${OUT:?}" "${NOT_AFTER:?}"
SHA="${SHA256:-6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e}"
MODEL="${MODEL_ID:-qwen2.5-1.5b-instruct-q4_k_m}"
ARMS="engine,always-act,always-act-blind,coin-act"
SCENES_A="hold_anxiety_dario_tomas,hold_anxiety_lara_dario,hold_exclusion_dario_tomas,hold_anxiety_shame_tomas_dario"
SCENES_B="hold_anxiety_dario_lara,hold_anxiety_lara_tomas,hold_exclusion_dario_lara,hold_anxiety_shame_tomas_lara"
PORT_A="${PORT_A:-18793}"
PORT_B="${PORT_B:-18794}"
mkdir -p "$OUT"
pids=()
for s in a b; do
  port=$([ "$s" = a ] && echo "$PORT_A" || echo "$PORT_B")
  "$PYTHON" "$HERE/../serve_llama.py" --port "$port" --threads 4 --log "$OUT/live-calls-$s.jsonl" \
    --model-id "$MODEL" --gguf "$GGUF" --sha256 "$SHA" >>"$OUT/live-server-$s.log" 2>&1 &
  pids+=($!)
done
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT
for port in "$PORT_A" "$PORT_B"; do
  until curl -s -o /dev/null "http://127.0.0.1:$port/v1/models"; do sleep 2; done
done
limit=$(date -u -d "$NOT_AFTER" +%s)
for rep in 0 1 2; do
  if [ "$(date -u +%s)" -gt "$limit" ] && ! grep -qs "\"rep\":$rep," "$OUT/live-rows-a.jsonl" "$OUT/live-rows-b.jsonl"; then
    echo "$(date -u +%FT%TZ) replicate $rep not started: past $NOT_AFTER" | tee -a "$OUT/live-run.log"
    break
  fi
  echo "$(date -u +%FT%TZ) replicate $rep start" | tee -a "$OUT/live-run.log"
  node "$HERE/run-hold.mjs" --mode live --base-url "http://127.0.0.1:$PORT_A/v1" --model "$MODEL" --arms "$ARMS" --scenes "$SCENES_A" --reps "$rep" --out "$OUT/live-rows-a.jsonl" 2>>"$OUT/live-run-a.log" &
  ra=$!
  node "$HERE/run-hold.mjs" --mode live --base-url "http://127.0.0.1:$PORT_B/v1" --model "$MODEL" --arms "$ARMS" --scenes "$SCENES_B" --reps "$rep" --out "$OUT/live-rows-b.jsonl" 2>>"$OUT/live-run-b.log" &
  rb=$!
  wait "$ra" "$rb"
  echo "$(date -u +%FT%TZ) replicate $rep end" | tee -a "$OUT/live-run.log"
done
