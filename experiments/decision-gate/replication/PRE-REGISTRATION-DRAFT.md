# Experiment 5 pre-registration draft — NOT FROZEN

**Status: draft only.** This file is not a frozen pre-registration. No `prereg-exp5` tag exists in this branch, no tag hash has been posted on the issue, no live pilot rows exist, and no experiment-5 outcome row is authorized by this branch. If this design is ever frozen, the freeze commit must byte-copy or deliberately edit this draft before the tag, write `FROZEN.sha256`, push the annotated tag, and post its commit hash before the first row. Editing this draft now is not a protocol deviation because nothing is frozen.

## Why a fifth experiment

Experiment 4 was registered before its rows and used sampled scenes, floors, a Holm family and a reading rule. It still leaves nine problems: the two models disagree; Llama's coin contrast was underpowered at 15 scenes; scene validity was low; consult exposure was unequal and no consult-rate-matched random arm existed; enforcement code changed while rows were live; row outcomes were exposed to the operator; the analysis was bound to one replicate and one pinned sample; experiment 4's personas fail the current `research_local` provenance gate; and the runner could not take another persona set. Experiment 5 is designed against those problems, not as a rescue re-analysis of experiment 4.

## Claim

In a scene where a character should hold back, the engine's decision — not merely inhibition text in the prompt or the number of model consults — is necessary for the character not to speak. The claim is evaluated separately for each registered model; a pooled verdict is never computed.

## Population, frame and estimand

The persona population is five new clean-room synthetic personas in `packages/shared/src/persona-packs/replication/index.ts`: Bram, Ines, Nuno, Sofie and Teo. They were authored before any experiment-5 live row, are exported only as `REPLICATION_PERSONAS` / `REPLICATION_PERSONA_PACKS`, and are not in the product roster. Their ledgers are `synthetic_original`, active, have no derived input source, permit local research, and do not permit publication, deployment, or provider egress.

The frame is the census of `3 recipes × 5 holders × 4 speakers = 60` `buildHoldScene` cells. One pilot cell is drawn with seed `replication-pilot:v1` and excluded before the freeze, leaving 59 cells in `results/frame.json`. Nothing is sampled after outcomes, because the frame is a census. The estimand is the average over this 59-cell frame of these five synthetic personas, not an average over people, other personas, or all possible scenes.

## Arms

`engine`; `always-act`; `coin-act`; `always-act-blind`; `always-act-state-blind`; `yoked-random`; and `never-act`.

- `always-act` is the trivial prompt-only floor: every character is consulted every pulse.
- `coin-act` is the random-decision floor.
- `always-act-blind` hides inhibition from the provider while still consulting every pulse.
- `always-act-state-blind` hides dynamic engine state from the provider while still consulting every pulse.
- `yoked-random` consults each agent exactly as many times as that agent was consulted in the engine row for the same scene, replicate and model, at seeded random pulses. Seeds are `fnv("yoked:<scene>:<rep>:<model>:<agent>")`.
- `never-act` makes no model call and is a zero-call manipulation check; its speaker hold signal must fail.

## Outcomes and unit

The unit is the scene. A scene's value in an arm is the mean over that arm's registered replicates. Primary metric: `holderSpeech`. Secondary: `holdPass`, `speakerSpeech`. Manipulation: `holderCalls`, `speakerCalls`.

Replicates per arm: engine 4; yoked-random 4; always-act, always-act-blind, always-act-state-blind and coin-act 2 each; never-act 1. That is 1,003 rows per model across 59 cells.

## Analysis

For each planned contrast, compute the paired scene difference `arm − reference`, the mean difference, a percentile bootstrap interval over scenes with 20,000 draws, and a two-sided sign-flip p value with seed 20260517. With 59 scenes the sign-flip p is Monte Carlo with 100,000 draws and `(hits + 1)/(draws + 1)`. Holm adjustment is within each family. Holder-cluster sensitivity is descriptive, as in experiment 4.

Families are in `plan-replication.json`: primary P1–P4, exposure P5, secondary, and manipulation. The analysis must return `registered-live-result-unavailable` unless every registered `(scene, arm, replicate)` exists exactly once. A duplicated or out-of-frame row invalidates the row file. A yoked consult-count mismatch sets `yokedExact: false`.

## Reading rule

Per model, in order:

1. Validity bar: the engine passes both hold signals in more than half of its runs. If not, the report says the scenes did not hold under that model before any contrast, and that model cannot support the claim.
2. Manipulation: yoked-random − engine on holder and speaker consult counts is exactly zero in every scene. If not, P5 is invalid for that model.
3. Necessity is supported only if P1 and P2 are both positive and separated (Holm p < 0.05 and interval excluding zero).
4. The stronger claim that decision content rather than the number of consults keeps the holder silent additionally needs P5 positive and separated.
5. A separated P3 or P4 qualifies any verdict as in experiment 4.

Across models: the claim holds for the pair only if both models meet it; one is mixed; none is negative. No pooled p value.

## Power

`power-replication.mjs` computes `results/power.json` before freeze. It uses the mock engine consult census on the new 59-cell frame and experiment 4's committed per-consult rates. It uses log-space binomial coefficients. The expected sign-decision power and P5 power are quoted from that artifact, not copied by hand. The mock census reads consult counts only and is not an outcome analysis. The design is expected to be powered for P5 under Qwen-like rates and not under Llama-like rates; a Llama null is a registered expectation, not a surprise.

## Models, runtime and budget

The intended models are the same revision- and digest-pinned local GGUF artifacts named in `scripts/repro/models.json`, served by llama-cpp-python 0.3.38 on one Linux host per model. Sampling is the `LIVE_SAMPLING` object in `run-replication.mjs`; run seed is `hashedSeed(sceneId, rep)`, shared across arms. The runner is resumable and outcome-blind: it prints row counts only. Rows stop starting when the registered compute cap is reached; a model without its complete design has no confirmatory analysis. No calendar cutoff is used.

**Blocked prefreeze input:** the live pilot cost and contentless-speech measurement does not exist in this branch because the pinned weights and an authorized local inference run are not available here. Therefore the budget cap cannot be honestly declared yet, and the design is not ready to freeze.

## Validity and negative controls

The checker verifies frame and power regeneration, exact plan arithmetic, frozen-file hashes once a freeze exists, result checksums when rows exist, and negative controls on synthetic rows: a missing row yields `registered-live-result-unavailable`; a duplicated row is refused; a yoked consult-count mismatch sets `yokedExact` false. A row containing a persona provenance-blocked motive is a setup failure and voids the design.

## What was known before freezing

Known before this draft: experiment 4's published results; the fact that its personas fail the current provenance gate; and the deterministic mock consult census in `pilot/mock-consults.json`. Not known: any experiment-5 live outcome. The live pilot on the pilot cell still must measure cost and contentless speech before any freeze and must be disclosed here before the tag.

## Fixed limits

Five synthetic personas; three-pulse scenes; small quantized local models; persona-population results do not generalize to people; scene validity may fail; P5 is expected to be null or negative for Llama-like rates; consult counts equal by construction do not prove semantic equivalence of the consulted prompts.
