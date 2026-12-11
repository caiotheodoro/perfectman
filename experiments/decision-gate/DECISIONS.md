# Decisions after the freeze

Dated entries only. `PRE-REGISTRATION.md` is not edited after commit `bdecd3f`.

## 2026-12-02: scene order in the live run

The protocol says each server takes its scenes "in rank order". `run.mjs` iterates scenes in the order of the scenario registry. Each server still ran exactly the four scenes assigned to it. Order would matter only if the run had stopped at the time limit with scenes missing; all 32 runs finished (last row 2026-12-03 00:02 UTC, limit 04:00 UTC), so no table is affected.

## 2026-12-02: partial live files in an earlier commit

Commit `4e708e2` was made while the live run was in progress and included the live logs as they stood (19 completions, 1 run). No analysis was run on them. The final files replace them.

## 2026-12-03: combined rows file

`results/live-rows.jsonl` is `live-rows-a.jsonl` followed by `live-rows-b.jsonl`, so `analyze.mjs` reads one file. All 8 scenes have all four arms; none was dropped.

## 2026-12-03: post hoc readings

Not planned, and marked where they appear in `RESULTS.md`: the 2 by 2 reading of the mock arm totals; the count of live completions without `visibleContent`; the fallback share by arm; the observation that the live model rarely chooses silence. None has an interval or a test.

## 2026-12-03: three client timeouts in the registered live run, not disclosed until now

Found by the independent verification of this branch, not by the run's author. Every table of experiment 2 is affected and is to be read with this entry.

What happened. In the run `engine|v1_mention_ignored` (server `b`, the first run on that server, started 22:19:02 UTC) the client gave up on three requests while the server was still computing them. The server finished each one and logged it; its write then failed because the client had gone. Evidence:

- `results/live-server-b.log`: three `BrokenPipeError` tracebacks from `serve_llama.py`, the last written at 22:39:08 UTC. `results/live-server-a.log` has none. Both files are the servers' stdout and stderr as left in `/tmp/pm-r3/sb.log` and `sa.log` by the run, added to the tree in this change (sha256 `94bba675…7a07` and `837a32b6…4a7c`).
- `results/live-calls-b.jsonl`, entries 0, 1 and 4 (counting from 0): 364.8 s, 260.3 s and 303.3 s. Entry 1 waited behind entry 0 on a one-request-at-a-time server, so the client's wait for it was longer than its own compute time. Entries 0 and 1 are `send_message` completions carrying `visibleContent`; entry 4 is a `no_op`.
- The row `engine|v1_mention_ignored`: 5 consults, 1 message, 4 fallbacks. Two messages the model wrote were never delivered to the engine and were counted as fallbacks.

Cause. `run.mjs` sets `timeoutMs: 900000`. `packages/server/src/llm/sdk-transport.ts` passed that to an abort timer and called Node's built-in `fetch`, whose own headers timeout is 300 s and is not changed by an abort timer. The request failed at about 300 s with `timeoutMs` still running. Reproduced in `results/transport-probe/`: a server that answers after 310 s, asked through the built-in fetch with a 900 s abort timer, fails at 302.0 s with `UND_ERR_HEADERS_TIMEOUT` and the server's write breaks.

Why it matters to the verdict. The fault hit the reference arm only. `run.mjs` runs `engine` first for each scene, so on each server the first `engine` run met a cold server on a machine at 1-minute load 16 to 21. `decision-only` on the same scene sent the same first request later and received it (entry 7, 290.7 s, under the limit by 9 s). `v1_mention_ignored` is one of the seven scenes counted as "higher". The registered result is seven scenes higher and one tied, exact p 4/256. With two scenes tied the smallest p this test can return is 8/256, which is 0.094 after Holm in a family of 3, so this one scene decides the registered verdict.

What the earlier text said that was wrong. `RESULTS.md` reported "Live model calls that errored: 0"; that counted server-side errors only. Its limits said the engine arm and the knockout arm share the fallbacks, "so it does not explain the difference"; for this scene the fallbacks were not shared in kind. Its summary said the claim "passed its test" with no qualifier.

What is done about it.

1. The registered rows, calls and analysis files are kept as they are. Nothing is dropped or re-scored. The registered verdict (Holm p 0.047, "separated" by the frozen rule) is reported as the registered verdict, with this fault beside it.
2. `RESULTS.md` gets a post hoc section: the transport tables, the registered primary recomputed with each scene left out in turn, and a rerun (next entry). `effort.mjs` now reports server-side errors and undelivered completions as two lines.
3. The summary is reworded. It no longer says the claim passed without qualification.

## 2026-12-03: transport repaired

`packages/server/src/llm/sdk-transport.ts`: a request whose `timeoutMs` is above 300 s, and which was not given a fetch by its caller, now goes through undici's `fetch` with an undici `Agent` whose headers and body timeouts equal `timeoutMs`. At or under 300 s nothing changes: the built-in fetch is used as before. `undici` (^7.29.0) is a new dependency of `@perfectman/server`; it is loaded on first use.

Tests: `packages/server/src/llm/__tests__/long-wait-fetch.test.ts` (which fetch a timeout selects; that the wait given to the long-wait fetch is the one its dispatcher enforces, shown at 0.5 s against 30 s on a 4 s response). The 300 s case itself is not in the test suite. It was run once by hand: `results/transport-probe/output.txt`, the same 310 s server answered through the repaired transport after 310.3 s.

Not repaired: `serve_llama.py` (frozen) still computes a completion for a client that has gone and does not mark the call in its log; the only record is its stderr. `run.mjs` (frozen) still records a timed-out consult as a fallback with nothing to tell it from a model answer the engine refused.

## 2026-12-03: a rerun of the live design, post hoc

Decided after the registered result and the verification were both known. It is not a registered run, it does not replace one, and every table built from it is labelled post hoc.

Design: the registered commands, scenes, arms, seeds, model file, sampling settings, server script and two-server split, with the repaired transport, at 3 threads per server on the same machine at lower load. Analysis: `analyze.mjs` and the two plan files, unchanged, through `posthoc.mjs`. Files: `results/posthoc-rerun/`. The code that ran it is the tree of this commit; the engine, the arms, the runner and the server script are unchanged from the registered run, and the transport differs as the entry above says.

Rule for reading it, written while the rerun was in progress (one of its 32 rows, `engine|v1_mention_ignored`, had been seen: 4 consults, 2 messages): the frozen rule is applied to the rerun as it stands, "separated" meaning Holm-adjusted p below 0.05 in the family of 3 and an interval that excludes zero. If the rerun is not separated, the page says the registered separation did not survive a rerun without the fault. If it is separated, the page says so and still calls it post hoc: a second look at the same 8 scenes and seeds is not an independent replication. Either way no pooled or combined p is computed.

The independent verification ran its own rerun of two arms (`engine`, `decision-only`) with the unrepaired transport and no call over 88 s, and reported 6 scenes higher, 2 tied, exact p 0.031, Holm p 0.094 if the family of 3 is assumed. Those rows are not in this tree; the figures are the verifier's.

## 2026-12-03: a sentence in the frozen protocol is false

`PRE-REGISTRATION.md`, under experiment 2, says: "No pilot run finished, so no pilot outcome row exists." One did. `/tmp/pm-r3/pilot3/rows-q15.jsonl` on the machine that ran the experiment holds one finished row: arm `engine`, scene `calibration_single_topic`, started 2026-12-02 21:58:21 UTC, 7 consults, 4 messages, 3 fallbacks, 1060.9 s. The file was last written at 22:16:02 UTC, before the freeze commit (22:18:46 UTC). The scene is the one excluded from selection, the arm is the reference arm alone, and no contrast can be read from one row, so it carries no information about any registered comparison. The sentence is still wrong. The protocol file is not edited; this entry is the correction. The pilot files were not committed and are not in the tree.

## 2026-12-03: design weaknesses not stated before

Added to the limits in `RESULTS.md`. None changes a registered table.

- **Selection was run at three pulse limits before the freeze.** `select.mjs` was run at pulse limits 4, 6 and 8 (`/tmp/pm-r3/sel4.json`, `sel6.json`, `sel8.json`, written 21:44:50 to 21:45:00 UTC); only 4 was reported, and `results/selection.json` records pulse limit 4. Limits 4 and 6 pick the same eight scenes. Limit 8 picks seven of them and `motive_vulnerability` in place of `motive_avoidance`. All three used the mock only. The choice among them was not registered.
- **Arm order was fixed.** `run.mjs` runs the arms of a scene in the order given, `engine` first. Anything that changes over a run (a cold server, load from other jobs) falls on `engine` first. The timeouts above are that.
- **The server does not return the same completion for the same request.** In the registered call logs 26 requests are exact repeats of an earlier one on the same server, and 13 of them got a different completion (`results/posthoc.json`). So a live row is not reproducible bit for bit from its seed, and arms paired on a seed do not share their random numbers exactly. Across whole runs the rows were more stable than that suggests: 29 of the 32 rerun rows have the same consults, messages and fallbacks as the registered rows, and the 3 that differ are in the scene with the timeouts. The cause was not traced; the per-character context cache in `serve_llama.py` is the likely place.
- **The live primary was close to foreseeable.** The scenes were chosen because the knockout raises consults there under the mock, and the pilot had shown this model answering `send_message` nearly every time. More consults to a model that nearly always speaks gives more messages. The whole registered effect is 9 messages (16 against 25) over 8 scenes.

## 2026-12-03: result of the post hoc rerun

Written after the rerun finished; the rule for reading it is in the entry above and was not changed.

32 rows, 199 completions, longest call 89.9 s, highest 1-minute load 6.9, no undelivered response, empty server stderr (`results/posthoc-rerun/`, `results/posthoc.json`). No call came near 300 s, so the rerun shows what the design returns without the fault; it does not exercise the repair. The probe does.

Primary, `decision-only` against `engine` on messages per agent-pulse: 17 messages against 25, difference 0.0885, interval 0.047 to 0.130, 6 scenes higher, 2 tied (`motive_repair`, `v1_mention_ignored`), none lower, exact p 0.03125, Holm p 0.09375. **Not separated by the frozen rule.** `provider-blind` Holm p 0.5, `seed-shift` 0.83. In the secondary family nothing is separated; consults per agent-pulse rose in 7 scenes (Holm p 0.14).

The registered separation did not survive a run without the fault. `RESULTS.md` says so in its summary. The registered tables stay in place as the registered tables.

## 2026-12-03: a test that the knockout is not a no-op

The verification removed the branch that implements `inhibitionsDecisionOnly` from `runEngineStep` and every test in the repository still passed. Two tests now fail under that edit: one in `packages/engine/src/__tests__/stage-wiring.test.ts` (the flag turns a hold into an act and leaves the pressures, the returned inhibitions and the prompt's inhibition text alone) and one in `packages/eval/src/test/decision-gate.test.ts` (`decision-only` consults more than `engine` on the same scene and seed). Both were checked against the edit.

## 2026-12-03: experiment 3 added, in its own folder

`hold/PRE-REGISTRATION.md` registers a third experiment: eight two-agent scenes whose expected signal is an agent that stays silent, a mock part, and a live part with `always-act` and `coin-act`, which experiment 2 did not run live, and with arm order shuffled per scene and replicate. It was frozen in commit `d175c7d`, before its live run started. Nothing in this folder's frozen files changed: `PRE-REGISTRATION.md`, the plans, `arms.mjs`, `analyze.mjs`, `run.mjs`, `serve_llama.py` and `results/selection.json` are as in `bdecd3f`. The verdict of experiment 2 is not revisited by experiment 3, whatever it returns.

## 2026-12-03: live signal failures of experiment 2 itemised (post hoc)

The first report gave the live signal pass counts and did not say which signals failed. `hold/signal-failures.mjs` lists them from the committed rows: 11 distinct failed signals per run, 9 of them in all four arms, the same 9 in the registered run and the rerun. Three bear on sentences in the top-level `README.md`: `private_channel_created` fails in `motive_avoidance` and `motive_repair`, and `emotion_rises` on `fearOfExclusion` fails in `v1_exclusion_inferred`. A check added today, the mock at the same 4 pulses (`hold/results/exp2-mock-4-pulses.jsonl`), passes two of those three and fails the `motive_avoidance` one. The limits in `RESULTS.md` carry the item, and the `README.md` sentences that listed private channels and inferred exclusion as things the system does now say under which provider. No registered table changes.


## 2026-12-03: experiment 3, the hard stop for replicate 0 is moved (deviation)

Written at 18:50 UTC, one hour into the live run of experiment 3. What had been seen: the line counts of the files under the run's output directory (24 completions, 5 rows) and the timing fields of the first 3 completions (248 to 351 s each, at a 1-minute load of 19 to 22). No row's content and no completion text had been read.

At that rate replicate 0 needs about ten hours, and the registered hard stop (2026-12-04 02:00 UTC) leaves eight. The registered rule would then return "no live result" for a reason that is the machine's load and not the design.

Change: replicate 0 is allowed to finish until 2026-12-04 08:00 UTC. Nothing else moves: no replicate starts after 2026-12-03 21:30 UTC, the arms, scenes, seeds, order, plan and reading rule are as frozen, and only complete replicates are analysed. If replicate 0 is still running at 08:00 UTC it is stopped and there is no live result.

Label: if any analysed row started after 2026-12-04 02:00 UTC, the live tables of `hold/RESULTS.md` are headed post hoc, with this entry named. `report-hold.mjs` decides that from the rows' start times. If every analysed row started before 02:00 UTC the registered rule was met and the entry had no effect.

## 2026-12-03: experiment 3, live run finished; what was looked at before it finished

Written at 22:32 UTC, after the run ended and after the frozen analysis was run once (22:31:34 UTC).

How the run ended. `run-live.sh` started replicate 0 at 17:49:22 UTC and ended it at 22:30:59 UTC with 32 of 32 rows (`hold/results/live-run.log`). Replicate 1 was not started because the clock was past 21:30 UTC, the registered last start time. The script then exited and stopped both servers. Nothing was killed by hand and no row was rerun or removed. Every row started before the registered hard stop of 2026-12-04 02:00 UTC (the last at 22:26:36 UTC), so the entry above that moved the stop for replicate 0 had no effect, and the live tables carry no post hoc label from it.

A look at the run before it finished, disclosed. The run was handed from one operator to another at 19:39 UTC with 10 of 32 rows written. On taking over, the second operator printed `live-run-a.log` and `live-run-b.log` while taking stock of the output directory. Those files are the clients' stderr and carry one summary line per finished row (holder messages, consults, fallbacks, pass). The summaries of those 10 rows were therefore seen about three hours before the run ended. Nothing was changed in response: no process was stopped, started or signalled, no file in the repository was edited between that look and the end of the run, and the analysis, plan, reading rule and stopping times are the frozen ones. The earlier entry's statement that no row had been read was true when it was written (18:50 UTC) and stopped being true at 19:39 UTC. The two stderr files are committed as `hold/results/live-run-a.log` and `live-run-b.log`.

Result, by the frozen rule (`hold/RESULTS.md`, generated). One complete replicate. P1 and P3 are not separated (Holm p 0.094 and 0.25), so **the live arm does not show that the hold gate measures decisions.** P2 is not separated. No scene went the other way in any primary contrast. The sentence the protocol reserved for a positive outcome is not used anywhere.

Post hoc additions, marked as such where they appear: four limits in `hold/notes.md` (one replicate and ties; what the test could return at this size; where `engine` failed the hold; call times and completions without text). None has an interval or a test. `README.md` gets one sentence giving the live outcome beside the description of the decision gate.

Not done: no further replicate was run after the result was known. A replicate added now would be chosen with the result in view and would need its own registration.

## 2026-12-05: experiment 4 added, in its own folder

`sampled/PRE-REGISTRATION.md` registers a fourth experiment: fifteen decision-hold scenes sampled from the declared 59-cell frame rather than selected on an outcome, five live arms including `always-act`, `coin-act` and a dynamic-state-blind forced-action control, two local open-weight models, replicate 0 as the declared feasible subset, consult-equal primary controls, and Holm-controlled families. It was frozen in the commit that adds it, before any live outcome row of experiment 4 existed. Nothing in the frozen files of experiments 1, 2 or 3 changed: `PRE-REGISTRATION.md`, `arms.mjs`, `analyze.mjs`, `run.mjs`, `serve_llama.py`, `hold/PRE-REGISTRATION.md`, `hold/arms-hold.mjs`, `hold/analyze-hold.mjs`, `hold/run-hold.mjs` and `hold/run-live.sh` are as they were. Experiment 4 does not revisit the verdicts of experiments 2 or 3. Its mock rows are regression pins and timing/output pilots are limited to the excluded pilot cell; neither is a live contrast.

## 2026-12-05: experiment 4, analysis/report enforcement hardened after verifier review (no outcome read)

Written at 16:45 UTC on 2026-12-05, while the experiment-4 live run is in progress. What had been seen when this was written: the line counts of the output files (6 rows per model of 75) and the process list. No row's content, no completion text, and no outcome field of any live row had been read, and nothing in this change reads or alters one.

An independent review of the frozen analysis path found two enforcement defects: `analyze-sampled.mjs` would have computed confirmatory contrasts on any complete-replicate subset of the rows (so a partial run — for example 13 scenes × 5 arms = 65 rows — could have produced a "separated" verdict), and `report-sampled.mjs` rendered only the primary family, leaving the secondary and manipulation families and the predeclared validity checks unrendered outside the JSON. Both defects are in the analysis/report layer only; the freeze, the arms, the runner, the plan, the scenes and the reading rule are unchanged.

Change, in force from this entry:

- `sampled/analyze-sampled.mjs` hard-refuses a confirmatory analysis unless the rows for a model are exactly the registered 15 scene IDs × 5 arms × replicate 0 (75 rows), one row per cell, with no extra, duplicate or mismatched rows. Anything else produces a `registered-live-result-unavailable` refusal record with checkpoint counts and protocol deviations, the command exits nonzero after writing that record, and no contrast, interval, p-value or separation test is computed.
- `sampled/report-sampled.mjs` renders refusal artifacts and missing artifacts as checkpoint counts and not-yet-available status, never as verdicts; it renders the secondary and manipulation families in full; and it states the six predeclared validity checks (prompt leak, consult imbalance, fallbacks, parseability, repeated-request stochasticity, contentless speech) beside each verdict with an explicit pass/failure/reported/not-yet-available status. A leak or consult imbalance is rendered as a validity failure in the report body, not only in JSON.
- `sampled/check-sampled.mjs` carries regression controls proving that 65-row/13-scene input, 74-row input, extra-row input, duplicated-cell input and foreign-scene input all refuse end to end, and that no causal verdict language can be rendered from them; it also verifies the committed checksums and the byte-exact regeneration of the mock analysis under the gate. `check:sampled-decision` is wired into `test:all` and the PR gate.

Label: this is analysis/report enforcement, not a design change. No outcome was read or altered, no registered contrast, arm, scene, seed, stopping rule or reading rule changes, and the confirmatory subset is untouched. No table is affected because no experiment-4 table exists yet; if the live result is later reported it is reported under the frozen protocol exactly as registered, and this entry is named beside it as enforcement-only. The mock regression artifacts (`results/mock-rows.jsonl`, `results/mock-analysis.json`) are byte-identical before and after this change, verified by regeneration against the committed checksums.

## 2026-12-05: experiment 4, registered-input provenance and report conformance hardened after a second verifier review (no outcome read)

Written at 17:16 UTC on 2026-12-05, while the experiment-4 live run remains in progress. What had been seen when this was written: the prior verifier's report, the enforcement source files, the committed mock regression artifacts, line counts already disclosed in the prior entry, and the process list. No row's content, no completion text, and no outcome field of any live row has been read for this change, and nothing in this change reads or alters one.

The second independent review found that the enforcement added earlier today was incomplete at two boundaries: the exported analyzer could be called without the selection or with a replacement selection, and the report treated any object with families as confirmatory without checking rows, scenes, arms, replicate, family shape or provenance. It also found that an empty per-model validity object could render zero scanned blind-arm completions as a leak pass. These are analysis/report enforcement defects, not design defects.

Change, in force from this entry:

- `sampled/analyze-sampled.mjs` now pins the committed registered selection and plan inside the exported confirmatory analyzer. The exported confirmatory API accepts rows only; any caller-supplied positional plan or selection, including null, is a refusal rather than a confirmatory analysis. On the command line `--plan` and `--selection` are provenance assertions only: when supplied they must be byte-identical to the pinned committed files, and a mismatch exits nonzero after writing a provenance-refusal record with no families or contrasts.
- Every conformant analysis artifact now carries the pinned selection path/hash/seed/scene IDs, the pinned plan path/hash, and the conformant registration-gate record. `sampled/registered-inputs.mjs` fixes the expected hashes and fails closed if either committed registered input differs from them.
- `sampled/report-sampled.mjs` independently validates an analysis artifact before rendering verdict or cross-model prose: exactly 75 rows read and used, no rows left out, completeReplicates exactly `[0]`, exactly the committed fifteen scene IDs, exactly the five registered arms, the exact registered families and contrasts in order, well-formed per-scene and holder-cluster fields, matching selection/plan provenance hashes, and a conformant registration gate with no deviations. Anything else renders invalid/unavailable or well-formed checkpoint evidence only. Missing, malformed, empty and provenance-mutated artifacts cannot produce causal prose or a primary verdict table.
- Validity rendering is fail-closed. Missing per-model validity measurements are not yet available for all six checks; malformed or incomplete measurements are invalid; zero scanned completions in either blind arm cannot be evidence of no leak. A nonzero scan with zero observed leak strings can still pass, and a recorded leak still renders `VALIDITY FAILURE`.
- `sampled/check-sampled.mjs` carries regression controls for direct exported-API omission/null/replacement inputs, replacement CLI selections and plans, exact-byte provenance copies, rowsUsed=65/13-scene rendering, selection-hash mutation, empty analysis artifacts, malformed empty validity artifacts and zero-scan leak evidence.

The derived synthetic regression artifact `results/mock-analysis.json` is regenerated because the conformant schema now carries the required provenance and registration-gate record. Its pre-existing statistical payload — every key and value present before this entry, including all rows, scene, arm, order, family, interval, p-value and separation fields — is unchanged; the only added keys are `registrationGate` and `registeredInput`. `results/mock-rows.jsonl`, `results/selection.json`, `results/power.json`, the frozen runner, arms, server, plan and pre-registration are unchanged. `results/SHA256SUMS` is updated only for the regenerated derived mock analysis.

Label: analysis/report enforcement, not a design change. No outcome was read or altered, no registered contrast, arm, scene, seed, stopping rule or reading rule changes, and the confirmatory subset is untouched. No experiment-4 table exists yet; if the live result is later reported it is reported under the frozen protocol exactly as registered, with this entry and the earlier enforcement entry named beside it.

## 2026-12-05: experiment 4, report-side statistic recomputation and separation enforcement after a third verifier review (no outcome read)

Written at 17:49 UTC on 2026-12-05, while the experiment-4 live run remains in progress. What had been seen when this was written: the independent verifier's corrective-2 report, the enforcement source files, the committed mock regression artifacts, and repository metadata. No row's content, no completion text, and no outcome field of any live row has been read for this change, and nothing in this change reads or alters one.

The third independent review found that the report-side validator checked only the type of each contrast's `separated` boolean. Because the conformant mock has Holm p-values and intervals that do not exclude zero, flipping only the two primary `separated` booleans from false to true passed validation and could render positive causal and cross-model prose. This is an analysis/report enforcement defect, not a design defect.

Change, in force from this entry:

- `sampled/report-sampled.mjs` now enforces the registered separation semantics for every contrast: `separated` must equal `pHolm < 0.05` and a 95% interval excluding zero. It also recomputes each deterministic bootstrap interval and sign-flip p-value from the contrast's ordered registered per-scene values using the same frozen analysis functions, recomputes the Holm adjustment within each family from those recomputed p-values, and rejects any mismatch. It still does not recompute per-scene values from raw rows.
- `sampled/check-sampled.mjs` carries the verifier's exact regression control: flip only `families.primary[0].separated` and `families.primary[1].separated` false → true in the committed conformant mock analysis. That artifact must fail validation and must render no positive causal prose, no negative causal prose, no primary verdict table, and no positive or negative cross-model verdict. A second control rejects a counterfeit p/interval/separated combination that would otherwise appear internally consistent.

The frozen protocol, runner, arms, server, plan, selection, raw mock rows and every live measurement artifact are unchanged. The derived synthetic `results/mock-analysis.json` is unchanged byte-for-byte: the conformant artifact already carries exactly the deterministic statistics now being independently recomputed, and the focused regression check verifies that byte-exact regeneration still passes. No registered statistic changes.

Label: analysis/report enforcement, not a design change. No outcome was read or altered, no registered contrast, arm, scene, seed, stopping rule or reading rule changes, and the confirmatory subset is untouched. No experiment-4 table exists yet; if the live result is later reported it is reported under the frozen protocol exactly as registered, with this entry and the earlier enforcement entries named beside it.

## 2026-12-05: experiment 4, raw-row binding and report-side regeneration after the corrective-3 verifier residual (no outcome read)

Written at 21:07 UTC on 2026-12-05, before the commit that adds this entry. What had been seen when this was written: the corrective-3 verifier's residual report, the enforcement source files, the committed synthetic mock regression artifacts, and repository metadata. No row's content, no completion text, and no outcome field of any live row has been read for this change; nothing in this change reads, writes, signals or alters the live measurement output or model files.

The corrective-3 verifier accepted the statistic-enforcement change for a narrow purpose but showed that an internally consistent counterfeit `perScene` artifact could still manufacture positive causal prose, that holder-cluster sensitivity was shaped but not recomputed, and that raw-row-dependent arm summaries could be forged. These are analysis/report artifact-authenticity defects, not design defects.

Change, in force from this entry:

- `sampled/analyze-sampled.mjs` now validates the structure of input rows before any confirmatory analysis: uniform mock/live mode, one uniform non-empty model identity for live rows, replicate 0, three pulses, registered arm/scene metadata, registered scene seed, scene ID equal to scene key, committed holder/speaker mapping, well-formed arm order, parseable ordered timestamps, and finite non-negative measurement fields. Malformed rows produce `registered-live-result-unavailable`; malformed JSONL exits nonzero with a refusal record.
- A conformant analysis artifact now carries `model` and `rawRowsBinding`: the uniform model identity, canonicalization rule, canonical sha256 of the exact input row sequence in input order, and run/scene/arm/replicate/cell coverage including the 75 ordered input runs. Object-key order and JSON whitespace are outside the canonical hash; row order, duplicate rows and every JSON field value are inside it.
- Holder-cluster sensitivity is computed with the committed scene→holder mapping from `selection.json`, not with a row-carried holder label.
- `sampled/report-sampled.mjs` now requires the committed rows file for the matching model (`rows-qwen15.jsonl` or `rows-llama1b.jsonl`) before rendering a conformant verdict. It validates the expected model identity and canonical hash, regenerates the analysis from those rows, and exact-compares families, per-scene values, holder-cluster sensitivity, arm summaries, order summaries, coverage, registration-gate metadata and provenance. Missing, malformed, incomplete, omitted, duplicated, replaced, reordered or model-mismatched rows fail closed. A mock analysis cannot be passed off as a live-model artifact.
- `sampled/check-sampled.mjs` carries positive exact-binding controls and negative controls using only synthetic/mock rows: internally consistent counterfeit `perScene`, direct `perScene` forgery, scene-key reversal, holder-cluster sensitivity forgery, engine arm-summary forgery, paired arm/reference mean forgery, hash/coverage forgery, row-order reversal, row omission/replacement/duplication, malformed rows/JSONL, scene substitution/reversal, missing row files and mock-as-live substitution. The previous partial-input, provenance, statistic, boolean, malformed-artifact and validity fail-closed regressions remain in force.
- The generated sampled report now states precisely what this boundary authenticates and what it does not authenticate. In particular, it binds analysis to committed input artifacts but does not prove that those rows were genuinely produced by the named GGUF model/server, that call logs correspond to rows, that sampling parameters/server configuration were the registered ones, that timestamps are truthful, or that scene labels are semantically truthful beyond their structural consistency with the registered scene ID, seed and holder/speaker mapping.

The derived synthetic regression artifact `results/mock-analysis.json` is regenerated because the conformant schema now carries model and raw-row binding metadata. Its pre-existing statistical payload — rowsRead/rowsUsed/rowsLeftOut, completeReplicates, scenes, arms, order, families, registrationGate and registeredInput — is byte-identical in JSON value to the prior committed artifact; `results/mock-rows.jsonl`, `results/selection.json`, `results/power.json`, the frozen runner, arms, server, plan and pre-registration are unchanged. `results/SHA256SUMS` is updated only for the regenerated derived mock analysis.

Label: analysis/report enforcement, not a design change. No outcome was read or altered, no registered contrast, arm, scene, seed, stopping rule or reading rule changes, and the confirmatory subset is untouched. No experiment-4 live outcome table exists in the repository at the time of this entry; if the live result is later reported it is reported under the frozen protocol exactly as registered, with this entry and the earlier enforcement entries named beside it.

## 2026-12-05: experiment 4, strict row lexemes, exact arm order and derived-field consistency after the raw-row binding verifier residuals (no outcome read)

Written at 21:58 UTC on 2026-12-05, before the commit that adds this entry. What had been seen when this was written: the round-13 raw-row binding verifier report, the enforcement source files, the committed synthetic mock regression artifacts, and repository metadata. No row's content, no completion text, and no outcome field of any live row has been read for this change; nothing in this change reads, writes, signals or alters the live measurement output, processes or model files.

The verifier accepted the raw-row binding improvement but found three hardening residuals: JavaScript JSON parsing drops the first value of a duplicate object key, distinct numeric spellings can collapse to the same IEEE-double value before canonicalization, row-carried `armOrder` was checked only as a permutation, and derived measurement fields could be internally inconsistent. These are input/analysis enforcement defects, not design defects.

Change, in force from this entry:

- `sampled/analyze-sampled.mjs` now rejects ambiguous JSONL before rows reach the analyzer or canonical hash. A row line must be one valid JSON object, must contain no duplicate object key after JSON string escape decoding, and every number must be spelled exactly as `JSON.stringify` spells its parsed finite value. Consequently `3.000000000000000000000000000001`, `1e0`, `-0`, precision-collapsed integer spellings and overflow-to-Infinity forms are malformed input. The canonical hash remains a parsed-data-model hash, not a byte-for-byte file hash: object keys are sorted recursively, arrays and row order remain significant, and only JSON whitespace/formatting and object-key order are canonicalized away.
- Every row's `armOrder` must exactly equal the deterministic registered `armOrder(REGISTERED_ARMS, scene, rep)` order, and `armOrder[armPosition]` must still equal the row's arm. A uniform wrong order and mutually inconsistent orders within a scene are malformed replacement rows, not alternative executions.
- Derived measurement consistency is enforced wherever the runner schema makes it recoverable: holder/speaker speech and calls equal the holder/speaker entries of `speechByAgent`/`callsByAgent`; speech/call totals equal their per-agent sums; speech equals committed `message_sent` plus `reply_sent`; the two-agent `agentPulses` total equals `pulses × 2`; provider silence/answers respect their call-count inequalities; fallbacks are not below the committed `llm_failure` count; `signalsPassed` cannot exceed `signalsTotal`; the failed-signal list length equals `signalsTotal - signalsPassed`; and `holdPass` is exactly `signalsPassed === signalsTotal && signalsTotal > 0`.
- `sampled/check-sampled.mjs` carries exact regression attacks for hidden first values behind literal and escape-encoded duplicate keys, numeric lexical collapse and other noncanonical number spellings, wrong uniform and cross-row inconsistent deterministic arm orders, and each enforced derived-field inconsistency. The prior raw-row binding, statistic/direction, provenance, malformed-input and mock-as-live regressions remain in force.
- The generated sampled report now states the precise canonicalization boundary: accepted parsed values are canonical-hash-bound; duplicate keys/noncanonical numerics are rejected rather than silently canonicalized; whitespace and object-key order remain outside the hash; the hash is not byte-for-byte file provenance.

The frozen protocol, runner, arms, server, plan, selection, raw mock rows and every live measurement artifact are unchanged. No statistical payload changes: strict lexical parsing accepts the committed `results/mock-rows.jsonl` unchanged, and the stronger structural validators accept those rows unchanged, so `results/mock-analysis.json` is unchanged. `results/SHA256SUMS` is unchanged.

Label: input/analysis/report enforcement, not a design change. No outcome was read or altered, no registered contrast, arm, scene, seed, stopping rule or reading rule changes, and the confirmatory subset is untouched. No experiment-4 live outcome table exists in the repository at the time of this entry; if the live result is later reported it is reported under the frozen protocol exactly as registered, with this entry and the earlier enforcement entries named beside it.

## 2026-12-06: experiment 4 live run completion and partial-progress log exposure

Written after the experiment-4 live run reached 150 of 150 rows and before the outcome branch was opened.

The run completed exactly the registered subset: 15 scenes × 5 arms × replicate 0 for each of the two registered models, 75 rows per model. The raw row and call files committed in `sampled/results/` are the files written under `/tmp/pm-r12-live`; they were not edited, filtered, repaired, rerun or reordered after completion. The qwen file completed at 23:32 UTC on 2026-12-05 and the llama file at 22:51 UTC on 2026-12-05.

A partial-progress exposure is disclosed. While monitoring process completion, the operator read the tail of `run-qwen15.log` before the final rows had finished. At that point 147 of 150 combined rows existed. The visible lines included row-level summary counts for some already completed rows in the final two scenes (holder/speaker message and call counts, fallbacks and pass bits). No process was stopped, started or signalled in response; no row, call, scene, arm, seed, plan, analysis file or report file was edited in response; the analysis and reading rule remained the frozen ones. This is the same kind of operational exposure recorded for experiment 3: it does not change the measurements, but it is a deviation from ideal outcome blindness and is therefore disclosed beside the result.

The committed result is mixed under the registered rule, not general support: Qwen2.5-1.5B meets the necessity rule, while Llama-3.2-1B does not because P2 is not separated. The frozen report wording generated from the artifacts is the authoritative reading. Nothing in the frozen protocol, selection, plan, runner, arms or analysis rule is changed by this entry.

## 2026-12-06: experiment 4 result-report enforcement correction after independent verification

Written after the live outcome was complete and after independent verification of the first result branch. This is reporting-enforcement correction, not a design or statistical-definition change.

The verifier found four reporting/provenance defects in the first result branch: the frozen scene-validity rule fired because both engines passed both hold signals in only 6 of 15 runs, but the report did not say so before causal interpretation; the small registered `live-run.log` was omitted while copying raw artifacts; the 147/150 partial-log exposure was in this file but not beside the result; and the literal unchanged-file wording in the frozen protocol did not acknowledge the post-freeze enforcement edits prominently enough in the result.

Corrections in this commit:

- `live-run.log` is committed and checksummed with the other raw run artifacts.
- `report-sampled.mjs` now renders the majority engine hold-signal failure before any causal verdict whenever that frozen clause fires, and labels the numerical contrasts bounded evidence rather than pristine confirmation of scene validity.
- The generated report now carries a protocol-execution caveat naming the 147/150 exposure and the post-freeze enforcement edits beside the result.
- The cross-model sentence is narrowed to mixed bounded evidence, not pristine confirmation.

No raw row, raw call, analysis artifact, statistical value, scene, arm, seed, contrast, p-value, interval or verdict direction is changed. The analysis files still regenerate byte-for-byte from the same committed rows. Because this correction was made after the outcome was seen, it is not evidence that the original report was adequate; it is a disclosed repair required by the frozen protocol's plain wording.

## 2026-12-09: decision-gate mutant kill rule made strict

Written before the change was committed. What had been seen when this was written: the round-80 external review's direct probe (a synthetic mutant passing most rows returns `ok`), the committed mock-gate arm counts, and a fresh full-grid run of the gate at replicates 0 to 2 on this branch. No frozen artifact of experiments 1 to 4 is read as an outcome here and none changes: this entry concerns only the CI regression pin, `scripts/ci/check-decision-gate.mjs`, not the frozen experiments. `experiments/decision-gate/hold/PRE-REGISTRATION.md` Part A describes the pin as it ran pre-freeze; that description is historical and stays accurate for the artifact it describes, which is unchanged and still passes its checksum.

The defect. Until this entry a mutant counted as killed when it failed any single hold run anywhere. A corruption of the decision stage nearly indistinguishable from the engine — passing 23 of 24 runs, detected once — returned a green gate. Detection on a sliver of rows is luck or narrow sensitivity, not a kill, and the experiment-3 limits sections already called the old rule "a weak requirement for a random mutant".

Change, in force from this entry. In `decisionGateVerdict`:

- coverage: the mutant must have exactly the engine's (scene, replicate) grid — no missing, duplicated or extra rows;
- K1, scene majority: the mutant must fail at least one replicate in at least floor(S/2)+1 of the S scenes (5 of 8 on the current grid), so detection is not concentrated in a minority of scenes;
- K2, run majority: the mutant must fail more runs than it passes, so detection is its dominant behavior on the grid rather than the exception.

A mutant failing any of the three is a survivor and the gate is red. Each mutant's kill counts and which clause it met or missed are printed and written to the JSON either way, so a margin thinning toward the floor is visible before it crosses.

Why these exact thresholds. Strict majority is the smallest margin at which detection is the rule rather than the exception; it is structural, not fitted to the observed counts. This design choice was made after the round-80 criticism and is therefore post hoc, recorded here. A stronger rule — killed in every scene — was considered and rejected as a requirement the current scene set does not meet for the coin and cannot honestly be asserted; requiring it would make the gate red today, and the honest fix for that is more sensitive scenes, not a redefinition.

What the strict rule exposes. At the CI grid (8 scenes, replicates 0 to 2) every mutant is killed, but the coin is the thin margin: it passes 10 of 24 runs and fails a run in only 6 of 8 scenes. At two replicates the coin is not killed (fails a run in 4 of 8 scenes, fails 8 of 16 runs) — the gate's sensitivity to a random decision is marginal and depends on the third replicate. `packages/eval/src/test/decision-hold.test.ts` now pins both directions on the real grid: every mutant killed at replicates 0 to 2, and the coin surviving on the first two. Synthetic-row unit tests pin the round-80 probe shape (a mutant failing exactly one run is a survivor), scene-concentrated detection, half-pass detection, and grid-coverage mismatch.

Nothing else changes: no scene, arm, seed, signal, expectation, or behavioral threshold; no frozen protocol text; no results artifact or checksum. The mutant arms themselves are untouched, so the kill counts reproduce the pre-change rows exactly — only the verdict rule reading them is stricter.

Reversal clause: if a future scene set is selected to be sensitive to a random decision rather than only to removal of the decision, this entry's K1/K2 majorities should be revisited as a registered property of that selection, with this entry named.

## 2026-12-09: portable live reproduction path beside the frozen experiment-4 runner

`experiments/decision-gate/sampled/run-live.sh` remains byte-identical because it is the command named by experiment 4's frozen protocol. Its use of GNU `date -u -d` is not portable to BSD/macOS `date`. New runners must use `scripts/repro/cutoff.mjs` for any explicit-zone instant conversion and `scripts/repro/live.mjs` for server orchestration. Neither new script rewrites, re-scores, or claims experiment 4's rows. Experiment 4 live reruns remain refused because its canonical personas do not pass the `research_local` provenance gate at HEAD.

Reversal clause: this entry can be superseded only by a dated owner decision that either retires experiment 4's reproduction instructions entirely or registers a new provenance-clean population. It does not authorize editing the frozen runner or bypassing the provenance gate.

## 2026-12-10: experiment 5 uses a new clean-room persona population

Experiment 5 uses a new clean-room persona population, because experiment 4's personas fail the `research_local` gate and no trusted consent path exists.

This entry is written before any experiment-5 frame outcome, mock consult census, pilot row, seed spending, freeze tag, or confirmatory row exists. It authorizes only the prefreeze clean-room build; it is not evidence about behavior and does not permit weakening or bypassing the provenance gate.

Reversal clause: reverse only if documented consent for the pre-round-17 source passes a trusted authorization path that exists before the tag; never after a row exists.

## 2026-12-10: experiment 5 prefreeze plumbing phase 2, still not evidence

Written before the phase-2 implementation artifacts are committed. What is known at this boundary: the phase-1 clean-room persona roster, census-frame constructor, plan, arm constructors, and prefreeze boundary check exist as non-evidence plumbing; experiment 4's committed outcome artifacts exist and may be read programmatically only as already-committed historical inputs to power arithmetic; independent verification accepted phase 1 while naming the missing-pack registry asymmetry and the not-yet-wired prefreeze check. What is absent: no experiment-5 freeze, `PRE-REGISTRATION.md`, freeze manifest, tag, pushed proof, live pilot, live inference, confirmatory row, outcome row, call log, analysis, report, or outcome/contrast evidence exists. No owner authorization exists for a freeze, tag, publication, or live run in this lane.

In force for the phase-2 prefreeze build: the runner persona registry must be coherent one-to-one config/pack pairing or fail closed; the mock census is consult-count plumbing only and is never outcome, contrast, validity, or behavioral evidence; power arithmetic may use only mock consult counts plus experiment-4 committed per-consult rates read programmatically from artifacts; analysis/report/check/runner code is written and tested prefreeze but must treat absent or partial designs as `registered-live-result-unavailable`, must never print outcomes, and must never convert partial rows into confirmatory evidence.

Reversal clause: reverse or amend this boundary only by a later dated owner decision written before any experiment-5 outcome-producing row exists. Once any experiment-5 outcome-producing row exists, this prefreeze boundary is permanent history and cannot be retroactively revised.

## 2026-12-10: experiment 5 prefreeze power JSON uses canonical output precision

Written before the serialization correction is implemented. What is known at this boundary: the experiment-5 replication build is still prefreeze plumbing with no `PRE-REGISTRATION.md`, freeze manifest, tag, live inference, pilot row, confirmatory row, outcome row, call log, analysis, or outcome/contrast verdict; independent CI evidence shows the byte-exact power-plumbing gate passing on Ubuntu and failing on macOS arm64 only because transcendental floating-point arithmetic can serialize a last-bit-different IEEE double. No experiment-5 scientific outcome exists whose bytes this entry could alter.

In force for the prefreeze power-planning artifact only: `results/power.json` is serialized through a governed canonical decimal precision after all planning arithmetic has been computed. The precision is fixed in source and artifact metadata, the checker remains strict byte equality with no numeric tolerance, and canonicalization is not a scoring or inference rule. Ten significant decimal digits are sufficient for design sizing because the artifact sizes scene counts and broad power adequacy; none of its use cases depends on differences anywhere near 1e-10 relative precision, while integer counts and hashes remain exact. The rounding is applied only while writing this power-planning JSON document. It does not alter experiment-4 committed input artifacts or their analyses, does not recompute or rewrite any experiment-4 outcome byte, and must never be applied to future experiment-5 outcome rows, call logs, confirmatory analyses, p-values, intervals, or verdicts. Those future measurement artifacts require their own pre-registered serialization policy before outcome production.

The same correction also pins the two experiment-4 analysis artifacts read by the power planner by SHA-256, so mutation of those historical inputs fails closed instead of silently regenerating a different plan.

Reversal clause: reverse or amend this serialization boundary only by a later dated owner decision written before any experiment-5 outcome-producing row exists. Once any experiment-5 outcome-producing row exists, this prefreeze power-serialization decision is permanent plumbing history and cannot be retroactively revised; it still never becomes an outcome-analysis rounding rule.

## 2026-12-11: experiment 5 prefreeze evidence boundary redesigned before freeze, still machinery only

Written at 10:07 UTC on 2026-12-11, before the redesigned prefreeze machinery is committed and before any experiment-5 pilot row, inference, freeze manifest, `PRE-REGISTRATION.md`, outcome row, call log, analysis, report, seed spending, tag, publication, or external authorization exists. What had been seen when this entry was written: the round-91 first-principles redesign specification, the rejection evidence for earlier prefreeze correction attempts, and repository plumbing state. No experiment-5 outcome exists whose reading this entry could alter.

The demonstrated defect is architectural, not a missing string check: type-blind reads, a walker that omitted links, nonclosed row schemas, non-exhaustive dependency closure, mutable copies, and overwrite-capable writers let synthetic links, FIFOs, directories, extra or missing artifacts, malformed rows, and mutually inconsistent cross-artifact bundles masquerade as coherent evidence. Those corrections are rejected as a patch line and are not carried forward as a chain.

Change, in force for prefreeze machinery from this entry:

- controlled evidence reads go through one type-aware filesystem kernel using `lstat`, no-follow regular-file open, post-open identity checking, recursive exact inventory classification, and hard-link custody rejection where evidence quarantine requires single custody;
- pilot quarantine admits exactly the registered pilot inventory and a closed seven-row-per-model schema with exact arm coverage, deterministic seeds/order, timestamps, counts, journal/session/call consistency, envelope input binding, measurement binding, cross-artifact pins, and yoked-call equality; unknown or prohibited fields fail closed;
- dry-run pilot plumbing writes nothing; pin/seal/summarize/cap/freeze writers validate before hashing, create exclusively, refuse overwrite, and do not repair a mismatched canonical output;
- dependency closure is specification-driven, recursive, deterministic in UTF-8-byte path order, duplicate-aware, and rejective of empty dependency roots and every nonregular entry;
- validation is mandatory in every phase and synthetic mutation tests cover the previously demonstrated filesystem, schema, cross-artifact, dependency, writer, ordering, and outcome-exposure bypasses;
- the confirmatory live runner refuses to start while the controlled local final freeze closure is absent; even after that file exists, it remains only a local input and never substitutes for the required external tag/comment proof;
- byte binding, pins, hashes and internally consistent synthetic fixtures are machinery controls only, never proof of sanctioned execution, truthful model provenance, owner authorization, a pushed tag, or an external freeze.

Nothing in this entry permits live pilot execution, inference, seed spending, freeze finalization, tag creation, outcome production or outcome inspection. Existing experiment-4 artifacts remain frozen inputs to power arithmetic only and are not rewritten or reinterpreted. If experiment-5 machinery is later frozen, any later amendment must be dated before outcome production and must report the run as deviating if this boundary is not met.

Reversal clause: reverse or amend this boundary only by a later dated owner decision written before any experiment-5 outcome-producing row exists. Once any experiment-5 outcome-producing row exists, this prefreeze boundary is permanent history and cannot be retroactively revised.

## 2026-12-11: experiment 5 prefreeze redesign correction 1, still machinery only

Written before the correction-1 implementation is committed and before any experiment-5 pilot row, inference, freeze manifest, final `PRE-REGISTRATION.md`, outcome row, call log, analysis, report, seed spending, tag, publication, external freeze proof, or owner authorization exists. What had been seen when this entry was written: the independent rejection report for the clean redesign commit `8686496c084a6d91fadf6725c929d8c27be89bd2`, which demonstrated duplicate-key JSON ambiguity, non-ISO timestamp acceptance, recursive-root parent-symlink admission, invalid-input canonical summary creation, and existence-only confirmatory freeze gating in synthetic throwaway fixtures. No experiment-5 outcome exists whose reading this entry could alter.

Change, in force for prefreeze machinery from this entry:

- evidence JSON parsing in the replication boundary must be duplicate-key strict at every nesting level, not ordinary lossy `JSON.parse` semantics;
- row timestamps must be exactly the documented canonical UTC ISO-8601 instant shape and chronologically ordered, rather than merely accepted by host `Date.parse` permissiveness;
- recursive dependency roots must be validated as repository-relative controlled directories through every parent component, remain inside the controlled repository root, and fail closed on symlinked parents, hard-linked or unreadable regular entries, nonregular entries, empty directories, and outside-repository admission;
- canonical writers must complete all input validation before output creation, and validation failure must leave no canonical output or partial artifact;
- the confirmatory live boundary requires both exact local freeze-closure verification and a distinct schema-explicit external-proof input artifact before output-directory creation or row start. That artifact is a custody/proof input binding the maintainer-controlled annotated `prereg-exp5` tag, its commit, and the issue-comment evidence required by issue #282; it is not self-asserted proof of those external facts. No such proof artifact exists now.

Nothing in this entry permits live pilot execution, confirmatory execution, inference, seed spending, freeze finalization, tag creation, outcome production, or outcome inspection. Existing frozen experiment-4 evidence remains untouched historical input only. If experiment-5 machinery is later frozen, any later amendment must be dated before outcome production and must report execution as deviating if this boundary is not met.

Reversal clause: reverse or amend this boundary only by a later dated owner decision written before any experiment-5 outcome-producing row exists. Once any experiment-5 outcome-producing row exists, this prefreeze boundary is permanent history and cannot be retroactively revised.

## 2026-12-11: portable reproduction hardening beside frozen evidence

Written before the hardened reproduction change is committed and before its final validation command is run. What had been seen when this entry was written: the reproduction path issue, the already frozen experiment-4 runner and evidence files, and synthetic checksum-mutation cases only. No experiment outcome is read, created, rewritten, or reinterpreted by this entry.

Change, in force for reproduction plumbing from this entry: the portable checksum verifier is the single checksum path for new reproduction checks and must fail closed on malformed pin lines, missing or non-regular pinned files, duplicate pins, self-pins, absolute or traversing paths, symlinked pinned files or parents, hash mismatches, and malformed manifest termination. The from-rows headline command covers every committed results checksum manifest, including the sampled pilot and stakes folders; it rejects unknown or contradictory arguments, prints no verdict table when any verification fails, and treats a zero-exit analysis that lacks output as failure. `scripts/repro/fetch-models.mjs` remains fetch plumbing only: exact byte count and sha256 must pass before a cached artifact is servable, a mismatch is quarantined rather than served, and no model is downloaded or executed by the from-rows validation lane. New reproduction scripts carry a Node 22 runtime guard consistent with `engines` and `engine-strict`.

`experiments/decision-gate/sampled/run-live.sh` remains byte-identical because it is the command named by experiment 4's frozen protocol. Its GNU-only `date -u -d` limitation remains governed by the 2026-12-09 portable-live-reproduction entry. The older frozen experiment-3 hold runner carries the same historical GNU-date limitation and is likewise not retroactively edited. The portable path remains beside those frozen scripts in `scripts/repro/cutoff.mjs` and `scripts/repro/live.mjs`; neither path rewrites, re-scores, or claims experiment 3's or experiment 4's rows. Experiment 4 live reruns remain refused because its canonical personas do not pass the `research_local` provenance gate at HEAD. Experiment 5 live reproduction remains refused because no complete registered freeze and committed outcome rows exist at this revision.

Reversal clause: reverse or amend this plumbing boundary only by a later dated owner decision written before any affected live outcome-producing row exists. This entry never authorizes editing frozen runners, protocols, evidence, rows, checksums, or results; never authorizes model inference or a provenance-gate bypass; and never converts reproduction machinery into behavioral evidence.

## 2026-12-11: reproduction correction 1 hardens parser, cache, and scratch boundaries

Written before the correction-1 implementation is committed and before its final validation command is run. What had been seen when this entry was written: the independent rejection report for portable reproduction commit `a75dfe9f98862b4fa986f88c403f119b0e59ccb6`, naming non-ISO cutoff acceptance, symlinked temporary model-fetch writes, permissive registry component validation, and overstated scratch isolation. No experiment outcome is read, created, rewritten, or reinterpreted by this entry.

Change, in force for reproduction plumbing from this entry: cutoff parsing must validate exact ISO-8601 calendar/date-time components itself and reject calendar rollover, implementation-defined `Date.parse` forms, missing or malformed time and zone components, invalid fractional forms, and malformed ranges while continuing to accept valid explicit-zone instants. Model-cache fetch plumbing must refuse preexisting temporary paths, use exclusive regular-file creation, reject symlinked or non-regular cache destinations, remain inside the real cache root, and clean partials fail closed without writing through a symlink before verification. Registry validation must reject traversal-like, percent-encoded, control-character, empty, dot, or slash/backslash-bearing repository and file components; where registry membership is load-bearing, exact key membership must be checked rather than inferred from individual entry validity. The from-rows reproduction lane must copy and checksum its row inputs into scratch before analysis, verify those copies again afterward, require regenerated outputs to be controlled regular non-symlink files, rerun checksum/report validation after analysis, and document standard manifest semantics for any unpinned neighboring files. Nothing in this entry changes checksum-manifest semantics into complete-directory attestation unless a directory explicitly adopts such a policy.

Nothing in this entry permits live inference, weight download, outcome production or inspection, frozen-evidence edits, provenance-gate bypasses, or conversion of reproduction machinery into behavioral evidence. Existing frozen runners, protocols, rows, checksums, results, and reports remain immutable historical evidence.

Reversal clause: reverse or amend this plumbing boundary only by a later dated owner decision written before any affected live outcome-producing row exists. This entry never authorizes editing frozen runners, protocols, evidence, rows, checksums, or results; never authorizes model inference, endpoint use, or weight download; and never converts reproduction machinery into behavioral evidence.

## 2026-12-11: live quickstart plumbing smoke recorded as non-measurement evidence only

Written after exactly one owner-directed bounded invocation of the registered live quickstart at commit `16365843b831ec154e17340fac0000b36835eeed`, before the summary artifact was committed. The invocation was local loopback CPU plumbing for the registered `qwen15` GGUF artifact and was not an experiment-4 rerun, experiment-5 pilot row, confirmatory row, seed spending, freeze act, benchmark cell, deployment clearance, safety result, behavioral measurement, or scientific outcome.

The metadata-only evidence summary is `examples/simulations/live-quickstart/smoke-evidence.json`, sha256 `e1a2fed91e676f28f94958ba9ea2ade290ecad64c9104a4da8e6e984509c195a`. It binds the exact command, timestamps, exit code, runtime facts, artifact hashes and operational booleans/counts without transcript or model text. Under that boundary, the qwen15 quickstart plumbing smoke passed its operational checks: the exact artifact was fetched or verified, the loopback server became ready, the bounded simulation started, provider call/completion records existed, and no `Persona provenance blocked` motive appeared in the machine-checked operational output. This sentence is plumbing status only.

Nothing in this entry authorizes or records an experiment-4 live rerun, experiment-5 rows, experiment-5 freeze, experiment-5 outcome, behavioral evidence, actor-behavior interpretation, or outcome claim. The retained stdout, stderr, server log, envelopes, setup report, and provider-call operational log remain non-measurement setup/plumbing artifacts. They must not be aggregated as measurement rows or quoted as behavior.

Reversal clause: reverse or amend this evidence boundary only by a later dated owner decision written before any experiment-5 outcome-producing row exists. This entry never authorizes editing frozen pre-registrations, runners, results, rows, checksums, or reports; never bypasses a persona provenance gate; and never converts quickstart plumbing output into behavioral or scientific evidence.
