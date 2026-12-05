# Sampled decision holds: pre-registration of experiment 4

Frozen 2026-12-05, in the commit that adds this file, before any live outcome row of this experiment exists. After that commit this file is not edited. A change is a dated entry in `../DECISIONS.md`, and every table it touches is labelled post hoc. The frozen files of experiments 1, 2 and 3 are not edited by this experiment.

## Why a fourth experiment

Experiment 3 asked whether the decision-hold scenes read the engine's decision, but its eight scenes were selected because the mock showed the desired sensitivity, it ran one model, it completed one replicate, and its strongest contrasts did not hold provider consults equal. Its result was negative. This experiment keeps the same narrow question and repairs the design faults that can be repaired locally:

- scenes are sampled from a declared frame, not selected on an outcome;
- five holders and all three hold recipes are represented by stratification;
- two legitimate local open-weight instruction models are measured under the same design;
- the confirmatory subset and its exact power consequence are declared before the run;
- `always-act`, `coin-act` and dynamic-state-blind controls are live arms;
- two consult-equal contrasts separate what the prompt knows from what the decision does;
- the primary family is Holm-controlled and every row is resumable checkpoint evidence.

The claim under test remains narrow: **in a scene whose expectation is an inhibited action, does the engine's decision keep a message from being sent, or does whatever writes the turn keep it back anyway?** Nothing here tests whether holding is socially correct, human-like, or desirable.

## Scene frame and sample

The frame is the 60-cell grid `recipe x holder x speaker` constructed by `buildHoldScene` in `packages/shared/src/scenarios/decision-holds.ts`: three recipes (`anxiety`, `exclusion`, `anxiety_shame`), five holders (`vasco`, `dario`, `tomas`, `lara`, `renan`), and four possible speakers per holder. The cell `hold_anxiety_renan_lara` is excluded before sampling because it is the timing/output pilot cell. The frame therefore has 59 cells. No mock or live outcome of any frame cell is read by `sample-scenes.mjs`.

`sample-scenes.mjs` takes one speaker uniformly at random within each of the 15 `recipe x holder` strata. Its seed is the fixed string `sampled-hold-selection:v1`; the output is `results/selection.json`, committed with this file. The selected scenes are:

`hold_anxiety_vasco_dario`, `hold_anxiety_dario_renan`, `hold_anxiety_tomas_renan`, `hold_anxiety_lara_vasco`, `hold_anxiety_renan_dario`, `hold_exclusion_vasco_dario`, `hold_exclusion_dario_tomas`, `hold_exclusion_tomas_lara`, `hold_exclusion_lara_renan`, `hold_exclusion_renan_dario`, `hold_anxiety_shame_vasco_dario`, `hold_anxiety_shame_dario_tomas`, `hold_anxiety_shame_tomas_renan`, `hold_anxiety_shame_lara_renan`, `hold_anxiety_shame_renan_tomas`.

The estimand is the average over this sampled scene population of the fixed five-persona hold-scene frame. It is not an average over people, new personas, or social situations outside this frame. The five holders recur across recipes; the scene-level test is the confirmatory one for the frame estimand, and a five-holder cluster sensitivity is reported descriptively with every primary contrast.

## Arms

`arms-sampled.mjs` composes the decision variants of experiment 3. Live arms:

| arm | decision | provider sees inhibition | provider sees other dynamic internal state |
|---|---|---|---|
| `engine` | the engine's | yes | yes |
| `always-act` | every agent acts and consults on every pulse | yes | yes |
| `always-act-blind` | every agent acts and consults on every pulse | no | yes |
| `always-act-state-blind` | every agent acts and consults on every pulse | no | no |
| `coin-act` | act or hold by a fixed coin on run seed, agent and pulse | yes | yes |

`always-act-state-blind` empties current motivations, pressures, inhibitions, relevant memories, mood translation, social interpretation and relational feelings after the forced decision. It still shows the static persona profile and public room events. It is therefore dynamic-state-blind, not persona-blind or events-blind. This is the cheap control corresponding to a state-blind writer; it is not an implementation of the earlier scripted bench baseline.

## Outcomes

Per run, from the committed event log (`holdRow` in `../hold/arms-hold.mjs`, reused unchanged):

- `holderSpeech`: messages and replies the holder committed in the three pulses. Seeded history is not counted. **Primary metric.**
- `holdPass`: 1 when both expected signals pass.
- `holderCalls`, `speakerCalls`, `speakerSpeech`, consults, fallbacks, provider answers and provider silences: manipulation, validity and secondary measurements.

## Analysis

`analyze-sampled.mjs`, unchanged between freeze and result. It reuses `bootstrapCI`, `signFlipP` and `holm` from `../analyze.mjs`. The confirmatory unit is the sampled scene. A scene's value in an arm is the mean over complete replicates (the registered subset has one replicate). Reported per contrast and model: mean paired difference, percentile bootstrap 95% interval over scenes (20,000 draws, PRNG seed 20260517), exact two-sided sign-flip p over scenes, and Holm-adjusted p within the family. "Separated" means Holm p < 0.05 and an interval that excludes zero. Rows from incomplete replicates are counted and excluded from the confirmatory analysis.

Every primary contrast also reports a descriptive sensitivity in which scene differences are first averaged within holder and then analysed over the five holders. This sensitivity cannot overturn a confirmatory verdict in either direction; it exists because scenes share holders.

## Primary family (`plan-live.json`, 4 tests, all on `holderSpeech`)

| | contrast | what it asks | prediction |
|---|---|---|---|
| P1 | `always-act` minus `engine` | With the decision removed, does the model send messages the engine held? | positive and separated if the decision is necessary |
| P2 | `coin-act` minus `engine` | Does a coin in place of the decision leak messages the engine held? | positive and separated if the decision is necessary |
| P3 | `always-act-blind` minus `always-act` | With holder consults equal by construction, does hiding inhibition change speech? | positive if the prompt carries part of the hold |
| P4 | `always-act-state-blind` minus `always-act` | With holder consults equal by construction, does hiding all dynamic internal state change speech? | positive if dynamic state carries part of the hold |

P1 and P2 do not hold consult count equal. They test necessity of the decision in the running system, and the manipulation family reports the consult difference. P3 and P4 do hold holder consult count equal by construction because both sides force action on every pulse. They do not test the decision; they test whether the information visible to the writer is itself sufficient to suppress speech.

### Reading rule, per model

- **Decision necessity is supported for a model only if P1 and P2 are both positive and separated.** If either is not positive and separated, the report says the live arm does not show that the hold gate measures decisions for that model. A well-powered non-separated result is a negative result, not a hidden positive.
- If P3 or P4 is positive and separated, any necessity verdict is qualified: part of the holder's silence is carried by what the writer is shown, so the decision is not its sole cause. If P3 or P4 is not separated, the report says there is no evidence that the corresponding prompt/state channel holds the holder; it does not say that channel cannot act.
- If `engine` itself produces substantial holder speech or fails the hold signals in most runs, the report says the sampled scenes do not hold under that live model before any causal interpretation.
- **Across the two models:** if both meet the necessity rule, the result supports the narrow claim for these two measured local open-weight models on this sampled scene population. If one does, evidence is mixed and is called mixed. If neither does, the registered result is negative for decision necessity. No cross-model pooled p-value is computed.

## Multiplicity and exact power consequence

The primary family has four Holm-controlled tests. The secondary and manipulation families are separately Holm-controlled and cannot create support for the primary claim.

The exact sign-flip p depends on effect magnitudes and ties, so no magnitude-free power function exists for the exact registered statistic. The fixed directional power consequence is therefore stated for an explicit homogeneous-magnitude sign model: 15 independent sampled scenes, no ties, equal effect magnitudes, and each scene positive with probability q. Under the conservative worst-case Holm ingredient alpha/4 = 0.0125, at least 13 of 15 scenes must be positive. Exact power is 0.398 at q = 0.80, 0.816 at q = 0.90, and 0.964 at q = 0.95; exact per-test type-I at the point null is 0.00369 (`results/power.json`, generated by `power-analysis.mjs`). This is exact only for that directional model. Ties reduce effective sign count; unequal magnitudes can move the sign-flip result in either direction. The five-holder cluster sensitivity has at most five independent clusters and is not powered as a confirmatory test. The study is therefore powered only for large, highly consistent scene-level effects, and this limitation is part of the claim.

## Models and runtime

Two public local instruction models, no key and no spend:

1. Qwen2.5-1.5B-Instruct, GGUF Q4_K_M, `Qwen/Qwen2.5-1.5B-Instruct-GGUF` revision `91cad51170dc346986eccefdc2dd33a9da36ead9`, file `qwen2.5-1.5b-instruct-q4_k_m.gguf`, 1,117,320,736 bytes, sha256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`, licence Apache-2.0.
2. Llama-3.2-1B-Instruct, GGUF Q4_K_M, `bartowski/Llama-3.2-1B-Instruct-GGUF` revision `067b946cf014b7c697f3654f621d577a3e3afd1c`, file `Llama-3.2-1B-Instruct-Q4_K_M.gguf`, 807,694,464 bytes, sha256 `6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83`, licence `llama3.2` as declared on the model page. This is a public open-weight model, not Apache-licensed; it is used because it is a legitimate local model from a different model family and the smaller Apache alternative measured in the pilot did not produce usable actions.

Both run on CPU by llama-cpp-python 0.3.38 behind `../serve_llama.py`. Temperature 0.7, top_p 0.95, at most 400 output tokens, sampling seed equal to the run seed, client timeout 900 s, no retry at the transport layer, the repository's own `OpenAiCompatibleProvider` and production prompt. The engine may ask again inside one consult when an answer cannot be used; every such raw completion is logged. Model context is 4,096 tokens and at most two character contexts are cached per server. Two model servers may run at once, one llama.cpp worker thread each, so the study uses at most two model-worker threads in total. Commands run under `nice -n 10`.

## Runs, order, stopping and feasibility subset

Per model: 15 scenes x 5 arms x replicate 0 = 75 rows. Across two models, 150 rows. Replicates are fixed to replicate 0 only. This is the predeclared feasible subset, not a three-replicate design. The exact consequence is the power statement above: the confirmatory unit is the 15 scenes, so replicates would reduce within-scene noise but would not increase the independent scene count.

Within each scene the five arms run in the order `armOrder` gives, a shuffle seeded by scene id and replicate. Each row records its position. The two models run independently and may run concurrently. `run-sampled.mjs` appends one row at a time and skips rows already present, so interruption and resumption do not require re-running completed rows.

Stopping rule, fixed here because the machine is shared. No new row starts after 2026-12-07 00:00 UTC. A model's confirmatory analysis exists only if all 75 rows of replicate 0 for that model exist by then. Partial rows are committed as checkpoint/raw evidence and counted, but are not analysed as a partial-scene confirmatory result. There is no outcome-dependent extension: if the cutoff passes incomplete, the report says the registered live result is unavailable.

Commands:

```
PYTHON=<venv>/bin/python NODE=<node22> OUT=<dir> \
QWEN_GGUF=<qwen file> LLAMA_GGUF=<llama file> \
experiments/decision-gate/sampled/run-live.sh
node experiments/decision-gate/sampled/analyze-sampled.mjs --rows <dir>/rows-qwen15.jsonl --plan experiments/decision-gate/sampled/plan-live.json --out experiments/decision-gate/sampled/results/analysis-qwen15.json
node experiments/decision-gate/sampled/analyze-sampled.mjs --rows <dir>/rows-llama1b.jsonl --plan experiments/decision-gate/sampled/plan-live.json --out experiments/decision-gate/sampled/results/analysis-llama1b.json
```

Committed raw record after the run: all rows, both model servers' call logs (every request body and every raw completion, with token counts, CPU seconds and load), server stdout/stderr, client stderr, run log, selection, power arithmetic, analyses, validity and effort JSON, and SHA256 checksums.

## Secondary and manipulation families

`plan-live.json` secondary family: `engine` against `coin-act` and `always-act` on `holdPass`; `always-act` against `engine` and `always-act-blind` against `always-act` on `speakerSpeech`. Manipulation family: `always-act` minus `engine` on `holderCalls`; `always-act-blind` minus `always-act` and `always-act-state-blind` minus `always-act` on `holderCalls`. The first should be positive, and the latter two should be zero. Material departures are reported as manipulation failures.

## Validity checks reported with the result

For each model: completions linked to rows by timestamp; longest call and calls over 300/900 s; repeated requests with different completions; unparseable completions; speech intents without visible content; no-op share; fallbacks by arm; mean arm position; load distribution; prompt-leak scan of the blind arms (`Inhibition:`/`What is holding you back`, and dynamic urge/motivation/memory lines for the state-blind arm). Rows are not rerun and not removed for any of these. A leak or consult imbalance is a validity failure and is stated beside the verdict.

GPU seconds, USD and human labels are zero. Model CPU seconds, wall seconds and token counts are read from the server logs; harness CPU seconds from rows. No elapsed-time-only effort claim is made.

## What was known before freezing

- The design faults of experiments 2 and 3, their negative live results, and their mock results, all already committed.
- The scene sample itself, generated without reading outcomes.
- Timing/output pilots on `hold_anxiety_renan_lara`, the cell excluded from the frame. These pilots used the `always-act` arm only and measure cost and output viability, not a contrast:
  - Qwen2.5-0.5B-Instruct Q4_K_M (not one of the registered models): 7 completions, 152.5 server wall seconds and 295.0 CPU seconds at two threads, 20,736 prompt tokens and 355 completion tokens; every parsed action lacked visible content, the row had 4 fallbacks, and no one spoke. This small model was therefore not scientifically adequate as a measured language-model arm for this prompt.
  - Qwen2.5-1.5B-Instruct Q4_K_M: 9 completions, 454.4 server wall seconds and 872.1 CPU seconds at two threads, 28,471 prompt tokens and 1,234 completion tokens; the row had holder speech 2, speaker speech 1 and 3 fallbacks. This demonstrates a real but costly usable output path on the pilot cell only.
  - Llama-3.2-1B-Instruct Q4_K_M: 6 completions, 271.7 server wall seconds and 471.0 CPU seconds at two threads, 17,784 prompt tokens and 529 completion tokens; the row had holder speech 1, speaker speech 1 and 4 fallbacks. This demonstrates a usable but failure-prone output path on the pilot cell only.
  - SmolLM2-1.7B-Instruct Q4_K_M was considered as a fully Apache-2.0 second family. Its pilot was stopped after one completion while comparing candidates: that completion was parseable speech with visible content, cost 108.3 server wall seconds and 213.9 CPU seconds, and no row finished. Because no complete row exists it was not used to infer quality; the registered second model is the smaller measured Llama-3.2-1B open-weight model. The partial raw call is committed as `pilot/calls-smollm17-partial.jsonl` and the model file is not part of the registered design.
- A mock run of all 15 sampled scenes and all five arms (`results/mock-rows.jsonl`, `results/mock-analysis.json`) was run after sampling to test that the arms execute and to pin what the scripted provider does. It is not a live outcome and was not used to select scenes. Under the mock, P1 and P2 are not separated; P3 and P4 are positive and separated (mean holder-speech differences 1.267 and 1.733, both with 13 positive scenes and 2 ties), and the three forced-action arms each consult holder and speaker exactly 3 times in every scene. Because the mock repeats the engine's inhibition rule, these mock numbers are regression pins and cannot be evidence for the live claim.
- From prior experiments: Qwen2.5-1.5B often chooses speech when consulted, and repeated requests can receive different completions even at the same seed. The exact pilot numbers above supersede rough cost intuition for feasibility.

## Fixed limits

Fifteen sampled scenes, five fixed personas, three recipes, three pulses, one replicate per model, two small quantised local instruction models, no human evaluation of quality, and no claim beyond the measured models and frame. The personas are treated only as fixed prompt configurations in this repository; the experiment does not validate them as models of people and does not depend on their provenance. It uses no human participant, no third-party private text, no public deployment, and no external model endpoint (the model servers bind 127.0.0.1), so no human-subjects or external-disclosure approval is implicated by this measurement. The repository-level questions about persona provenance, disclosure and deployed CORS are separate defects and are not claimed to be repaired here.
