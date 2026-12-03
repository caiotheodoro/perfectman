## Limits

- **The scenes were selected on the outcome the mock gate checks.** `select-holds.mjs` kept cells where the engine holds and two broken variants do not, on the mock, at replicates 0 to 4. The gate's 24 of 24 is therefore built in. It is a regression pin: it goes red when the decision stage stops holding these turns. It is not evidence that the engine holds turns in general. 12 of the 60 grid cells met the rule.
- **Eight scenes, three recipes, three holders.** Every scene has two agents, three pulses and one seeded message. `dario` and `lara` hold under `anxiety`, `dario` under `exclusion`, `tomas` under `anxiety_shame`. `vasco` and `renan` hold in no cell of the grid, so the gate does not cover them.
- **The hold is an extreme seed.** The recipes set `socialAnxiety` or `fearOfExclusion` to 0.95. Nothing here covers an inhibition that is only a little stronger than the pressure.
- **The scenes are not in the registry.** The 42-scene numbers, the known-failures list and the blind-spots ledger are unchanged. The ledger still lists `inhibitions` as a stage the registry does not see, and that is still true of the registry.
- **A coin passes 10 of 24 hold runs.** The gate rejects it only because the engine must pass all 24. With one replicate, or with fewer scenes, a coin can pass by luck; `check-decision-gate.mjs` fails a mutant that fails at least one run, which is a weak requirement for a random mutant.
- **In the two `tomas` scenes the engine consults the holder once** and the blind mock answers without a message. Those two scenes pin the decision less tightly than the other six.
- **One model, 4-bit, 1.5B parameters, on a busy shared CPU.** The live part says what this model does when it is asked. It does not say what a larger model does.
- **The live primary was foreseeable.** A model that sends a message nearly every time it is asked will send one when a broken decision stage asks it. P1 and P3 test that the signal follows the decision on these scenes; they do not test that the engine's decision is a good one.
- **No human judged any output.** Messages are counted, not rated.

## Dead ends

- **A hold scene inside the registry.** Adding the eight scenes to `SCENARIO_REGISTRY` would have changed the 132-run totals and every ledger that quotes them, for a gate that needs a different provider anyway. They are kept apart.
- **Hold scenes with the usual mock.** Measured, and not enough: with the mock that reads inhibition, six of nine broken decision stages pass the hold scenes run for run like the engine, because the mock declines for them (table in Part A).
- **`holdPass` as the live primary against a coin.** Under the mock a coin ties the engine in 2 of 8 scenes on `holdPass`, which cannot separate at 8 scenes. The primary was moved to holder messages before the freeze, on mock output only; the protocol says so.
- **The live timing pilot** was stopped before it wrote a row. Its 7 completions are in `results/pilot/`.
