<!-- summary -->
**The claim tested:** the engine's decision, reading inhibition, lowers how often an agent speaks. The test hides inhibition from the decision alone and leaves it in the prompt.

- **With a language model (experiment 2), the claim passed its test.** On 8 scenes with Qwen2.5-1.5B-Instruct, hiding inhibition from the decision raised messages per agent-pulse in 7 scenes and lowered it in none, and the difference is separated from zero after the Holm correction. Changing the seed alone moved nothing. This is one small model, 8 scenes chosen because the knockout bites there, 4 pulses and one replicate; read the limits at the end before quoting it.
- **With the scripted mock (experiment 1), the mock does most of the gating itself.** Hiding inhibition from the decision alone raises consults a lot and speech a little, because the mock reads inhibition too and answers the extra consults with silence. Two of the five predictions written before the run were wrong, and they are marked below.
- **The gated behavior signals do not see the decision at all.** On the mock, an engine that always acts and an engine that flips a coin are not separated from the real engine on signal pass rate. Whatever the 42 scenes pin, it is not the decision to act.
<!-- /summary -->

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

<!-- live -->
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
<!-- /live -->

<!-- effort -->
Observed, from `results/effort.json` (written by `effort.mjs` from the rows and the server logs). Model CPU seconds are the two server processes' own CPU time per call, on a shared 8-vCPU machine with no GPU; other jobs were running, and the median load is in the table. No paid API, no labels, no downloaded data beyond the model file named in the protocol.
<!-- /effort -->

<!-- limits -->
## Limits

- **One model, and a small one.** Qwen2.5-1.5B at 4-bit. A model that declines to speak on its own when it reads inhibition in the prompt would behave like the mock, and the decision would matter less. Nothing here says which way a larger model goes.
- **The scenes were chosen for the live arm because the knockout changes consults there under the mock.** The choice used no live outcome, and it is fixed in `results/selection.json`, but the 8 scenes are not a sample of the 42. The live effect size does not carry over to the rest.
- **Four pulses, one rotation, one replicate per scene.** Sampling noise inside a scene is not estimated; `seed-shift` is the only check on it, and it has the same 8 scenes.
- **About four in ten consults ended in a fallback** (65 of 165 across the four arms). The engine arm and the knockout arm share this, so it does not explain the difference, but the absolute rates describe this model with this prompt and nothing wider.
- **`always-act` and `coin-act` were not run live**, for cost. Whether a coin is separated from the engine with a language model is not known. Under the mock it is not.
- **The 2 by 2 reading of the mock** (either reader alone is nearly enough) is read off arm totals. No interval was planned for the interaction.
- **No human judged any output.** Speech is counted, not rated.
<!-- /limits -->
