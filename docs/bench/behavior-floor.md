# Behavior tests: the floor, the mechanism-off arm, the known failures and the dice

What the behavior tests' pass rate means, measured. Every number here comes from a command on this page, run on Node 22 with the mock provider. No model is involved, so the figures describe the engine under the bench mock and say nothing about a language model.

## The numbers

| Arm | All signals | Without the two mock-invariant kinds |
|---|---|---|
| Engine (full run) | 324 of 336 (96.4%) | 159 of 171 (93.0%) |
| Zero pulses (engine never stepped) | 189 of 336 (56.3%) | 24 of 171 (14.0%) |
| Inhibitions off (engine without `computeInhibitions`) | 324 of 336 (96.4%) | 159 of 171 (93.0%) |

42 scenes expand to 132 runs. `no_llm_failures` and `forbidden_phrase_absent` are the two mock-invariant kinds: the mock cannot fail them, so they pass in both arms and account for 165 of the 189 zero-pulse passes. The second column leaves them out. They stay in the registry because they do real work against a live model.

No scene passes all of its signals at zero pulses. The floor tells 40 of 42 scenes apart from zero pulses, and 124 of 132 runs. The other 2 scenes are a known blind spot, and so is the third row: it equals the first. Both are covered below.

```bash
pnpm -r build
pnpm bench             # engine arm, then the gate
pnpm bench:floor       # zero-pulse arm, then the floor check, which prints the first two rows
pnpm bench:mechanism   # inhibitions-off arm, then the mechanism check
```

## What a zero-pulse run is

`--pulse-limit 0` builds the scenario, seeds the agents and appends the scenario's prior events to the event log, then stops. No pulse runs, so no prior event is applied to any agent: the final state is the raw seed.

## Two signals that used to pass without the engine

Before this floor existed, 220 of 336 signals passed at zero pulses and 5 scenes passed every signal. Two signal kinds were the cause.

**`emotion_rises` tested a floor.** It passed when the final value was at or above `min`, whatever the starting value. Of its 15 runs, 3 rise and 12 fall from a seed that was already above the threshold:

| Scene | Signal | Seed | Final | Now |
|---|---|---|---|---|
| `v1_exclusion_inferred` | `dario.fearOfExclusion` | 0.398 to 0.480 | 0.679 to 0.738 | `emotion_rises`, passes |
| `v1_exclusion_inferred` | `dario.resentment` | 0.316 to 0.338 | 0.197 to 0.215 | `emotion_stays` |
| `motive_exclusion` | `dario.fearOfExclusion` | 0.949 to 1.000 | 0.575 to 0.861 | `emotion_stays` |
| `stagnation_dominance_collapse` | `vasco.humiliation` | 0.654 to 0.755 | 0.480 to 0.542 | `emotion_stays` |
| `edge_exclusion_cascade` | `dario.fearOfExclusion` | 0.903 to 0.921 | 0.651 to 0.827 | `emotion_stays` |

`emotion_rises` now requires the final value to be at least `minDelta` (default 0.01) above the seed and at or above `min`. The four signals that fall are relabelled `emotion_stays` with the same threshold, because a floor is what they always tested. Nothing was retuned. Whether those four scenes should produce a rise is an open question about the scenes, and the relabel makes it visible.

**`event_committed` counted seeded history.** A scenario that seeds a `message_sent` as a prior event satisfied `event_committed: message_sent` before the first pulse. The signal now counts only events the run committed.

## Two scenes the floor cannot tell from zero pulses

The floor first asked one question: does a scene pass every signal with the engine never stepped? A scene can answer no and still test nothing, when the signal it fails at zero pulses is one it also fails with the engine.

`v1_casual_chat` and `calibration_quiet_room` are in that state. Both are in the core slice the gate requires.

| Scene | Runs | Failed with the engine | Failed at zero pulses |
|---|---|---|---|
| `v1_casual_chat` | 3 | `event_committed: message_sent` | `event_committed: message_sent` |
| `calibration_quiet_room` | 5 | `event_committed: message_sent` | `event_committed: message_sent` |

Each scene has two signals. The other one is `no_llm_failures`, which the mock cannot fail. The `message_sent` failure is one of the known failures below, so the gate allowed it and the floor counted it as a difference from "passes everything".

The floor now also fails a scene whose every run fails exactly the same signals in both arms. These two scenes are listed in `scripts/ci/bench-known-blind-spots.json` with that reason, and the floor prints them on every run. It fails on any other scene in that state, and on a listed scene that the arms have started to tell apart. With the list emptied, `check-bench-floor.mjs` exits 1 and names both.

The list changes no signal and no pass rate. It records that these two scenes currently check only that the mock did not error. Changing their expectation to `reply_sent` would make both arms differ; that is the same owner decision as the known failure.

## An engine stage the signals do not see

`pnpm bench:mechanism` reruns the registry with `--mechanism-off inhibitions`. The engine step then skips `computeInhibitions`, so every decision sees pressures and no inhibition.

| | Engine | Inhibitions off |
|---|---|---|
| Signals passed | 324 of 336 | 324 of 336 |
| Runs whose failed signals differ from the engine's | | 0 of 132 |
| Runs that differ in some recorded field | | 63 of 132 |
| Probe pass rate | 93.7% | 91.3% |
| Gate on this report (`check-bench-gate.mjs`, no drama) | exit 0 | exit 0 |

The stage was switched off: 63 runs change and the probe pass rate moves. No run fails a different signal, so the gate passes an engine with no inhibition stage at the same 324 of 336. The expected signals do not depend on inhibition.

`check-bench-mechanism.mjs` exits 1 on this result. It passes in CI only because `inhibitions` is listed in `scripts/ci/bench-known-blind-spots.json`, and it prints the entry as a known limitation on every run. It fails if the entry is removed, and fails if a failed signal starts to change with the stage off, so the entry cannot outlive a fix.

Closing it needs a scene whose expected signal is an action that inhibition prevents. No such scene was added here: writing an expectation to fit one measured run would be a fitted result. Inhibition is the only stage with a switch. The other stages (attention, emotion, motivation, pressure, initiative) have no mechanism-off arm, and nothing here says the signals see them.

## Known failures

`scripts/ci/bench-known-failures.json` lists 12 failed signals, each with a reason. The gate fails on any failure outside the list and on any entry that has started passing. The list lowers no threshold, and the printed pass rate counts its entries as failed.

| Scene | Runs | Signal | What happens |
|---|---|---|---|
| `v1_casual_chat` | 3 | `event_committed: message_sent` | The run commits 23 to 24 `reply_sent` and no `message_sent` |
| `motive_impulse` | 3 | `event_committed: message_sent` | 12 to 14 `reply_sent`, no `message_sent` |
| `calibration_quiet_room` | 5 | `event_committed: message_sent` | 25 to 26 `reply_sent`, no `message_sent` |
| `stagnation_rumination_spiral` | 1 (`__v2`) | `emotion_stays: dario.resentment >= 0.6` | Ends at 0.573 from a seed of 0.8 |

The first three surfaced when `event_committed` stopped counting seeded history. Each scene seeds one opening message and the agents only ever reply to it. Changing the expectation to `reply_sent` would turn them green; that is a decision about what the scene is for, so it is left to the scene's owner.

The fourth was already red on `main`. It is covered in the next section.

## The dice

The bench runs each scenario once, at the seed it declares. `scripts/ci/bench-seed-spread.mjs` reruns the registry at that seed plus 0 to 19:

```bash
node scripts/ci/bench-seed-spread.mjs --offsets 20   # about 5 minutes
```

| | |
|---|---|
| Signals passed per offset | 323 to 325 of 336 |
| Scene-level signals that never fail | 103 of 108 |
| Fail at every seed | `motive_impulse` `message_sent` (60 of 60) |
| Fail at some seeds | `v1_casual_chat` `message_sent` (59 of 60), `calibration_quiet_room` `message_sent` (98 of 100), `hoc_heranca_do_sitio` `message_sent` (14 of 60), `stagnation_rumination_spiral` `dario.resentment` (8 of 60) |

Three things follow.

- The `stagnation_rumination_spiral` floor of 0.6 sits inside the spread of the dice. Over 60 seed-by-variant runs the value ranges from 0.501 to 0.795 and falls below the floor 8 times. The declared seed happens to be one of the 8 for variant 2.
- `hoc_heranca_do_sitio` passes at its declared seed and fails `message_sent` at 14 of 60 others. It is green in the gate by the same luck that makes the spiral red.
- The seed feeds the engine's RNG and the mock's, so this is the spread of the whole stack.

The spiral went red when the cast was renamed in `5ebe355`. The mock seeds its dice per agent with `seed + pulseIndex * 7919 + agentId.length * 31` (`packages/eval/src/bench/persona-aware-mock.ts`). The rename changed id lengths (`caio` to `tomas`, `leo` to `renan`, `mariana` to `lara`, `goulart` to `vasco`), so every scene's dice re-rolled. Keying on length also means agents whose ids are the same length draw the same numbers in a pulse; `dario`, `tomas`, `renan` and `vasco` are all five letters. That is a defect in the mock. It is not fixed here, because changing the keying re-rolls every scene again and the result would be one more single draw.

## What this does not show

- Passing the floor shows the signals depend on the engine having run. It does not show they depend on the engine being right. The one mechanism-off arm that exists shows they do not depend on the inhibition stage, and the other stages are untested.
- In 2 of 42 scenes, both in the core slice, no signal separates the engine from zero pulses.
- One seed per scenario is one draw. The gate catches a change in behaviour at that seed; the spread table is the evidence for how stable a signal is.
- Probe results are recorded and not gated.
