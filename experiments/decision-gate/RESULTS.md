# Decision gate: results

Written by `report.mjs` from the files in `results/`. The protocol is `PRE-REGISTRATION.md`, frozen before these runs; anything decided later is in `DECISIONS.md`. The tables are generated; the paragraphs between them come from `notes.md`.

**The claim tested:** the engine's decision, reading inhibition, lowers how often an agent speaks. The test hides inhibition from the decision alone and leaves it in the prompt.

- **With a language model (experiment 2), the claim passed its test.** On 8 scenes with Qwen2.5-1.5B-Instruct, hiding inhibition from the decision raised messages per agent-pulse in 7 scenes and lowered it in none, and the difference is separated from zero after the Holm correction. Changing the seed alone moved nothing. This is one small model, 8 scenes chosen because the knockout bites there, 4 pulses and one replicate; read the limits at the end before quoting it.
- **With the scripted mock (experiment 1), the mock does most of the gating itself.** Hiding inhibition from the decision alone raises consults a lot and speech a little, because the mock reads inhibition too and answers the extra consults with silence. Two of the five predictions written before the run were wrong, and they are marked below.
- **The gated behavior signals do not see the decision at all.** On the mock, an engine that always acts and an engine that flips a coin are not separated from the real engine on signal pass rate. Whatever the 42 scenes pin, it is not the decision to act.

## Experiment 1: mock, whole registry

5280 runs. Intervals resample the scenes; p is a two-sided sign-flip test over scenes; the Holm family is the 18 tests in `plan-mock.json`.

| Arm | Scenes | Runs | Agent-pulses | Provider consults (per agent-pulse) | Messages and replies (per agent-pulse) | Provider chose silence | Fallbacks | Signals passed |
|---|---|---|---|---|---|---|---|---|
| `engine` | 42 | 660 | 55630 | 27171 (0.488) | 11674 (0.210) | 641 of 19877 | 128 | 1622 of 1680 |
| `decision-only` | 42 | 660 | 55630 | 35442 (0.637) | 11973 (0.215) | 7494 of 27174 | 95 | 1625 of 1680 |
| `provider-blind` | 42 | 660 | 55630 | 27423 (0.493) | 12130 (0.218) | 0 of 19889 | 128 | 1623 of 1680 |
| `inhibitions-off` | 42 | 660 | 55630 | 32332 (0.581) | 14193 (0.255) | 0 of 22117 | 93 | 1621 of 1680 |
| `always-act` | 42 | 660 | 55630 | 55630 (1.000) | 15635 (0.281) | 9744 of 35470 | 32 | 1619 of 1680 |
| `coin-act` | 42 | 660 | 55630 | 27815 (0.500) | 10630 (0.191) | 4628 of 21273 | 77 | 1642 of 1680 |
| `seed-shift` | 42 | 660 | 55630 | 27246 (0.490) | 11742 (0.211) | 631 of 19934 | 132 | 1624 of 1680 |
| `zero-pulse` | 42 | 660 | 55630 | 0 (0.000) | 0 (0.000) | 0 of 0 | 0 | 945 of 1680 |

| Arm, against `engine` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | Holm p | Separated |
|---|---|---|---|---|---|---|---|---|---|
| `decision-only` | callRate | 0.631 | 0.495 | 0.136 | [0.101, 0.172] | 40 / 0 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `decision-only` | speechRate | 0.225 | 0.218 | 0.007 | [0.004, 0.011] | 32 / 8 of 42 | 2.0e-5 | 2.4e-4 | yes |
| `decision-only` | signalPassRate | 0.969 | 0.967 | 0.002 | [0.000, 0.004] | 3 / 0 of 42 | 0.251 | 1.000 | no |
| `provider-blind` | callRate | 0.497 | 0.495 | 0.003 | [-0.001, 0.009] | 12 / 10 of 42 | 0.324 | 1.000 | no |
| `provider-blind` | speechRate | 0.225 | 0.218 | 0.008 | [0.004, 0.012] | 22 / 1 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `provider-blind` | signalPassRate | 0.968 | 0.967 | 0.000 | [0.000, 0.001] | 1 / 0 of 42 | 1.000 | 1.000 | no |
| `inhibitions-off` | callRate | 0.580 | 0.495 | 0.086 | [0.065, 0.107] | 40 / 0 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `inhibitions-off` | speechRate | 0.263 | 0.218 | 0.045 | [0.032, 0.059] | 39 / 2 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `inhibitions-off` | signalPassRate | 0.967 | 0.967 | -0.000 | [-0.002, 0.002] | 1 / 1 of 42 | 1.000 | 1.000 | no |
| `always-act` | callRate | 1.000 | 0.495 | 0.505 | [0.462, 0.550] | 42 / 0 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `always-act` | speechRate | 0.301 | 0.218 | 0.083 | [0.066, 0.101] | 38 / 4 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `always-act` | signalPassRate | 0.966 | 0.967 | -0.001 | [-0.003, 0.000] | 0 / 2 of 42 | 0.500 | 1.000 | no |
| `coin-act` | callRate | 0.500 | 0.495 | 0.005 | [-0.038, 0.050] | 18 / 24 of 42 | 0.811 | 1.000 | no |
| `coin-act` | speechRate | 0.197 | 0.218 | -0.020 | [-0.034, -0.005] | 10 / 31 of 42 | 0.010 | 0.115 | no |
| `coin-act` | signalPassRate | 0.980 | 0.967 | 0.013 | [-0.011, 0.040] | 4 / 3 of 42 | 0.391 | 1.000 | no |
| `seed-shift` | callRate | 0.495 | 0.495 | 0.001 | [-0.001, 0.003] | 23 / 18 of 42 | 0.453 | 1.000 | no |
| `seed-shift` | speechRate | 0.219 | 0.218 | 0.001 | [-0.002, 0.003] | 22 / 19 of 42 | 0.475 | 1.000 | no |
| `seed-shift` | signalPassRate | 0.968 | 0.967 | 0.001 | [-0.000, 0.003] | 2 / 1 of 42 | 0.500 | 1.000 | no |

| Arm, against `engine` | Runs paired | Runs whose failed signals differ | Scenes with such a run |
|---|---|---|---|
| `decision-only` | 660 | 7 | 3 |
| `provider-blind` | 660 | 5 | 1 |
| `inhibitions-off` | 660 | 9 | 3 |
| `always-act` | 660 | 7 | 3 |
| `coin-act` | 660 | 56 | 8 |
| `seed-shift` | 660 | 8 | 3 |

Read against the predictions in `PRE-REGISTRATION.md`:

1. **Held.** Hiding inhibition from the decision raises provider consults, in 40 of 42 scenes and in none the other way. The manipulation works.
2. **Wrong as written.** The prediction was that `decision-only` would not raise speech by a separated amount. It does. The amount is small next to what `inhibitions-off` does in the same table, and the "Provider chose silence" column shows where the rest went: the mock, still reading inhibition, answered most of the extra consults with silence. So the mock absorbs most of what the decision lost, and not all of it.
3. **Held.** With neither reader seeing inhibition, speech rises.
4. **Held.** `seed-shift` is separated from `engine` on nothing, so a separation in this table is not what a change of seed does.
5. **Half wrong.** `always-act` is separated on consults and on speech and not on the signal pass rate, as predicted. `coin-act` was predicted to be separated on consults and is not: a coin consults on half the agent-pulses and the engine happens to consult on about half. After the Holm correction `coin-act` is separated from the engine on none of the three metrics.

What this says about the bench:

- The four inhibition cells are far from additive. Blinding the decision alone or the mock alone moves speech by about the same small amount; blinding both moves it several times more than the two added together. Under the mock, the engine's decision and the mock's rule are two copies of one gate, and either copy is nearly enough. (Read off the arm means above after the run; no interval was planned for this contrast, so it is post hoc.)
- The gated signals see none of it. No arm is separated from the engine on signal pass rate, including an engine that always acts and one that flips a coin. `coin-act` changes the failed signals of more runs than any other arm, in 8 scenes, and passes more signals than the engine in total.
- Rates per agent-pulse, which no gate reads, do separate `always-act` and the inhibition arms from the engine. They do not separate a coin from the engine at the level of the scene mean.
- p values printed as 1.0e-5 are the floor of a 100,000-draw permutation test, not a measured tail.

## Experiment 2: live open-weight model

32 runs of Qwen2.5-1.5B-Instruct (Q4_K_M) on CPU. The Holm family is the 3 tests in `plan-live.json`.

| Arm | Scenes | Runs | Agent-pulses | Provider consults (per agent-pulse) | Messages and replies (per agent-pulse) | Provider chose silence | Fallbacks | Signals passed |
|---|---|---|---|---|---|---|---|---|
| `engine` | 8 | 8 | 92 | 36 (0.391) | 16 (0.174) | 2 of 18 | 17 | 18 of 28 |
| `decision-only` | 8 | 8 | 92 | 54 (0.587) | 25 (0.272) | 1 of 26 | 23 | 18 of 28 |
| `provider-blind` | 8 | 8 | 92 | 37 (0.402) | 21 (0.228) | 3 of 24 | 9 | 19 of 28 |
| `seed-shift` | 8 | 8 | 92 | 38 (0.413) | 17 (0.185) | 2 of 19 | 16 | 18 of 28 |

Primary:

| Arm, against `engine` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | Holm p | Separated |
|---|---|---|---|---|---|---|---|---|---|
| `decision-only` | speechRate | 0.271 | 0.172 | 0.099 | [0.063, 0.130] | 7 / 0 of 8 | 0.016 (exact) | 0.047 | yes |
| `provider-blind` | speechRate | 0.224 | 0.172 | 0.052 | [0.010, 0.094] | 4 / 0 of 8 | 0.125 (exact) | 0.250 | no |
| `seed-shift` | speechRate | 0.177 | 0.172 | 0.005 | [-0.073, 0.083] | 4 / 3 of 8 | 1.000 (exact) | 1.000 | no |

Secondary (`plan-live-secondary.json`; the adjusted column is Holm within these 9 secondary tests and decides nothing):

| Arm, against `engine` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | Holm p (secondary) | Separated |
|---|---|---|---|---|---|---|---|---|---|
| `decision-only` | callRate | 0.583 | 0.385 | 0.198 | [0.135, 0.240] | 7 / 0 of 8 | 0.016 (exact) | 0.141 | no |
| `decision-only` | providerSilenceShare | 0.042 | 0.125 | -0.083 | [-0.208, 0.000] | 0 / 2 of 8 | 0.500 (exact) | 1.000 | no |
| `decision-only` | signalPassRate | 0.723 | 0.723 | 0.000 | [0.000, 0.000] | 0 / 0 of 8 | 1.000 (exact) | 1.000 | no |
| `provider-blind` | callRate | 0.396 | 0.385 | 0.010 | [0.000, 0.031] | 1 / 0 of 8 | 1.000 (exact) | 1.000 | no |
| `provider-blind` | providerSilenceShare | 0.094 | 0.125 | -0.031 | [-0.219, 0.156] | 1 / 2 of 8 | 1.000 (exact) | 1.000 | no |
| `provider-blind` | signalPassRate | 0.735 | 0.723 | 0.011 | [0.000, 0.034] | 1 / 0 of 8 | 1.000 (exact) | 1.000 | no |
| `seed-shift` | callRate | 0.406 | 0.385 | 0.021 | [-0.042, 0.083] | 2 / 2 of 8 | 0.750 (exact) | 1.000 | no |
| `seed-shift` | providerSilenceShare | 0.060 | 0.125 | -0.065 | [-0.208, 0.036] | 1 / 2 of 8 | 0.500 (exact) | 1.000 | no |
| `seed-shift` | signalPassRate | 0.723 | 0.723 | 0.000 | [0.000, 0.000] | 0 / 0 of 8 | 1.000 (exact) | 1.000 | no |

| Arm, against `engine` | Runs paired | Runs whose failed signals differ | Scenes with such a run |
|---|---|---|---|
| `decision-only` | 8 | 1 | 1 |
| `provider-blind` | 8 | 1 | 1 |
| `seed-shift` | 8 | 1 | 1 |

Read against the predictions in `PRE-REGISTRATION.md`:

- **Primary, held.** `decision-only` minus `engine` on messages per agent-pulse is positive, its interval excludes zero and its Holm p is below 0.05. With 8 scenes the smallest p this test can return is 2/256, and this is 4/256: seven scenes up, one tied, none down.
- **`seed-shift`, held.** Not separated on speech, or on anything in the secondary table.
- **`provider-blind`, no direction was predicted.** Its interval excludes zero and its Holm p does not pass, so it is not separated.
- **Secondary.** `decision-only` raises consults per agent-pulse in the same seven scenes; in the secondary family of nine that does not survive the Holm correction, and it is reported as not separated there. The signal pass rate is identical in `engine` and `decision-only`.

What the raw rows add. These were looked at after the run and are not planned tests:

- This model almost never chooses silence. Count the "Provider chose silence" column: a handful in each arm. So when the engine consults it, it speaks if its answer is usable, and the engine's decision is the only thing in this setup that holds a message back. That is the opposite of the mock, which holds back on its own.
- A large share of consults ended in the engine's fallback and produced no message: see the fallback column. The model's answer was unusable, most often a `send_message` with no `visibleContent` (49 of the 201 completions in `results/live-calls-*.jsonl`; 3 more were cut off at the token limit and did not parse). Every message counted as speech came from a model answer the engine accepted. The fallback share is lowest in `provider-blind`; no test was planned on it.
- The server logged 201 completions for 165 consults. The rows count consults. A comment in `packages/eval/src/run/scenario-runner.ts` says the repetition policy can ask again within one consult; the extra 36 requests were not traced one by one.
- The model is given a turn more often under `decision-only` and converts turns to messages at about the same rate, so the speech difference is the consult difference carried through. The test shows the decision gates speech for this model. It does not show that the gating makes the conversation better, and no signal moved.

## Effort

Observed, from the server's call log and the runner's rows (`effort.mjs`). No GPU, no paid API, no labels.

| | |
|---|---|
| Mock runs | 5280 |
| Mock harness CPU seconds | 708.5 |
| Live runs | 32 |
| Live model calls | 201 |
| Live model calls that errored | 0 |
| Live prompt tokens | 667951 |
| Live completion tokens | 18184 |
| Live model CPU seconds | 24853.3 |
| Live model wall seconds (two servers, summed) | 11863.3 |
| Live harness CPU seconds | 4.6 |
| Median 1-minute load during live calls | 6.9 |
| GPU seconds | 0 |
| USD | 0 |

Observed, from `results/effort.json` (written by `effort.mjs` from the rows and the server logs). Model CPU seconds are the two server processes' own CPU time per call, on a shared 8-vCPU machine with no GPU; other jobs were running, and the median load is in the table. No paid API, no labels, no downloaded data beyond the model file named in the protocol.

## Limits

- **One model, and a small one.** Qwen2.5-1.5B at 4-bit. A model that declines to speak on its own when it reads inhibition in the prompt would behave like the mock, and the decision would matter less. Nothing here says which way a larger model goes.
- **The scenes were chosen for the live arm because the knockout changes consults there under the mock.** The choice used no live outcome, and it is fixed in `results/selection.json`, but the 8 scenes are not a sample of the 42. The live effect size does not carry over to the rest.
- **Four pulses, one rotation, one replicate per scene.** Sampling noise inside a scene is not estimated; `seed-shift` is the only check on it, and it has the same 8 scenes.
- **About four in ten consults ended in a fallback** (65 of 165 across the four arms). The engine arm and the knockout arm share this, so it does not explain the difference, but the absolute rates describe this model with this prompt and nothing wider.
- **`always-act` and `coin-act` were not run live**, for cost. Whether a coin is separated from the engine with a language model is not known. Under the mock it is not.
- **The 2 by 2 reading of the mock** (either reader alone is nearly enough) is read off arm totals. No interval was planned for the interaction.
- **No human judged any output.** Speech is counted, not rated.
