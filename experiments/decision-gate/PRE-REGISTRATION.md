# Decision gate: pre-registration

Frozen 2026-12-02, in the commit that adds this file, before any outcome run of either experiment. After that commit this file is not edited. A change is a dated entry in `DECISIONS.md` in this folder, and every table it touches is labelled post hoc.

## The claim under test

`README.md` says: "An agent sends a message only when its pressure is sufficient to overcome its inhibition." The engine computes inhibitions and passes them to `resolveDecision`, which may hold the agent's turn. The same inhibitions also reach whatever writes the turn: the bench mock reads them and returns silence by a rule that copies the engine's (`packages/eval/src/bench/persona-aware-mock.ts`, "Mirrors resolveDecision's noopFavoring list"), and a language model reads them in the prompt under "What is holding you back". The existing `inhibitions-off` arm removes both at once, so it cannot say which of the two holds a message back, and it changes no failed signal.

The claim, made testable: **the engine's decision, reading inhibitions, lowers how often an agent speaks.** If it does, hiding inhibitions from the decision alone must raise speech.

## Arms

`arms.mjs` defines them. Two switches make a 2 x 2:

| | provider sees inhibitions | provider does not |
|---|---|---|
| decision sees inhibitions | `engine` | `provider-blind` |
| decision does not | `decision-only` | `inhibitions-off` |

Controls: `always-act` (every decision is to act), `coin-act` (act with probability one half by a hash), `seed-shift` (unchanged engine, seed + 1000), `zero-pulse` (no pulse runs; descriptive only).

## Outcomes

Computed by `outcomes()` in `arms.mjs` from the committed event log, per run:

- `callRate`: provider consults per agent-pulse. The manipulation check.
- `speechRate`: `message_sent` plus `reply_sent` events committed by the run, per agent-pulse. Seeded prior events are not counted. **Primary.**
- `signalPassRate`: share of the scene's gated signals that pass.
- `providerSilenceShare`: share of provider answers whose intent is `no_op`.

## Analysis

`analyze.mjs`, unchanged between freeze and result. The unit is the scene: runs of a scene are averaged per arm, and arms are paired on scene, rotation and replicate seed. Reported per comparison: mean paired difference, percentile bootstrap 95% interval over scenes (20,000 draws, PRNG seed 20260517), two-sided sign-flip permutation p, Holm-adjusted p within the experiment's family. "Separated" means Holm-adjusted p < 0.05 and an interval that excludes zero. Anything not in a plan file is secondary and labelled so.

Replicate seeds are `fnv1a("decision-gate:<run id>:<replicate>") mod 2147483647`, not consecutive integers. The mock's per-agent dice still key on the id's length (a known defect on `docs/bench/behavior-floor.md`); it is not changed here.

## Experiment 1: mock, whole registry

All 42 scenes, all rotations (132 runs), replicates 0 to 4, all eight arms, full pulse counts: 5,280 runs. Family: `plan-mock.json`, 18 tests.

```
node experiments/decision-gate/run.mjs --mode mock --arms engine,decision-only,provider-blind,inhibitions-off,always-act,coin-act,seed-shift,zero-pulse --reps 0-4 --out experiments/decision-gate/results/mock-rows.jsonl
node experiments/decision-gate/analyze.mjs --rows experiments/decision-gate/results/mock-rows.jsonl --plan experiments/decision-gate/plan-mock.json --out experiments/decision-gate/results/mock-analysis.json
```

Predictions, written before the run:

1. `decision-only` raises `callRate` (separated). If not, the manipulation did nothing and the rest is void.
2. `decision-only` does **not** raise `speechRate` by a separated amount, because the mock repeats the rule the decision lost. If it does separate, the mock is not the confound this document says it is.
3. `inhibitions-off` raises `speechRate` (separated): with both readers blind, inhibition has nowhere left to act.
4. `seed-shift` is separated from `engine` on no metric. If it is, the test is miscalibrated and no separation above is trusted.
5. `always-act` and `coin-act` are separated from `engine` on `callRate`. On `signalPassRate`, `always-act` is not separated (the earlier finding at other seeds: 11 signals of 6,720).

What each outcome means for the claim. Predictions 1 to 3 holding together says: under the mock, the bench cannot credit the engine's decision for silence, because the mock supplies it. That is a statement about the bench, and it leaves the claim untested rather than refuted. Only the live experiment can test it.

What was known before freezing: the earlier control-arm table (`docs/bench/behavior-floor.md`, offsets 20 to 39) for `engine`, `inhibitions-off`, `seed-shift`, `always-act`, `coin-act` on failed signals; one probe run of all eight arms on `calibration_single_topic` rotation 0 replicate 0 while writing `outcomes()` (calls 66, 92, 72, 81, 120, 60, 66, 0 of 120 agent-pulses, in the order of the arms above with `engine` first and `provider-blind` third); and the selection runs below. No speech-rate comparison had been computed across scenes.

## Experiment 2: live open-weight model

Model: Qwen2.5-1.5B-Instruct, GGUF Q4_K_M, sha256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`, run on CPU by llama-cpp-python 0.3.38 behind `serve_llama.py`. Temperature 0.7, top_p 0.95, at most 400 output tokens, sampling seed equal to the run's seed, no retry, the repository's own `OpenAiCompatibleProvider` and prompt. No key, no spend.

Scenes: chosen by `select.mjs` from the mock alone: scenes with at most 3 agents, ranked by how much `decision-only` raises `callRate` over `engine` in the first 4 pulses at a seed kept for selection, top 8. The result is `results/selection.json`, committed with this file:

`motive_testing, motive_exclusion, stagnation_resentment_loop, motive_avoidance, motive_repair, v1_exclusion_inferred, hoc_heranca_do_sitio, v1_mention_ignored`

The estimate is therefore for scenes where inhibition does block decisions early. It is an upper bound for the registry, not an average over it.

Runs: rotation 0, replicate 0, first 4 pulses, arms `engine`, `decision-only`, `provider-blind`, `seed-shift`: 32 runs, about 190 model calls expected. Family: `plan-live.json`, 3 tests on `speechRate`. `plan-live-secondary.json` is secondary.

```
node experiments/decision-gate/run.mjs --mode live --arms engine,decision-only,provider-blind,seed-shift --reps 0 --variants 1 --pulse-limit 4 --scenarios <scenes> --out experiments/decision-gate/results/live-rows-<a|b>.jsonl --base-url http://127.0.0.1:<port>/v1 --model qwen2.5-1.5b-instruct-q4_k_m
```

Two servers run in parallel to halve the wall time; scenes alternate between them by rank (ranks 1, 3, 5, 7 on `a`; 2, 4, 6, 8 on `b`), each in rank order. Every call's full request and raw completion is logged and committed.

Stopping rule: the run stops when all 32 runs exist, or at 2026-12-03 04:00 UTC, whichever is first. Only scenes with all four arms complete are analysed; an early stop is reported as one, with the scene count.

Predictions:

1. `decision-only` raises `callRate` (manipulation check; secondary family).
2. The claim predicts `decision-only` raises `speechRate`. **The claim is supported for this model if that difference is separated and positive. It fails this test if the interval includes zero or lies below it.** With 8 scenes the smallest possible two-sided p is 2/256, and 0.023 after Holm, so support needs every scene to move the same way; this is stated as low power, and an interval that includes zero is reported as "not shown", not as "no effect".
3. `seed-shift` is not separated from `engine`.
4. No direction is predicted for `provider-blind`.

Not in the live arm, for cost: `always-act`, `coin-act`, `inhibitions-off`, more than one replicate, more than 4 pulses, more than one model. `always-act` alone would add as many calls as two other arms. Their mock results do not transfer to a model.

Pilot, not an outcome: 11 calls of this model and 6 of Qwen2.5-0.5B, all on `calibration_single_topic` (5 agents, excluded from selection), to measure cost and to fix the server's prompt caching. On a VM shared with other jobs (1-minute load 12 to 28) a 1.5B call took 80 to 585 s; the last 7, with the final server, took 80 to 247 s. All 11 returned parseable JSON and all chose `send_message`; of the last 7, 4 carried the `visibleContent` a message needs. The 0.5B model carried it in 1 of 6 and was not used. No pilot run finished, so no pilot outcome row exists.

## What this cannot show

- One small model, one sampling setting, 4 pulses, 8 selected scenes, one replicate.
- The live prompt is the repository's production prompt; nothing in it was tuned for this model.
- `speechRate` counts messages. It says nothing about whether what was said is in character.
