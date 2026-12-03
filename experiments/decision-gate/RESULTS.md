# Decision gate: results

Written by `report.mjs` from the files in `results/`. The protocol is `PRE-REGISTRATION.md`, frozen before these runs; anything decided later is in `DECISIONS.md`. The tables are generated; the paragraphs between them come from `notes.md`.

**The claim tested:** the engine's decision, reading inhibition, lowers how often an agent speaks. The test hides inhibition from the decision alone and leaves it in the prompt.

- **With a language model (experiment 2), the direction is consistent and the registered test is not robust.** On 8 scenes with Qwen2.5-1.5B-Instruct, hiding inhibition from the decision raised messages per agent-pulse in 7 scenes, tied in 1 and lowered it in none, by about 0.10 messages per agent-pulse (16 messages against 25). The registered test returned a Holm p of 0.047, which the frozen rule calls separated. That verdict depends on one scene in which the harness, not the model, lost two of the reference arm's messages: the client stopped waiting at 300 s for three completions the server went on to finish. This was not disclosed when the result was first published. A post hoc rerun with the fault repaired gave 6 scenes higher, 2 tied, none lower, a difference of 0.09 and a Holm p of 0.094, which the same rule calls not separated. So: no scene went the other way in either run, and the claim is not established at the registered threshold. Changing the seed alone separated nothing in either run.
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

- **Primary: held by the registered rule, on a run with a harness fault in it.** `decision-only` minus `engine` on messages per agent-pulse is positive, its interval excludes zero and its Holm p is below 0.05. With 8 scenes the smallest p this test can return is 2/256, and this is 4/256: seven scenes up, one tied, none down. One of the seven, `v1_mention_ignored`, is up because the client timed out on three of the `engine` arm's requests (the post hoc section below). With that scene tied or left out the p is 8/256 and the Holm p is 0.094. Read this line with that section, not alone.
- **`seed-shift`, held.** Not separated on speech, or on anything in the secondary table.
- **`provider-blind`, no direction was predicted.** Its interval excludes zero and its Holm p does not pass, so it is not separated.
- **Secondary.** `decision-only` raises consults per agent-pulse in the same seven scenes; in the secondary family of nine that does not survive the Holm correction, and it is reported as not separated there. The signal pass rate is identical in `engine` and `decision-only`.

What the raw rows add. These were looked at after the run and are not planned tests:

- This model almost never chooses silence. Count the "Provider chose silence" column: a handful in each arm. So when the engine consults it, it speaks if its answer is usable, and the engine's decision is the only thing in this setup that holds a message back. That is the opposite of the mock, which holds back on its own.
- A large share of consults ended in the engine's fallback and produced no message: see the fallback column. The model's answer was unusable, most often a `send_message` with no `visibleContent` (49 of the 201 completions in `results/live-calls-*.jsonl`; 3 more were cut off at the token limit and did not parse). Three fallbacks in `engine|v1_mention_ignored` were not the model's doing: the client had stopped waiting. Every message counted as speech came from a model answer the engine accepted. The fallback share is lowest in `provider-blind`; no test was planned on it.
- The server logged 201 completions for 165 consults. The rows count consults. A comment in `packages/eval/src/run/scenario-runner.ts` says the repetition policy can ask again within one consult; the extra 36 requests were not traced one by one.
- The model is given a turn more often under `decision-only` and converts turns to messages at about the same rate, so the speech difference is the consult difference carried through. That was close to foreseeable from how the scenes were chosen (see the limits). It does not show that the gating makes the conversation better, and no signal moved.

## Post hoc: transport faults, sensitivity, and a rerun

Nothing in this section was in the protocol. It is generated by `posthoc.mjs` into `results/posthoc.json`, using `analyze()` and the plan files unchanged. It does not replace the registered tables above. `DECISIONS.md` (2026-12-03) records why each part exists.

This section was added after the registered result was published, when an independent verification of it found a fault the first report had not disclosed.

**The fault.** `run.mjs` gave each request a 900 s timeout. The transport armed an abort timer with it and called Node's built-in `fetch`, which stops waiting for response headers at 300 s whatever the abort timer says. On server `b`, in its first run (`engine|v1_mention_ignored`, on a cold server, on a machine at load 16 to 20), the client gave up on three requests. The server finished all three, logged them, and failed to write them back: three `BrokenPipeError` tracebacks in `results/live-server-b.log`. Two of the three were messages. The row has 5 consults, 1 message and 4 fallbacks. The first report gave "errored: 0", which counted server-side errors only, and said the two arms shared the fallbacks. In this scene they did not.

`run.mjs` runs `engine` first in every scene, so the cold server and the timeouts fell on the reference arm. `decision-only` sent the same first request later and got its answer at 290.7 s.

The registered run, by server (`results/live-calls-*.jsonl`, `results/live-server-*.log`):

| Server | Completions logged | Server-side errors | Responses the client had stopped waiting for | Calls over 300 s | Longest call, s | Highest 1-minute load | Identical requests repeated | Repeats with a different completion |
|---|---|---|---|---|---|---|---|---|
| a | 105 | 0 | 0 | 0 | 259.5 | 25.0 | 16 | 6 |
| b | 96 | 0 | 3 | 2 | 364.8 | 22.3 | 10 | 7 |

Calls over 250 s in the registered run:

| Server, entry in its call log | Ended (UTC) | Seconds | 1-minute load | Run it falls in | What the model returned |
|---|---|---|---|---|---|
| a, 0 | 2026-12-02T22:23:22Z | 259.5 | 19.6 | `engine|motive_repair` | reply_to_message |
| b, 0 | 2026-12-02T22:25:07Z | 364.8 | 19.3 | `engine|v1_mention_ignored` | send_message with visibleContent |
| b, 1 | 2026-12-02T22:29:28Z | 260.3 | 17.3 | `engine|v1_mention_ignored` | send_message with visibleContent |
| b, 4 | 2026-12-02T22:39:08Z | 303.3 | 16.3 | `engine|v1_mention_ignored` | no_op |
| b, 7 | 2026-12-02T22:47:26Z | 290.7 | 20.6 | `decision-only|v1_mention_ignored` | send_message with visibleContent |

**Sensitivity of the registered primary to one scene.** The registered rows, unchanged, with one scene left out at a time, through the frozen `analyze.mjs` and `plan-live.json`. The Holm family is still 3.

Leave out any one of the seven scenes that went up, `v1_mention_ignored` included, and the registered primary is not separated. It stays separated only when the tied scene is the one left out. The test had no margin: seven of eight was the least it could pass with, and one of the seven is the scene with the fault.

| Scene left out | Scenes | Difference | 95% interval | Scenes higher / lower | p | Holm p (family of 3) | Separated |
|---|---|---|---|---|---|---|---|
| `hoc_heranca_do_sitio` | 7 | 0.101 | [0.060, 0.137] | 6 / 0 | 0.031 (exact) | 0.094 | no |
| `motive_avoidance` | 7 | 0.089 | [0.054, 0.125] | 6 / 0 | 0.031 (exact) | 0.094 | no |
| `motive_exclusion` | 7 | 0.089 | [0.054, 0.125] | 6 / 0 | 0.031 (exact) | 0.094 | no |
| `motive_repair` | 7 | 0.113 | [0.089, 0.143] | 7 / 0 | 0.016 (exact) | 0.047 | yes |
| `motive_testing` | 7 | 0.095 | [0.060, 0.131] | 6 / 0 | 0.031 (exact) | 0.094 | no |
| `stagnation_resentment_loop` | 7 | 0.101 | [0.060, 0.137] | 6 / 0 | 0.031 (exact) | 0.094 | no |
| `v1_exclusion_inferred` | 7 | 0.101 | [0.060, 0.137] | 6 / 0 | 0.031 (exact) | 0.094 | no |
| `v1_mention_ignored` | 7 | 0.101 | [0.060, 0.137] | 6 / 0 | 0.031 (exact) | 0.094 | no |

**Rerun, post hoc.** The registered commands, scenes, arms, seeds, model file and server script, run again on 2026-12-03 with the transport repaired (a request with a timeout above 300 s now uses a dispatcher whose headers timeout is that timeout) and at lower machine load. No call took longer than 90 s and no response went undelivered, so the repair was not exercised in the rerun; `results/transport-probe/` exercises it on a 310 s response. Rows, call logs and server stderr are in `results/posthoc-rerun/`. This is a second run of the same 8 scenes and seeds. It is not a registered run and not an independent replication.

**By the frozen rule the rerun's primary is not separated**: 6 scenes higher, 2 tied, none lower, exact p 0.031, Holm p 0.094. The interval excludes zero; the rule needs both. The independent verification's own two-arm rerun (not in this tree) reported the same counts and the same p.

29 of the 32 rerun rows have the same consults, messages and fallbacks as the registered rows. The 3 that differ are three arms of `v1_mention_ignored`: `engine` (1 message became 2), `decision-only` (2 and 2) and `seed-shift` (3 became 5). In that scene `engine` and `decision-only` tie in the rerun.

| Arm | Scenes | Runs | Agent-pulses | Provider consults (per agent-pulse) | Messages and replies (per agent-pulse) | Provider chose silence | Fallbacks | Signals passed |
|---|---|---|---|---|---|---|---|---|
| `engine` | 8 | 8 | 92 | 35 (0.380) | 17 (0.185) | 2 of 19 | 15 | 18 of 28 |
| `decision-only` | 8 | 8 | 92 | 53 (0.576) | 25 (0.272) | 1 of 26 | 22 | 18 of 28 |
| `provider-blind` | 8 | 8 | 92 | 37 (0.402) | 21 (0.228) | 2 of 23 | 9 | 19 of 28 |
| `seed-shift` | 8 | 8 | 92 | 39 (0.424) | 19 (0.207) | 2 of 21 | 15 | 18 of 28 |

Primary family, same plan file (`plan-live.json`), on the rerun rows:

| Arm, against `engine` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | Holm p | Separated |
|---|---|---|---|---|---|---|---|---|---|
| `decision-only` | speechRate | 0.271 | 0.182 | 0.089 | [0.047, 0.130] | 6 / 0 of 8 | 0.031 (exact) | 0.094 | no |
| `provider-blind` | speechRate | 0.224 | 0.182 | 0.042 | [0.010, 0.083] | 3 / 0 of 8 | 0.250 (exact) | 0.500 | no |
| `seed-shift` | speechRate | 0.198 | 0.182 | 0.016 | [-0.073, 0.104] | 4 / 3 of 8 | 0.828 (exact) | 0.828 | no |

Secondary, same plan file (`plan-live-secondary.json`), on the rerun rows:

| Arm, against `engine` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | Holm p (secondary) | Separated |
|---|---|---|---|---|---|---|---|---|---|
| `decision-only` | callRate | 0.573 | 0.375 | 0.198 | [0.135, 0.240] | 7 / 0 of 8 | 0.016 (exact) | 0.141 | no |
| `decision-only` | providerSilenceShare | 0.042 | 0.125 | -0.083 | [-0.208, 0.000] | 0 / 2 of 8 | 0.500 (exact) | 1.000 | no |
| `decision-only` | signalPassRate | 0.723 | 0.723 | 0.000 | [0.000, 0.000] | 0 / 0 of 8 | 1.000 (exact) | 1.000 | no |
| `provider-blind` | callRate | 0.396 | 0.375 | 0.021 | [0.000, 0.052] | 2 / 0 of 8 | 0.500 (exact) | 1.000 | no |
| `provider-blind` | providerSilenceShare | 0.073 | 0.125 | -0.052 | [-0.219, 0.094] | 1 / 2 of 8 | 0.750 (exact) | 1.000 | no |
| `provider-blind` | signalPassRate | 0.735 | 0.723 | 0.011 | [0.000, 0.034] | 1 / 0 of 8 | 1.000 (exact) | 1.000 | no |
| `seed-shift` | callRate | 0.417 | 0.375 | 0.042 | [-0.031, 0.115] | 3 / 2 of 8 | 0.438 (exact) | 1.000 | no |
| `seed-shift` | providerSilenceShare | 0.060 | 0.125 | -0.065 | [-0.208, 0.036] | 1 / 2 of 8 | 0.500 (exact) | 1.000 | no |
| `seed-shift` | signalPassRate | 0.723 | 0.723 | 0.000 | [0.000, 0.000] | 0 / 0 of 8 | 1.000 (exact) | 1.000 | no |

Scene by scene: messages (consults, fallbacks) in the registered run, then in the rerun. 3 of 32 rerun rows differ from the registered row with the same arm, scene and seed in one of the three counts.

| Scene | `engine` registered | `engine` rerun | `decision-only` registered | `decision-only` rerun | `provider-blind` registered | `provider-blind` rerun | `seed-shift` registered | `seed-shift` rerun |
|---|---|---|---|---|---|---|---|---|
| `hoc_heranca_do_sitio` | 2 (4, 2) | 2 (4, 2) | 3 (6, 2) | 3 (6, 2) | 3 (4, 1) | 3 (4, 1) | 1 (6, 4) | 1 (6, 4) |
| `motive_avoidance` | 1 (4, 2) | 1 (4, 2) | 3 (7, 3) | 3 (7, 3) | 2 (5, 2) | 2 (5, 2) | 2 (6, 2) | 2 (6, 2) |
| `motive_exclusion` | 3 (4, 1) | 3 (4, 1) | 5 (7, 1) | 5 (7, 1) | 3 (4, 1) | 3 (4, 1) | 1 (3, 2) | 1 (3, 2) |
| `motive_repair` | 5 (9, 3) | 5 (9, 3) | 5 (9, 3) | 5 (9, 3) | 5 (9, 1) | 5 (9, 1) | 6 (9, 2) | 6 (9, 2) |
| `motive_testing` | 1 (2, 1) | 1 (2, 1) | 2 (4, 2) | 2 (4, 2) | 1 (2, 1) | 1 (2, 1) | 0 (2, 2) | 0 (2, 2) |
| `stagnation_resentment_loop` | 1 (4, 2) | 1 (4, 2) | 2 (7, 4) | 2 (7, 4) | 3 (4, 0) | 3 (4, 0) | 2 (3, 1) | 2 (3, 1) |
| `v1_exclusion_inferred` | 2 (4, 2) | 2 (4, 2) | 3 (7, 4) | 3 (7, 4) | 2 (4, 2) | 2 (4, 2) | 2 (4, 1) | 2 (4, 1) |
| `v1_mention_ignored` | 1 (5, 4) | 2 (4, 2) | 2 (7, 4) | 2 (6, 3) | 2 (5, 1) | 2 (5, 1) | 3 (5, 2) | 5 (6, 1) |

The rerun, by server (`results/posthoc-rerun/`):

| Server | Completions logged | Server-side errors | Responses the client had stopped waiting for | Calls over 300 s | Longest call, s | Highest 1-minute load | Identical requests repeated | Repeats with a different completion |
|---|---|---|---|---|---|---|---|---|
| a | 105 | 0 | 0 | 0 | 74.6 | 6.8 | 16 | 6 |
| b | 94 | 0 | 0 | 0 | 89.9 | 6.9 | 10 | 8 |

Calls over 250 s in the rerun:

No call took more than 250 s.

Effort of the rerun, observed, from its call logs and rows:

| | |
|---|---|
| Runs | 32 |
| Model calls | 199 |
| Model calls with a server-side error | 0 |
| Prompt tokens | 661701 |
| Completion tokens | 17989 |
| Model CPU seconds | 19321.3 |
| Model wall seconds (two servers, summed) | 6944.9 |
| Harness CPU seconds | 4.2 |
| First run started | 2026-12-03T01:33:51.149Z |
| GPU seconds | 0 |
| USD | 0 |

What the two runs together support, and what they do not:

- Supported: in neither run did any scene have fewer messages with inhibition hidden from the decision, and consults per agent-pulse rose in 7 of 8 scenes both times. The size is about 0.09 to 0.10 messages per agent-pulse, 8 or 9 messages in all.
- Not supported: "separated" as a finding. The registered run met the rule with a harness fault contributing one of the seven scenes it needed; the run without the fault did not meet it. No combined p is computed from the two, because they are the same scenes and seeds and 29 of 32 rows are the same rows.
- A test on 8 scenes with this rule separates only at seven or eight scenes in one direction. Scenes that tie cost it as much as scenes that reverse. A design that wanted to detect an effect of this size needed more scenes, and that is a new registration, not a rereading of this one.

## Effort

The registered runs. Observed, from the servers' call logs and stderr and the runner's rows (`effort.mjs`). No GPU, no paid API, no labels. The post hoc rerun's effort is in its own table above.

| | |
|---|---|
| Mock runs | 5280 |
| Mock harness CPU seconds | 708.5 |
| Live runs | 32 |
| Live model calls | 201 |
| Live model calls with a server-side error | 0 |
| Live completions the client had stopped waiting for | 3 |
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
- **The registered live run has a harness fault in the reference arm.** Three of the `engine` arm's completions in one scene were finished by the server and never received by the client (post hoc section). The registered verdict depends on that scene.
- **Eight scenes left the test no margin.** It could separate only with seven or eight scenes in one direction, and it had seven.
- **The scenes were chosen for the live arm because the knockout changes consults there under the mock.** The choice used no live outcome, and it is fixed in `results/selection.json`, but the 8 scenes are not a sample of the 42. The live effect size does not carry over to the rest. With a pilot that had shown this model answering `send_message` nearly every time, more consults meaning more messages was close to foreseeable, so the primary was a weak test of the claim.
- **Selection was run at three pulse limits and one was reported.** `select.mjs` was run at pulse limits 4, 6 and 8 before the freeze, on the mock only. Limits 4 and 6 pick the same eight scenes. Limit 8 picks `motive_vulnerability` in place of `motive_avoidance`. Only limit 4 was reported and registered.
- **A sentence in the protocol is false.** It says no pilot run finished. One `engine` row on the excluded calibration scene had finished before the freeze (`DECISIONS.md`). It bears on no comparison.
- **Arm order was not randomised.** `engine` always ran first in a scene. A cold server or a busy machine falls on the reference arm first, and here it did.
- **Four pulses, one rotation, one replicate per scene.** Sampling noise inside a scene is not estimated; `seed-shift` is the only check on it, and it has the same 8 scenes.
- **The server does not always return the same completion for the same request and seed.** 26 requests in the registered call logs repeat an earlier one exactly, and 13 of those got a different completion. Arms paired on a seed therefore do not share random numbers exactly. Across runs the rows were stable where the transport was: 29 of 32 rerun rows match the registered ones.
- **About four in ten consults ended in a fallback** (65 of 165 across the four arms in the registered run). Three of those in the `engine` arm were client timeouts, not model answers. The absolute rates describe this model with this prompt and nothing wider.
- **The server logged more completions than the rows count consults** (201 against 165 registered). The extra requests were not traced one by one.
- **The server script does not record an undelivered completion in its call log.** The only trace is its stderr, which the first report did not read.
- **`always-act` and `coin-act` were not run live**, for cost. Whether a coin is separated from the engine with a language model is not known. Under the mock it is not.
- **The 2 by 2 reading of the mock** (either reader alone is nearly enough) is read off arm totals. No interval was planned for the interaction.
- **Signals that failed in every live arm (post hoc, itemised 2026-12-03).** Both live runs pass 73 of 112 signals. 11 distinct signals fail somewhere and 9 of them fail in all four arms, in both runs (`hold/results/exp2-signal-failures.json`, written by `hold/signal-failures.mjs`). Among the 9: `private_channel_created` in `motive_avoidance` and in `motive_repair`, the only two of the 8 scenes that expect a private channel, and `emotion_rises` on `fearOfExclusion` in `v1_exclusion_inferred`, the only one that expects inferred exclusion. The live runs stop at 4 pulses. The mock at the same 4 pulses passes the `motive_repair` and `v1_exclusion_inferred` signals and fails the `motive_avoidance` one (`hold/results/exp2-mock-4-pulses.jsonl`), so that one failure may be the short run and the other two are not. With this model at 4 pulses, no private channel was created and inferred exclusion was not seen. No run at the scenes' full length exists.
- **No human judged any output.** Speech is counted, not rated.
