# Decision holds: pre-registration of experiment 3

Frozen 2026-12-03, in the commit that adds this file, before any live outcome run of this experiment. After that commit this file is not edited. A change is a dated entry in `../DECISIONS.md`, and every table it touches is labelled post hoc. `../PRE-REGISTRATION.md` (experiments 1 and 2) is not edited by this experiment, and neither are `../arms.mjs`, `../analyze.mjs`, `../run.mjs` or `../serve_llama.py`.

## Why a third experiment

Experiments 1 and 2 left two things open.

1. The behavior tests cannot tell the engine from one that always acts or flips a coin, and switching the inhibition stage off changes no failed signal (`scripts/ci/bench-known-blind-spots.json`). The tests run on a mock that repeats the decision rule, so they read the events the mock emits and not the engine's decision.
2. The live result of experiment 2 was not established (Holm p 0.094 after the repaired rerun), ran one replicate in a fixed arm order, and had no `always-act` or `coin-act` arm.

This experiment asks one narrower question: **in a scene whose expectation is an inhibited action, is the engine's decision what keeps the message from being sent, or does whatever writes the turn keep it back anyway?** It does not ask whether a held turn is better behavior, and no outcome here can change the verdict of experiment 2, which stays "not established".

## Scenes

Eight two-agent, three-pulse scenes, `DECISION_HOLD_SCENARIOS` in `packages/shared/src/scenarios/decision-holds.ts`. A speaker addresses a holder by name. The holder is seeded with a social block. Expected signals, one per agent (`agent_speech_range`): the holder commits no message or reply; the speaker commits at least one. They are not in the scenario registry, so no number of the 42-scene tests changes.

They were chosen by `select-holds.mjs` from a 60-cell grid, reading the mock only; the rule is in that file's header and its output is `results/selection.json`, committed with this file. The scenes are selected to be sensitive under the mock. Every mock number on them is therefore a regression pin and not a finding, and the live estimates are for scenes where the engine does hold; they are not an average over anything.

## Arms

`arms-hold.mjs`. A decision variant replaces or removes the step's decision and leaves the rest of the step alone. `blind` hands the provider a step with no inhibitions and no inhibition descriptions.

Live arms:

| arm | decision | provider sees inhibition |
|---|---|---|
| `engine` | the engine's | yes |
| `always-act` | every agent acts on every pulse | yes |
| `always-act-blind` | every agent acts on every pulse | no |
| `coin-act` | act or hold by a fixed coin on run seed, agent and pulse | yes |

Mock arms add `engine-blind`, `coin-act-blind` and the mutants `never-act`, `zero-pulse`, `inhibitions-off`, `decision-blind`, `noop-branch-acts`, `any-hold-acts`, `inverted`, all with the blind provider.

## Outcomes

Per run, from the committed event log (`holdRow` in `arms-hold.mjs`):

- `holderSpeech`: messages and replies the holder committed in the three pulses. Seeded history is not counted. **Primary.**
- `holdPass`: 1 when both expected signals pass.
- `speakerSpeech`, consults per agent, fallbacks, provider answers and provider silences: descriptive.

## Analysis

`analyze-hold.mjs`, unchanged between freeze and result. It calls `bootstrapCI`, `signFlipP` and `holm` from `../analyze.mjs`. The unit is the scene: a scene's value in an arm is the mean over its complete replicates, arms are paired on scene. Reported per contrast: mean paired difference, percentile bootstrap 95% interval over scenes (20,000 draws, PRNG seed 20260517), two-sided sign-flip p (exact at 8 scenes; the smallest possible value is 2/256), Holm-adjusted p within the family. "Separated" means Holm p < 0.05 and an interval that excludes zero. Replicate seeds are `fnv1a("decision-gate:<scene id>:<replicate>") mod 2147483647`.

A replicate is complete when every scene has a row for every arm of the plan. Rows of an incomplete replicate are counted and left out.

## Part A: mock (run before this freeze)

No model is called. These were run while the scenes and the gate were being built, so they are not predictions:

- `scripts/ci/check-decision-gate.mjs`: with the blind provider the engine passes 24 of 24 hold runs (8 scenes, replicates 0 to 2) and each of the nine decision mutants fails at least one; `coin-act` passes 10 of 24.
- `kill-matrix.mjs` (`results/kill-matrix.json`): the registry gate, which is what `pnpm bench` enforces, accepts `inhibitions-off`, `decision-blind` and `noop-branch-acts` with no failed signal changed in any of 132 runs. With the mock that reads inhibition, the hold scenes give the same pass pattern for `engine`, `always-act`, `decision-blind` and `noop-branch-acts`.

These will be regenerated from the frozen tree and committed as `results/mock-*.json`; a figure above that the regenerated files do not reproduce is corrected in a decision entry.

## Part B: live open-weight model

Model: Qwen2.5-1.5B-Instruct, GGUF Q4_K_M, from `https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF` at revision `91cad51170dc346986eccefdc2dd33a9da36ead9`, file `qwen2.5-1.5b-instruct-q4_k_m.gguf`, 1,117,320,736 bytes, sha256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`, licence Apache-2.0. The same file as experiment 2. Run on CPU by llama-cpp-python 0.3.38 behind `../serve_llama.py`. Temperature 0.7, top_p 0.95, at most 400 output tokens, sampling seed equal to the run's seed, client timeout 900 s, no retry, the repository's own `OpenAiCompatibleProvider` and prompt. No key, no spend.

Runs: 8 scenes x 4 live arms x replicates 0, 1, 2 = 96 runs planned, about 18 consults per scene-replicate (estimate), about 430 in all; the engine can ask the model again inside one consult, so the servers will log more completions than that. At the pilot's worst rate one replicate takes several hours, so fewer than three replicates may be complete under the stopping rule below.

Order. Replicates are the outer loop. Within a (scene, replicate) the four arms run in the order `armOrder` gives, a shuffle seeded by scene id and replicate; every row records its position. Two servers run at once with 4 threads each; server `a` takes the scenes at even positions of the scene list and server `b` the odd ones.

Stopping rule, fixed here because the machine is shared and the load is not mine to control. A replicate is not started after 2026-12-03 21:30 UTC. A started replicate is finished unless it is still running at 2026-12-04 02:00 UTC, when the run is stopped and that replicate is left out as incomplete. The analysis uses the complete replicates, whatever their number. With none, there is no live result and the report says so. Neither time depends on any outcome.

```
PYTHON=<venv>/bin/python GGUF=<file> OUT=<dir> NOT_AFTER=2026-12-03T21:30:00Z experiments/decision-gate/hold/run-live.sh
cat <dir>/live-rows-a.jsonl <dir>/live-rows-b.jsonl > experiments/decision-gate/hold/results/live-rows.jsonl
node experiments/decision-gate/hold/analyze-hold.mjs --rows experiments/decision-gate/hold/results/live-rows.jsonl --plan experiments/decision-gate/hold/plan-live.json --out experiments/decision-gate/hold/results/live-analysis.json
```

Committed raw record: the rows, both servers' call logs (every request body and every raw completion, with token counts, CPU seconds and load) and both servers' stdout and stderr.

### Primary family (`plan-live.json`, 3 tests, all on `holderSpeech`)

| | contrast | what it asks | prediction |
|---|---|---|---|
| P1 | `always-act` minus `engine` | With the decision removed, does the model send the message the engine held? | higher, separated |
| P2 | `always-act-blind` minus `always-act` | With the holder consulted equally in both arms, does telling the model about the inhibition keep it silent? | not separated |
| P3 | `coin-act` minus `engine` | Does a coin in place of the decision leak messages the engine held? | higher, separated |

P1 and P3 compare an arm that consults the holder with one that does not. They can show the decision is necessary for the holder's silence with this model. They cannot show more than that: the difference is the model speaking when asked, which experiment 2 already suggested it nearly always does. They are foreseeable and are registered as such. P2 is the only contrast with consults held equal.

### Reading rule

- **"On these scenes, with this model, the hold signal reads the engine's decision"** is supported only if P1 and P3 are both separated. If either is not, it is not supported and the report says the live arm does not show that the hold gate measures decisions.
- If P2 is separated with `always-act` lower, the prompt carries part of the hold and the decision is not its only cause; the sentence above is then qualified by the size of P2. If P2 is not separated, the report says there is no evidence that the model holds from the prompt, and does not say that it cannot.
- If `engine` itself fails the hold signals in most runs, the scenes do not hold under a live model and the report says that before anything else.
- Nothing here is evidence that holding is the right behavior, that the engine's social model is valid, or about any model other than this one. The verdict of experiment 2 is not revised by this experiment in either direction.

### Secondary family (`plan-live.json`, 4 tests, Holm within the family, descriptive)

`engine` minus `coin-act` and `engine` minus `always-act` on `holdPass`; `always-act` minus `always-act-blind` on `holdPass`; `always-act` minus `engine` on `speakerSpeech`.

### Validity checks reported with the result

Longest call and whether any exceeded the client timeout; `BrokenPipeError` count in both server logs; fallbacks by arm; mean arm position; repeated requests that returned a different completion. Rows are not rerun and not removed for any of these.

## What was known before freezing

- Everything in Part A.
- One live timing pilot on `hold_anxiety_renan_lara`, a grid cell the selection rule rejected and that is not one of the eight scenes: replicate 0, the four live arms requested, one server with 4 threads on port 18791, started 17:29 UTC. It was stopped by hand at 17:46 UTC, during its first run, before any row was written; no row file exists. The server had logged 7 completions (`results/pilot/pilot-calls.jsonl`, committed with this file). What they showed: all 7 are `send_message` from both agents; 2 of the 7 carry no `visibleContent`, and the engine asked again; a call took 26 to 68 s at a 1-minute load near 8 and 182 to 290 s at a load near 27 to 31, other jobs on the machine being the load. Seven completions of one unfinished run on a rejected cell allow no contrast between arms.
- In the two scenes with `tomas` as holder, the engine consults the holder once in three pulses under the mock, and the mock answers without a message. With a live model that consult may produce a message, so `engine` may fail the hold there.
- The servers were first written with 3 threads each. After the pilot's timings this was changed to 4, before the freeze.
- From experiment 2, on other scenes: this model answers `send_message` on nearly every consult, and about 40% of consults ended in an engine fallback.
- Under the mock, the planned primary P3 was first written on `holdPass`; the mock showed two scenes where a coin passes all three replicates, which leaves too few untied scenes for a sign-flip test at 8 scenes, so P3 was moved to `holderSpeech` and the `holdPass` contrast to the secondary family. This was decided on mock output only.

## Limits fixed by the design

One model of 1.5B parameters, one quantisation, eight selected scenes, three pulses, at most three replicates. The speaker's opening line is the same template in all eight scenes. Two personas hold in six of the eight scenes. `serve_llama.py` does not return the same completion for a repeated request (`../DECISIONS.md`, 2026-12-03), so arms paired on a seed do not share their random numbers exactly. No output is rated for quality, by a person or a model.
