<!-- mock -->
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
<!-- /mock -->
