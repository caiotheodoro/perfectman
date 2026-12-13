# Behavior tests: the floor, the mechanism-off arm, two control engines, the known failures and the dice

What the behavior tests' pass rate means, measured. The declared-seed figures and the twenty-offset seed spreads were rerun on the current tree on Node 22 with the mock provider after the predeclared mock-dice re-key in [`../adr/0029-mock-dice-agent-hash.md`](../adr/0029-mock-dice-agent-hash.md); historical control-arm figures say so where they appear. No model is involved, so the figures describe the engine under the bench mock and say nothing about a language model.

## The numbers

| Arm | All signals | Without the two mock-invariant kinds |
|---|---|---|
| Engine (full run) | 325 of 336 (96.7%) | 160 of 171 (93.6%) |
| Zero pulses (engine never stepped) | 189 of 336 (56.3%) | 24 of 171 (14.0%) |
| Inhibitions off (engine without `computeInhibitions`) | 325 of 336 (96.7%) | 160 of 171 (93.6%) |

42 scenes expand to 132 runs. The gate and both comparator checks first require exact ordered coverage of that frozen registry in `scripts/ci/behavior-registry.json` — identity, order, scenario metadata and mock mode — so a count-preserving rename, duplicate, extra or deleted non-core run is a gate failure. `no_llm_failures` and `forbidden_phrase_absent` are the two mock-invariant kinds: the mock cannot fail them, so they pass in both arms and account for 165 of the 189 zero-pulse passes. The second column leaves them out. They stay in the registry because they do real work against a live model.

No scene passes all of its signals at zero pulses. The floor tells 40 of 42 scenes apart from zero pulses, and 124 of 132 runs. The other 2 scenes are a known blind spot. The inhibition arm has the same pass count as the first row and still does not expose the stage at whole-scene level. Both are covered below.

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
| Signals passed | 325 of 336 | 325 of 336 |
| Runs whose failed signals differ from the engine's | | 0 of 132 |
| Runs that differ in some recorded field | | 66 of 132 |
| Probe pass rate | 93.6% | 91.7% |

The stage was switched off: 66 runs change and the probe pass rate moves. No run's failed-signal set changes, and no scene fails more in every variant, so the expected signals still do not expose inhibition at whole-scene level. The recorded-field count compares stable probe identities and tri-state outcomes as well as their counts, so same-count probe permutations cannot collapse into an unchanged row.

`check-bench-mechanism.mjs` passes this result only because `inhibitions` is listed in `scripts/ci/bench-known-blind-spots.json` as a scene-level blind spot and is printed as a known limitation on every run. The check fails once some scene fails more signals with the stage off in every one of its variants, so the entry cannot outlive a fix.

The rule for a listed stage asks for a whole scene because single runs move with the dice. At the declared seeds no run's failed signals change. In the historical control study at the declared seed plus 20 to 39 (next section), 32 of 2,640 runs fail different signals with inhibitions off, 15 by failing more and 17 by failing less, and at least one run changes at 13 of the 20 offsets. Rerunning the unchanged engine with every seed moved by 1,000 changes 33 runs, at 15 of the 20 offsets. A rule that called the entry out of date on one changed run would have fired on the seed alone. The whole-scene rule fired at 0 of 20 offsets for both and at 20 of 20 for zero pulses. When runs change and no scene meets the rule, the check prints the runs and passes.

Closing it needs a scene whose expected signal is an action that inhibition prevents. No such scene was added here: writing an expectation to fit one measured run would be a fitted result. Inhibition is the only stage with a switch. The other stages (attention, emotion, motivation, pressure, initiative) have no mechanism-off arm, and nothing here says the signals see them.

## Two engines that are wrong on purpose

**Measurement boundary.** The control-arm figures in this section were measured before the current persona provenance/occupancy slice. They are retained as evidence about seed sensitivity and gate design, not as current point measurements. The declared-seed rows above were rerun on the current tree on 2026-12-10.

`scripts/ci/bench-control-arms.mjs` reruns the registry with the decision of every engine step replaced before the runtime acts on it. `always-act` turns every decision into act with a model call. `coin-act` does the same on half of the agent-pulses, chosen by a hash of the agent id and the pulse number, and turns the other half into no-op. Neither is a stage of the engine. They are controls: an engine that never holds, and one whose choice to speak ignores the scene.

```bash
node scripts/ci/bench-control-arms.mjs --arm always-act --offsets 20-39 --json out/always-act.json   # about 11 CPU-minutes
node scripts/ci/bench-control-arms.mjs --arm coin-act   --offsets 20-39 --json out/coin-act.json     # about 5 CPU-minutes
```

The other arms are `engine`, `zero-pulse`, `inhibitions-off` and `seed-shift` (the engine with every seed moved by 1,000). The figures below are for the declared seed plus 20 to 39, 2,640 runs and 6,720 signals per arm, run on Node 24. The readings were written down before the two control arms were run at these seeds.

| Arm | Signals passed | Per offset, of 336 | Runs that fail different signals from the engine | Runs where some agent held | Model calls per agent-pulse |
|---|---|---|---|---|---|
| Engine | 6,487 | 321 to 327 | | 2,640 | 49.0% |
| Seed moved by 1,000 | 6,492 | 323 to 327 | 33 | 2,640 | 48.9% |
| Inhibitions off | 6,489 | 321 to 328 | 32 | 2,640 | 58.2% |
| Always act | 6,476 | 321 to 326 | 33 | 0 | 100% |
| Coin act | 6,495 | 319 to 333 | 178 | 2,640 | 50.0% |
| Zero pulses | 3,780 | 189 | 2,485 | 2,640 | 0% |

"Some agent held" means at least one agent made fewer model calls than the run had pulses.

- **The signals cannot tell an engine that never holds from a change of seed.** Always-act changes the failed signals of 33 runs; moving the seed changes 33. It passes 11 fewer signals than the engine out of 6,720. At the time of that measurement the gate had 12 known failures and one draw per scene, so at the declared seeds it saw nothing it could name.
- **One count separates it completely.** With always-act no run has an agent that held, 0 of 2,640. With the engine every run has one. That count is not a signal in the registry and no check reads it.
- **The same count sees nothing else.** Coin-act, inhibitions-off and zero pulses all pass it in every run. It answers one question, whether the engine ever stays quiet, and says nothing about whether it stays quiet at the right time.
- **The signals do see coin-act, through one scene.** `v1_emoji_reaction` fails `event_committed: reaction_sent` in all 60 of its runs. Coin-act also passes `motive_impulse` `message_sent` in all 60 runs, a signal the engine fails at every seed, which is why its total is above the engine's. These two readings were made after the runs. The prediction written beforehand was that no scene would fail more in every variant at more than 2 of 20 offsets; one did at 20 of 20, so the prediction was wrong.
- **The whole-scene rule is not free of the dice.** For always-act it fired at 3 of 20 offsets, on `stagnation_rumination_spiral` twice and `hoc_heranca_do_sitio` once. Both scenes have a signal that fails at some seeds with the unchanged engine ("The dice" below). The prediction was at most 1 of 20.

## Known failures

`scripts/ci/bench-known-failures.json` lists 11 failed signals, each with a reason. The gate fails on any failure outside the list and on any entry that has started passing. The list lowers no threshold, and the printed pass rate counts its entries as failed.

| Scene | Runs | Signal | What happens |
|---|---|---|---|
| `v1_casual_chat` | 3 | `event_committed: message_sent` | The run commits 23 to 24 `reply_sent` and no `message_sent` |
| `motive_impulse` | 3 | `event_committed: message_sent` | 12 to 14 `reply_sent`, no `message_sent` |
| `calibration_quiet_room` | 5 | `event_committed: message_sent` | 25 to 26 `reply_sent`, no `message_sent` |

The first three surfaced when `event_committed` stopped counting seeded history. Each scene seeds one opening message and the agents only ever reply to it. Changing the expectation to `reply_sent` would turn them green; that is a decision about what the scene is for, so it is left to the scene's owner.

## The dice

The bench runs each scenario once, at the seed it declares. `scripts/ci/bench-seed-spread.mjs` reruns the registry at that seed plus offsets zero through nineteen. The fixed-offset measurements are committed twice: `docs/bench/seed-spread-length-keyed.json` for the superseded length keying and `docs/bench/seed-spread.json` for the current hash keying. Both carry every scene-level signal's failure count and Wilson 95% interval across the same offsets.

```bash
node scripts/ci/bench-seed-spread.mjs --offsets 20   # about 5 minutes
```

| | Length keying (superseded) | Hash keying (current) |
|---|---|---|
| Signals passed per offset | 322 to 326 of 336 | 322 to 326 of 336 |
| Scene-level signals measured | 108 | 108 |
| Never fail | 103 | 103 |
| Fail at every seed | 1 | 2 |
| Fail at some seeds | 4 | 3 |

Under the current keying, the always-failing signals are `motive_impulse` `message_sent`, `v1_casual_chat` `message_sent`. The signals that fail at some seeds and pass at others are `calibration_quiet_room` `message_sent`, `hoc_heranca_do_sitio` `message_sent`, `stagnation_rumination_spiral` `dario.resentment`. Under the superseded length keying, the always-failing signals were `motive_impulse` `message_sent`, and the sometimes-failing signals were `v1_casual_chat` `message_sent`, `calibration_quiet_room` `message_sent`, `hoc_heranca_do_sitio` `message_sent`, `stagnation_rumination_spiral` `dario.resentment`. A zero count in these fixed offsets is a measurement over those offsets, not proof that a signal is stable.

Three things follow.

- The `stagnation_rumination_spiral` floor of `0.6` is seed-sensitive when it appears in the sometimes-failing list above. At the declared seed the current engine run passes it, and the current inhibitions-off run changes no run's failed-signal set.
- `hoc_heranca_do_sitio` is seed-sensitive when it appears in the sometimes-failing list above; one draw at a declared seed is not evidence that either threshold is stable.
- The seed feeds the engine's RNG and the mock's, so this is the spread of the whole stack.

The superseded mock keyed its dice per agent with `seed + pulseIndex * 7919 + agentId.length * 31`. Agents whose ids were the same length, including `dario`, `tomas`, `renan` and `vasco`, drew the same numbers in a pulse. Under [the re-key ADR](../adr/0029-mock-dice-agent-hash.md), the mock now uses `seed + pulseIndex * 7919 + randDigest(input.agentId, 31)`. The predeclared re-key changed 0 of 336 declared-seed signal results and left the pass count at 325, inside the old 322 to 326 twenty-offset range. `packages/eval/src/bench/persona-aware-mock.test.ts` pins the equal-length collision as gone for `dario`/`tomas` and pins `vasco` against the same-length non-identical `vasci`.

## What this does not show

- Passing the floor shows the signals depend on the engine having run. It does not show they depend on the engine being right. The one mechanism-off arm changes no run's failed signal and no whole scene's, so scene-level dependence on the inhibition stage is unestablished; the other stages are untested.
- In 2 of 42 scenes, both in the core slice, no signal separates the engine from zero pulses.
- An engine whose every decision is to act changes about as many failed signals as a change of seed does. Nothing in the gate reads how often an agent holds. A separate gate now does, on eight scenes outside the registry and with a provider that is told no inhibition: `pnpm bench:decision`, measured in [`experiments/decision-gate/hold/RESULTS.md`](../../experiments/decision-gate/hold/RESULTS.md). In the committed pre-change registry measurement, three broken decision stages (`inhibitions-off`, `decision-blind`, `noop-branch-acts`) changed no run's failed signals; that artifact is historical, not a current point measurement.
- The mock repeats the engine's rule. When a consulted character's strongest inhibition is at least as strong as its strongest pressure, the mock returns silence (`packages/eval/src/bench/persona-aware-mock.ts`), which is the comparison `resolveDecision` makes. So an arm that switches inhibition off in the engine and leaves the mock reading it measures little, and no figure on this page separates the engine's decision from the mock's. [`experiments/decision-gate/RESULTS.md`](../../experiments/decision-gate/RESULTS.md) hides inhibition from each of the two in turn and reports what moves.
- The seed offsets on this page are consecutive integers added to each scene's declared seed, and the mock now keys its dice on a hash of the whole agent id. Runs at neighbouring offsets are different draws, but nothing here shows they are independent ones, and no interval on this page treats the scene as the unit. The decision-gate experiment uses hashed seeds and resamples scenes.
- One seed per scenario is one draw. The gate catches a change in behaviour at that seed; the spread table is the evidence for how stable a signal is.
- Probe results are recorded and not gated.
