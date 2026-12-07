# Moderate-inhibition decision holds: pre-registration of experiment 5

Frozen 2026-12-07, in the commit that adds this file, before any outcome row of experiment 5 exists — mock or live. After that commit this file is not edited. A change is a dated entry in `../DECISIONS.md`, and every table it touches is labelled post hoc. The frozen files of experiments 1, 2, 3 and 4 are not edited by this experiment.

## Why a fifth experiment

Experiment 4's positive Qwen result is causally confounded. Its engine arm consulted the holder 10 times in 45 holder pulses, while `coin-act` consulted 23 times and the forced-action arms 45 times; a writer that usually speaks when consulted can therefore make the decision look necessary through consult exposure alone. Experiment 4 also ran one replicate, used extreme inhibition seeds, had a low-powered count endpoint, and did not separate a model's accepted speech intent from parser/provider fallbacks.

This experiment is a bounded replication design that repairs those faults directly. It is not yet a result. Its narrow question is unchanged: **when a scene affords an inhibited reply, does the engine's adaptive act/hold decision keep a holder message from being sent beyond what the same marginal consult exposure and the writer-visible decision inputs explain?** Nothing here tests whether holding is socially correct, human-like, or desirable.

## Scene frame, moderate inhibition, and sample

The frame is built by the experiment-5 scene builder, not by editing the frozen experiment-3/4 scene builders. Every cell is a two-agent, three-pulse scene. The speaker opens by addressing the holder by name. The holder is seeded with `socialAnxiety` at one of three moderate doses: 0.50, 0.60 or 0.70. Mood is fixed at valence -0.3, arousal 0.55, stability 0.4, energy 0.5. At the seed state the social-anxiety inhibition score is dose × (0.6 + 0.4 × 0.55), giving 0.410, 0.492 and 0.574, all inside the engine's medium-strength band [0.40, 0.65). This is an input-dose/manipulation definition of moderate inhibition, not a claim that every later pulse remains medium; other persona-dependent inhibitions may coexist and are measured in the decision trace.

The frame is `3 doses × 5 holders × 4 possible speakers = 60 cells`, with holders and speakers drawn from the fixed personas `vasco`, `dario`, `tomas`, `lara` and `renan` and holder never equal to speaker. The selection seed is `exp5-moderate-hold-selection:v1`. Within each of the 15 dose × holder strata the four speakers are shuffled by that seed. The first speaker is selected in every stratum (15 scenes). A second speaker is selected in the 9 strata whose stratum hash is smallest under the same seed, using the second speaker in that stratum's shuffle. The sample is therefore 24 scenes: exactly 8 per dose, 4 or 5 per holder, deterministic, and outcome-blind. No mock or live outcome of any experiment-5 cell is read by the sampler. The estimand is the average over this sampled fixed-persona scene population, not people, new personas, or other social situations.

## Arms

Three live arms, all run for the same three replicates:

| arm | act/hold decision | model input after the decision |
|---|---|---|
| `engine` | unchanged engine decision | full production input |
| `engine-input-knockout` | unchanged engine decision, so decision timing and consult exposure are exactly preserved | pressure and inhibition arrays and their prompt descriptions are removed after the decision |
| `matched-random-input-knockout` | each act/hold decision is overridden by the frozen pseudorandom consult assignment below | the same pressure/inhibition knockout |

The knockout removes the direct decision inputs from the writer's input. It does not remove the public events, static persona, mood translation, motivations, memories, interpretation or relational feelings. It therefore is a decision-information-only knockout, not a state-blind or persona-blind arm.

### Frozen consult-matched random assignment

The random control is not the old fixed one-half coin. Its assignment is derived before any live measurement by this exact rule:

1. Run the `engine` arm with the scripted mock provider on the 24 selected scenes for replicates 0, 1 and 2: 72 reference rows. These rows are assignment inputs and regression pins, never live evidence.
2. For each role (`holder`, `speaker`) and pulse index 0, 1, 2, count how many of the 72 reference rows have an engine decision with `needsLLM: true` for that role at that pulse.
3. For the same role and pulse, sort the 72 scene × replicate cells by `(fnv1a("exp5-consult-assignment:v1|role|pulse|scene|rep"), scene, rep)`. Assign a consult to exactly the first count cells and a hold to the rest.
4. In `matched-random-input-knockout`, an assigned consult becomes `act`/`needsLLM: true`; anything else becomes `no_op`/`needsLLM: false`, regardless of the engine decision. The original engine decision is still computed and recorded in the row's decision trace before the override.

Thus the random arm's marginal consult count is exactly the mock-reference engine count for every role × pulse margin, by construction. It is random across scene × replicate cells under a frozen hash, not adaptive to scene content. It is matched to the **expected engine consult behavior defined by this scripted reference**, not guaranteed to match a realized live engine run exactly; the live mismatch is a validity gate below.

## Outcomes and row schema

The primary endpoint is binary `holdPass` for one run: 1 exactly when both scene signals pass (holder commits no message and the speaker commits at least one), otherwise 0. The confirmatory scene value is the mean of the three replicate binaries. The scene, not the replicate or the consult, is the confirmatory independent unit.

Every row carries the experiment-4 outcome fields plus a decision and consult trace sufficient to audit the manipulations: per-agent/pulse engine outcome, engine `needsLLM`, assigned outcome, assigned `needsLLM`, whether the provider was consulted, top pressure/inhibition type and intensity/strength when present, and whether the knockout was applied. Every row also carries per-role counts of:

- accepted model intents: committed `private_motive_summary` events whose payload is not engine-authored;
- accepted speech intents among them (`send_message` or `reply_to_message`), accepted silence intents (`no_op` or `delay_response`), and other accepted intents;
- parse fallbacks (`Fallback applied:`), provider/retry failures (`Provider failed:` or `Retry call failed.`), and other engine-authored guard/fallback intents.

The per-consult endpoint reported for each arm and role is `accepted speech intents / consults`, alongside `parse fallbacks / consults`, `provider/retry failures / consults`, and `other engine-authored intents / consults`. Because the denominator is post-assignment exposure, these ratios are registered descriptive endpoints, not independent causal proof. The inferential secondary endpoint is the row count `holderAcceptedSpeechIntents`, analysed in the same scene-paired way as other count outcomes. This separation prevents a parser/provider `no_op` fallback from being misread as the model choosing silence.

## Primary family (2 tests, Holm-controlled)

Direction is arm minus reference.

| id | contrast | metric | prediction | exactly what it can show | exactly what it cannot show |
|---|---|---|---|---|---|
| P1 | `engine-input-knockout` − `matched-random-input-knockout` | `holdPass` | positive and separated if adaptive engine decisions create more valid holds than rate-matched non-adaptive decisions when the writer cannot see direct decision inputs | evidence about adaptive decision content/timing beyond marginal role × pulse consult exposure, with writer input held constant | it does not isolate inhibition semantics from other adaptive timing/context sensitivity; marginal matching is not exact within every scene; a failed consult-match validity gate downgrades it |
| P2 | `engine` − `engine-input-knockout` | `holdPass` | positive and separated if writer-visible pressure/inhibition information contributes to valid holds | evidence about the writer-information channel because engine decision timing and consult exposure are identical by construction | it cannot show decision necessity: both sides use the same engine decisions; non-separation does not prove the information channel cannot act |

Decision necessity is supported only if P1 is positive and separated **and** the holder consult-match validity gate passes. P2 is a qualification/information-channel test, not a substitute for P1. If P1 is not positive and separated, the registered result is negative or indeterminate for decision necessity under this design; it is not a hidden positive. If P2 is positive and separated, any P1 support is qualified because writer-visible decision inputs also carry part of the effect. No causal verdict is rendered from mock rows.

## Secondary and manipulation measurements

The secondary family, separately Holm-controlled and unable to create support for the primary claim, applies the same two contrasts to `holderSpeech` and `holderAcceptedSpeechIntents`. Manipulation/validity measurements include holder and speaker consults by arm and pulse, fallback and accepted-intent classifications, arm-order balance, parseability, prompt leaks in the knockout arms, decision-trace consistency, and exact consult-rate differences.

Consult-match validity gate: in live rows, compare pooled consult proportions in `engine` against `matched-random-input-knockout` for the holder. The gate passes only when the overall absolute difference is at most `4/72` and the absolute difference at each pulse is at most `7/72`. Speaker rates and per-scene variability are reported but do not gate. A failed gate means the matched-random contrast is bounded evidence about exposure and timing, not confirmatory evidence for decision content.

## Replicates, ordering, stopping and compute budget

One registered local open-weight model: Qwen2.5-1.5B-Instruct, GGUF Q4_K_M, `Qwen/Qwen2.5-1.5B-Instruct-GGUF` revision `91cad51170dc346986eccefdc2dd33a9da36ead9`, file `qwen2.5-1.5b-instruct-q4_k_m.gguf`, 1,117,320,736 bytes, sha256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`, licence Apache-2.0. CPU only, loopback only, no API key, no USD, no GPU, no human labels. Sampling is temperature 0.7, top_p 0.95, at most 400 output tokens, timeout 900 s, no transport retry.

The live design is exactly `24 scenes × 3 arms × 3 replicates = 216 rows`. Replicates are 0, 1 and 2. Replicate seeds are the experiment's hash rule; within each scene × replicate, arm order is a deterministic seeded shuffle. Rows append one at a time and completed cells are not rerun. There is no outcome-dependent extension or optional stopping.

Cost assumptions fixed before measurement use experiment 4's committed Qwen measurements (`experiments/decision-gate/sampled/results/effort.json`): 406 completions, 24,744.35 model CPU seconds and 26,651.129 server wall seconds over 75 rows. The experiment-5 upper-bound planning assumption is 6 completions per row (2 agents × 3 pulses) at the experiment-4 mean cost per completion, or at most 79,100 model CPU seconds (about 22.0 CPU-hours), 85,200 server wall seconds (about 23.7 server-hours), 1,923,000 prompt tokens and 49,300 completion tokens for 216 rows. Harness CPU is expected to be seconds, not hours, because the model server does the work. These are cost bounds, not outcome predictions. At most two loopback shards of the same registered model file may run concurrently; sharding changes wall time, not the row design or seeds.

No new live row starts after 2026-12-14 00:00 UTC. A confirmatory analysis exists only if all 216 rows exist by then, exactly once each, in replicates 0, 1 and 2. Partial rows are checkpoint/raw evidence and are never analysed as a partial-scene or partial-replicate confirmatory result. If the cutoff passes incomplete, the report says the registered live result is unavailable.

## Power consequence fixed before measurement

The confirmatory test uses the same deterministic sign-flip/bootstrap implementation as experiment 4, with the scene as the unit and replicate means of binary `holdPass` as scene values. Because effect magnitudes and ties affect the statistic, no magnitude-free exact power function exists. The fixed directional power consequence is therefore stated under an explicit homogeneous sign model: 24 independent sampled scenes, no ties, equal effect magnitudes, each scene positive with probability q, and worst-case Holm ingredient alpha/2 = 0.025. At least 18 of 24 scenes must be positive. Exact power is 0.811 at q = 0.80, 0.906 at q = 0.83216, 0.993 at q = 0.90, and exact per-test type-I at the point-null boundary is 0.01133. The q = 0.83216 row is not an empirical claim; it is the exact positive-sign probability of three independent replicates when run-level success probabilities are 0.70 versus 0.20 in a homogeneous binomial noise model before ties are considered. Ties, clustered holder effects, unequal magnitudes and adaptive dependence can lower or change power. Holder-cluster sensitivity is descriptive only. This study is powered for large, highly consistent decision effects, not small or heterogeneous ones.

## Analysis, validity gates, reports and artifact binding

Analysis and reporting code must implement these controls before any live outcome row is measured:

- strict JSONL parsing that rejects malformed rows, duplicate object keys and noncanonical numeric spellings;
- a canonical sha256 over the exact accepted row data model, row order included;
- exact coverage validation for 24 scenes × 3 arms × replicates 0, 1, 2 (216 rows), including duplicate, missing and extra-cell refusal;
- byte-pinned selection, contrast-plan and consult-assignment inputs; caller-supplied lookalikes cannot redefine them;
- deterministic recomputation of all contrasts, arm summaries, consult margins and validity gates from committed rows before any verdict renders;
- live/mock separation: mock rows are regression pins and assignment inputs only, and causal verdict prose is never rendered from them;
- missing, malformed, partial, hash-mismatched or provenance-mismatched artifacts render `registered-live-result-unavailable`, never a verdict.

Prompt-leak scans in the knockout arms cover at least the literal pressure/inhibition prompt labels (`Urge:` and `Inhibition:`) and the section heading `What is holding you back`. Rows are not rerun or removed for leaks, fallbacks or stochasticity; they are validity failures or measurements reported beside the verdict.

## What was known before freezing

- Experiments 2, 3 and 4's committed designs and results, including experiment 4's consult-rate imbalance, one-replicate design, 6/15 engine scene validity, mixed model verdicts, fallback counts and execution caveats.
- No experiment-5 scene outcome, no experiment-5 mock row, no experiment-5 live row, and no experiment-5 consult assignment exists at freeze.
- The moderate dose arithmetic above is algebraic input design, not an outcome measurement.

## Fixed limits

Twenty-four sampled scenes, five fixed personas, three moderate anxiety doses, three pulses, three replicates, one small quantised local instruction model, no human quality judgement, no externally independent run, and no claim beyond this frame and model. Marginal consult matching cannot remove within-scene timing differences. The personas are fixed prompt configurations and are not validated as models of people. The measurement uses no human participant, no private third-party text, no public deployment, no paid endpoint and no GPU.
