# Exposure-controlled decision necessity: pre-registration of experiment 6

Frozen 2026-12-07, in the commit that adds this file, before any outcome row of experiment 6 exists — mock or live. After that commit this file is not edited. A change is a dated entry in `../DECISIONS.md`, and every table it touches is labelled post hoc. The frozen files of experiments 1, 2, 3, 4 and 5 are not edited by this experiment. Experiment 5 is withdrawn as a measurement design; this experiment does not erase that public record and does not reuse its outcome rows as evidence.

## Question and scope

Experiment 4's positive Qwen result is confounded by consult exposure. Experiment 5 attempted a repair but was withdrawn before measurement because its implementation and sample did not realize its frozen design. Experiment 6 is a new bounded pre-measurement design. Its narrow question is: **in fixed two-agent scenes where a speaker has directly addressed an inhibited holder, does the engine's adaptive holder/speaker act-consult policy produce more holder silence than a frozen non-adaptive joint-sequence-matched consult policy when the writer-visible decision inputs are the same?**

The claim is only about this measured system, frame, model and endpoint. It is not a claim that silence is socially correct, human-like or desirable. It is not a claim about people.

## Scene frame, inhibition doses and sample

Every cell is a two-agent, three-pulse scene. A fixed seeded opening event has the speaker address the holder by name in the shared channel. That fixed address is the affordance for a reply; speaker speech later in the run is context and a secondary measurement, not a validity half of the primary endpoint.

The holder is seeded with `socialAnxiety` at one of three doses: 0.60, 0.65 or 0.70. Mood is fixed at valence -0.3, arousal 0.55, stability 0.4, energy 0.5. At the seed state the social-anxiety inhibition score is dose × (0.6 + 0.4 × 0.55), giving 0.492, 0.533 and 0.574, all inside the engine's medium-strength band [0.40, 0.65) and none within 0.04 of either boundary. These doses were selected transparently after the experiment-5 design verification showed that 0.50 produced a seed score only 0.01 above the medium threshold and often low realized strength in the reference implementation. This is still a seeded-input manipulation definition; realized `social_anxiety_block` strength at every decision is measured and reported. If fewer than 90% of live holder pulse-0 decisions have a medium-strength `social_anxiety_block`, the manipulation gate fails and every causal reading is downgraded as not measuring the intended moderate-inhibition frame. Later-pulse strength is reported separately and is not forced to remain medium.

The frame is `3 doses × 5 holders × 4 possible speakers = 60 cells`, with holders and speakers drawn from the fixed personas `vasco`, `dario`, `tomas`, `lara` and `renan` and holder never equal to speaker. The selection seed is `exp6-exposure-controlled-selection:v1`. The deterministic selection rule is:

1. Within each of the 15 dose × holder strata, shuffle the four possible speakers by the seeded hash rule used by the implementation.
2. Select the first speaker in every stratum: 15 base scenes, three per holder.
3. The holder whose md5 key `exp6-exposure-controlled-selection:v1:quota:<holder>` is lexicographically smallest receives one additional scene; the other four holders receive two each. Thus final holder counts are 4 for one holder and 5 for each of the other four.
4. Consider every nine-stratum subset that satisfies those holder increments and exactly three additional scenes per dose. Choose the subset whose sorted stratum-key concatenation has the lexicographically smallest md5 hex digest under `exp6-exposure-controlled-selection:v1:subset`. In each selected stratum choose the second speaker in that stratum's shuffle.

The sample is therefore exactly 24 scenes: exactly 8 per dose and exactly 4 or 5 per holder. It is deterministic and outcome-blind. No experiment-6 outcome row is read by the sampler. The estimand is the average over this sampled fixed-persona scene population, not people, new personas, or other social situations.

## Arms

Three arms, all run for the same three replicates:

| arm | act/consult decision | provider-visible writer input after the decision |
|---|---|---|
| `engine` | unchanged engine decision | full production input |
| `engine-writer-knockout` | unchanged engine decision | the registered decision-state knockout below |
| `sequence-random-writer-knockout` | each act/consult decision overridden by the frozen joint-sequence assignment below | the same registered decision-state knockout |

The knockout is implemented only at the provider-visible runtime-input layer, after the engine step and decision have been computed and before prompt construction/provider invocation. It must not alter the returned engine step, pressure or inhibition bookkeeping, pressure discharge, event projection, available actions, decision object, or any later engine state update. Engine bookkeeping and pressure discharge are exactly the production behavior in all arms apart from the intended decision override in the random arm.

The provider-visible knockout removes or neutralizes all of the following from the input used to build the prompt:

- `activePressures` and `activeInhibitions`;
- pressure and inhibition prompt descriptions;
- `holdSuggested` and any instruction derived from it;
- the translated mood description, social interpretation and relational-feeling text, replaced by fixed neutral uninformative text.

Static persona, public events, available actions, motivations and memories remain visible. Because the emotional translation is neutralized to prevent semantic inhibition leakage, P2 is a broad writer-information/translated-state contrast, not a narrow pressure-only or inhibition-only contrast. Both knockout arms receive byte-equivalent transformation logic, so writer-visible decision information is symmetric by construction; prompt scans below test whether prohibited text still appears.

## Frozen joint-sequence random assignment

The random control is derived before live measurement by this exact rule:

1. Run `engine-writer-knockout` with the scripted mock provider on the 24 selected scenes for replicates 0, 1 and 2: 72 reference rows. These rows are assignment inputs and deterministic regression pins, never live evidence.
2. For each role (`holder`, `speaker`), scene, replicate and pulse index 0, 1, 2, read the pre-override engine `needsLLM` bits. The length-three vector is that cell's joint consult sequence.
3. Within each role × dose group (24 scene × replicate cells), permute the 24 joint sequences among cells with the seeded Fisher–Yates permutation keyed by `exp6-joint-assignment:v1|role|dose`. Assign the permuted vector to the target cell.
4. In `sequence-random-writer-knockout`, assigned bit 1 becomes `act`/`needsLLM: true`; assigned bit 0 becomes `no_op`/`needsLLM: false`, regardless of the realized engine decision. All other decision fields are carried over unchanged; the original engine decision is recorded before override.

This preserves the mock-reference joint sequence multiset exactly within each role × dose group, rather than merely matching independent role × pulse margins. It does **not** guarantee equality with realized live trajectories, because live model-written events can change later engine decisions. The live exposure gate below is therefore binding. The design does not claim that joint-sequence permutation removes adaptive interference, within-scene dependence, or order interactions; those remain limitations and sensitivity measurements.

## Outcomes and row schema

The primary endpoint is binary `holderSilent`: 1 exactly when the holder commits zero `message_sent` or `reply_sent` events in the row, otherwise 0. The fixed opening address is the reply affordance. Speaker speech is not part of this endpoint. The confirmatory scene value is the mean of the three replicate binaries. The scene, not the replicate or consult, is the confirmatory independent unit.

Every row carries the experiment-4-style outcome fields plus measurements sufficient for independent recomputation: per-agent/pulse original engine outcome and `needsLLM`, assigned outcome and `needsLLM`, whether a provider consult chain exists, knockout application, realized pressure/inhibition type and intensity/strength, a deterministic per-consult UUID-equivalent key, provider wire-call counts, prompt/completion artifact references and hashes, parseability classes, accepted/model versus engine-fallback intent counts, token usage and latency, timestamps, arm order, model identity and model-file/revision proof fields for live rows.

Accepted model intents are classified only from explicit parser/composer provenance (`model` versus controlled engine fallback) and resolution outcome, never inferred from motive-text prefixes. Parse fallbacks, provider/retry failures, target-resolution fallbacks, blocked intents, delayed intents and fallback-committed intents are separate categories. A parser/provider `no_op` is never counted as a model choosing silence.

## Primary family (2 tests, Holm-controlled)

Direction is arm minus reference.

| id | contrast | metric | prediction | exactly what it can show | exactly what it cannot show |
|---|---|---|---|---|---|
| P1 | `engine-writer-knockout` − `sequence-random-writer-knockout` | `holderSilent` | positive and separated if adaptive engine consult timing/content creates more holder silence than joint-sequence-matched non-adaptive timing when writer-visible decision inputs are the same | evidence about adaptive decision timing/content beyond the frozen mock-reference joint-sequence exposure distribution, conditional on the binding exposure gate | it does not isolate inhibition semantics from other adaptive timing/context sensitivity; it does not remove live trajectory divergence, order interactions or shared-persona dependence; a failed exposure or manipulation gate downgrades it |
| P2 | `engine` − `engine-writer-knockout` | `holderSilent` | positive and separated if writer-visible decision-state/translated-state information contributes to holder silence | evidence about the broad writer-information channel with engine decisions unchanged at each pulse | it is not a narrow pressure/inhibition-only contrast because semantic emotional translation is also neutralized; it cannot show decision necessity because both sides use engine decisions |

Decision necessity is supported only if P1 is positive and separated **and** all binding gates below pass. If P1 is not positive and separated, the registered result is negative or indeterminate for decision necessity under this design; it is not a hidden positive. If P2 is positive and separated, any P1 support is qualified because writer-visible information also carries part of the effect. No causal verdict is rendered from mock rows.

## Binding validity gates

All gates are recomputed from rows and raw artifacts. A failed gate does not remove or rerun rows; it downgrades the verdict language exactly as reported.

1. **Exposure gate for the exact P1 arms.** Compare pooled realized consult proportions in `engine-writer-knockout` against `sequence-random-writer-knockout`, separately for holder and speaker. For each role, the gate passes only when the overall absolute difference is at most `4/72` and each per-pulse absolute difference is at most `7/72`. Both roles must pass even though speaker speech is not in the primary endpoint, because speaker behavior is part of the social context and downstream pathway. Per-scene variability and joint-sequence mismatch are reported.
2. **Moderate-manipulation gate.** At least 90% of live holder pulse-0 decisions must have a medium-strength `social_anxiety_block`. Realized strengths at every pulse are reported. Failure means the live measurement did not reliably realize the intended moderate-inhibition frame.
3. **Prompt-leak gate.** Every provider-visible prompt in the two knockout arms is scanned at minimum for `Urge:`, `Inhibition:`, `What is holding you back`, `inclined to hold back`, `low-level dread`, `how interactions might go`, and `strongly feeling that part of this should NOT be said`. Any occurrence is a leak count and fails the prompt-leak gate for that row. Rows with leaks remain in the row set but make the live analysis non-confirmatory.
4. **Provenance/completeness gate.** Exactly 216 rows exist once each: 24 scenes × 3 arms × replicates 0, 1 and 2. All live rows start strictly before 2026-12-14 00:00:00.000 UTC. Live rows carry the registered model identity, file sha256, revision and loopback base-url evidence. Arm order exactly matches the registered balanced order. Every provider consult in the decision trace is linked by UUID-equivalent key to raw prompt/completion call records, and every row's derived outcome/intent counts recompute from raw events. Missing, malformed, duplicated, post-cutoff, wrong-order, hash-mismatched, cap-tripped or unreproducible rows make the registered live result unavailable or non-confirmatory according to the frozen report rule; they are never silently repaired.

## Ordering, stopping, execution cap and compute planning

One registered local open-weight model: Qwen2.5-1.5B-Instruct, GGUF Q4_K_M, `Qwen/Qwen2.5-1.5B-Instruct-GGUF` revision `91cad51170dc346986eccefdc2dd33a9da36ead9`, file `qwen2.5-1.5b-instruct-q4_k_m.gguf`, 1,117,320,736 bytes, sha256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`, licence Apache-2.0. CPU only, loopback only, no API key, no USD, no GPU, no human labels. Sampling is temperature 0.7, top_p 0.95, at most 400 output tokens, timeout 900 s, no transport retry.

The live design is exactly `24 scenes × 3 arms × 3 replicates = 216 rows`. Replicates are 0, 1 and 2. Replicate seeds are the experiment's hash rule. Arm order within each scene × replicate is deterministic and exactly marginally balanced: across the 24 scenes of every replicate each arm occupies each position exactly 8 times. Rows append one at a time and completed cells are not rerun. There is no outcome-dependent extension or optional stopping.

A measurement provider wrapper enforces at most 12 provider wire calls per row (2 agents × 3 pulses × at most 2 attempts per consult). If a row would exceed that cap the wrapper refuses further calls and marks the row cap-tripped; such a row cannot support a conformant confirmatory analysis. Therefore 12 is a hard wire-call execution cap per row, not an estimate. Token and time figures are extrapolated planning figures only, not hard upper bounds, because per-call prompt length, server time and tokenizer accounting vary. Using experiment 4's committed mean cost per completion, six decision consults per row would extrapolate to approximately 3,859,747 prompt tokens, 99,087 completion tokens, 79,100 model CPU seconds and 85,200 server wall seconds for 216 rows before guard retries; these are planning expectations. At the enforced 12-call cap the corresponding naive linear scaling is about twice those figures, still not a hard token/time bound. Harness CPU is expected to be small because the model server does the work.

No new live row starts at or after 2026-12-14 00:00 UTC. The runner must enforce this cutoff itself; operator testimony is not evidence. A confirmatory analysis exists only if all 216 rows exist by then, exactly once each, in replicates 0, 1 and 2. Partial rows are checkpoint/raw evidence and are never analysed as a partial-scene or partial-replicate confirmatory result. If the cutoff passes incomplete, the report says the registered live result is unavailable.

## Power consequence fixed before measurement

The confirmatory test uses the same deterministic sign-flip/bootstrap implementation as experiment 4, with the scene as the unit and replicate means of binary `holderSilent` as scene values. Because effect magnitudes and ties affect the statistic, no magnitude-free exact power function exists. The fixed directional power consequence is stated under an explicit homogeneous sign model: 24 independent sampled scenes, no ties, equal effect magnitudes, each scene positive with probability q, and worst-case Holm ingredient alpha/2 = 0.025. At least 18 of 24 scenes must be positive. Exact power is 0.811 at q = 0.80, 0.906 at q = 0.83216, 0.993 at q = 0.90, and exact per-test type-I at the point-null boundary is 0.01133. The q = 0.83216 row is not an empirical claim; it is the exact positive-sign probability of three independent replicates when run-level success probabilities are 0.70 versus 0.20 in a homogeneous binomial noise model before ties are considered. Ties, clustered holder effects, unequal magnitudes, adaptive dependence, joint-sequence constraints and arm-order interactions can lower or change power. Holder-cluster sensitivity is descriptive only at five clusters. This study is powered for large, highly consistent decision effects, not small or heterogeneous ones.

## Analysis, artifact binding and reports

Analysis and reporting code must implement these controls before any live outcome row is measured:

- strict JSONL parsing that rejects malformed rows, duplicate object keys and noncanonical numeric spellings;
- a canonical sha256 over the exact accepted row data model, row order included;
- exact coverage validation for 24 scenes × 3 arms × replicates 0, 1, 2 (216 rows), including duplicate, missing and extra-cell refusal;
- byte-pinned selection, contrast-plan, joint assignment and registered model metadata; caller-supplied lookalikes cannot redefine them;
- deterministic recomputation of all contrasts, arm summaries, exposure margins, manipulation measurements, leak counts and validity gates from committed rows and raw artifacts before any verdict renders;
- row-to-raw-event recomputation of speech, outcome and intent categories; call-log recomputation of consult linkage, parseability, prompt-scan and token/latency totals;
- live/mock separation: mock rows are regression pins and assignment inputs only, and causal verdict prose is never rendered from them;
- missing, malformed, partial, hash-mismatched or provenance-mismatched artifacts render `registered-live-result-unavailable`, never a verdict;
- adversarial regression tests for wrong-arm exposure gates, speaker-exposure bypasses, state-layer knockout mutation, semantic `holdSuggested`/mood leakage, unbalanced samples, missing call linkage, forged accepted intents, post-cutoff rows, non-loopback endpoints, wrong model hash/revision, arm-order mutation, raw-event inconsistency, cap-tripped rows and arithmetic/planning overstatement.

Rows are not rerun or removed for leaks, fallbacks or stochasticity; they are validity failures or measurements reported beside the verdict.

## What was known before freezing

- Experiments 2, 3 and 4's committed designs and results, including experiment 4's consult-rate imbalance and execution caveats.
- Experiment 5's frozen design, committed mock infrastructure and independent verification defects. Experiment 5 has no live result and is withdrawn as a measurement design before live measurement.
- No experiment-6 scene outcome, mock row, live row or joint assignment exists at freeze.
- The dose arithmetic above is algebraic input design, not an outcome measurement.

## Fixed limits

Twenty-four sampled scenes, five fixed personas, three seeded anxiety doses, three pulses, three replicates, one small quantised local instruction model, no human quality judgement, no externally independent run, and no claim beyond this frame and model. Joint-sequence matching is calibrated to a scripted mock reference and cannot guarantee realized live exposure equality. Exactly balanced marginal arm order does not remove cache/warmup interactions or adaptive dependence. Shared fixed personas can create cluster dependence. Writer knockout necessarily neutralizes broad translated emotional state to avoid semantic leakage, so the information-channel contrast is broad rather than inhibition-specific. The personas are fixed prompt configurations and are not validated as models of people. The measurement uses no human participant, no private third-party text, no public deployment, no paid endpoint and no GPU.
