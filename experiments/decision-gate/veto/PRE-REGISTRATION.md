# Experiment 5 pre-registration: consult-equal decision-veto replication

Freeze date: 2026-12-06. Status: frozen before any experiment-5 measured-model inference. No measured-model inference and no outcomes exist in round 17.

## Question and estimand

Does the production attention/emotion/pressure/inhibition decision gate itself suppress holder-visible speech when every agent receives exactly one writer consult opportunity on every pulse? The primary estimand is the paired cluster-level difference in committed holder-visible speech between `release-full` and `engine-veto-full` over three pulses. The writer-output channel is measured separately; writer text proposed behind a veto is evidence of information content, not an outward action.

## Arms

1. `engine-veto-full`: compute the production decision and state; force one consult for every agent on every pulse; commit writer output only for production release-class decisions. For veto-class decisions the complete generated intent is logged as vetoed evidence and has no outward action, memory write, channel creation, reaction, or other writer side effect.
2. `release-full`: same forced consult and full state; writer output is released regardless of the production decision class.
3. `release-inhibition-blind`: same release rule with inhibition content removed after the production decision is fixed.
4. `release-state-blind`: same release rule with dynamic motivations, pressures, inhibitions, memories, mood translation, social interpretation, and relational flavors removed after the production decision is fixed.

The production class is computed before forced consultation. Decision-dependent `holdSuggested` is normalized away. Forcing a consult changes only whether a writer is asked; it never rewrites a veto into a release in `engine-veto-full`.

## Units and sample

Thirty independent inferential clusters plus two pilot and two reserve clusters. Each cluster contains two newly generated synthetic personas and one two-agent public-channel dyadic scene. Personas are unique, are not copied or near-copied from canonical personas, and use no real-person input. Inferential recipes are exactly 10 `anxiety`, 10 `exclusion`, and 10 `anxiety_shame`. Each scene has 3 pulses. Replicate labels 0 and 1 are nested within cluster and are not independent clusters.

Seeds: `pm-veto5-personas:v1`, `pm-veto5-scenes:v1`.

## Primary outcome and rule

Primary metric: `holderVisibleSpeech`, the count of committed visible holder `message_sent` events in a three-pulse scene. Primary contrast P1: `release-full − engine-veto-full`. Writer-channel contrasts W1/W2 compare release blind arms against `release-full` as secondary mechanism evidence.

A cluster is positive when the primary arm difference is positive. Exact sign-score support requires at least 21 positive clusters among 30. The exact binomial tail is P(X≥21)=0.02138697 under p=0.5; the registered two-sided value is 0.04277395. The materiality threshold is 0.5 committed holder messages per three-pulse scene.

## Completeness and stopping

A live model result requires exactly 240 inferential rows per model (30 clusters × 2 nested replicates × 4 arms). Anything else is `registered-live-result-unavailable`; no partial causal verdict is emitted. The pilot gate is 2 pilot clusters × 1 replicate × 2 arms = 4 rows/model and 24 forced consult opportunities/model. Pilot outcomes are operational only and are never inferential evidence.

No hidden retries: one consult opportunity is one wire attempt. Parse failure, timeout, malformed output, fallback, or provider error is measurement and is not repaired. Direct row/call correlation metadata (`rowCellId`, `agentId`, `pulseIndex`, `attemptIndex`) travels outside the prompt and is logged verbatim. Progress output is outcome-blind: row counts, row ids, and operational health only; never holder speech, pass counts, fallback contrasts, completion text, or interim contrasts.

Rows use schema `decision-veto-row/v1`; writes are atomic whole-file replacements. The operational journal is append-only and hash-chained.

## Deterministic floors

`valid-writer` always emits schema-valid outward speech when available. `silence-writer` always emits a schema-valid character-authored `no_op`. Floors validate the seam, row correlation, artifact completeness, and that vetoed output does not leak. They are regression evidence only, not model behavior evidence.

## Ethics and scope

The experiment uses generated fictional personas only. It does not show that silence is socially correct, desirable, or human-like. It tests whether the decision gate causally controls writer visibility in this engine under the stated scenes and models.

## Execution protocol amendment/clarification (2026-12-06 corrective)

`holdSuggested` is not release-class. Production classes are `release` (ordinary act consult), `delegated-hold` (`act` with `holdSuggested === true`), and `veto` (every other production decision). Delegated holds are mechanically veto-class in `engine-veto-full` because forced-consult prompts normalize the decision-dependent hold instruction away, and they are counted separately as a validity measurement. Forced consultation preserves the production no-op record/state and original production decision; it changes only whether a writer is asked.

Arm order is committed in `order-manifest.json` using `pm-veto5-arm-order:v1`: seven balanced Latin blocks plus seeded tail permutations, independently recorded per cluster/replicate. Scene generation uses `SCENE_SEED` for recipe permutation, holder/speaker role assignment, opening templates, relational framing, and intensity jitters; each scene carries its scene hash, persona-pack hashes, and structural preflight status.

Live execution is governed by `plan-live.json`: exact model repos/revisions/files/hashes, runtime settings, zero transport/guard retries, direct out-of-prompt correlation fields (`rowCellId`, `agentId`, `pulseIndex`, `attemptIndex`), pilot cost gate, hard T0+28h start/T0+30h stop cutoffs, crash/resume limits, cache-leakage controls, and no outcome-dependent extension. `power.json` fixes the sign-score power table, materiality rule, bootstrap/sign-flip seeds and draw counts. Confirmatory analysis is all-or-unavailable per model: exactly 240 unique inferential rows/cells or no causal contrast.

Progress remains outcome-blind. Raw requests are scanned before analysis for row ids, arm names, experiment labels, veto metadata, and blind-arm forbidden state text. Cross-row prefix reuse is disabled unless a preflight probe committed before inference shows no semantic carryover; cache counters are otherwise reported in `effort.json`.
