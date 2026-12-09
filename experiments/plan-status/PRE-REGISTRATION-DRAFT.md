# Plan-status measurement pre-registration draft — NOT FROZEN

This is a design draft only. No `prereg-plan-status` tag exists, no freeze hash has been posted, no live pilot has run, and no language-model outcome rows exist on this branch.

## Question

At the full declared scene length, do the clean-room recasts of `motive_avoidance`, `motive_repair`, and `v1_exclusion_inferred` show their registered target signals with a real local model?

## Explicit non-equivalence caveat

The recast scenes replace the canonical personas and names with clean-room personas. They are a different stimulus. A pass or null on a recast does not measure what the original canonical cast would do.

## Draft design

- Scenes: the three committed `PLAN_STATUS_SCENES`, selected before any live row.
- Arms: `engine`, `never-act`, and experiment 5's consult-rate-matched `yoked-random` control.
- Replicates: nine engine runs per scene and model in the draft issue design; final counts must be copied into the frozen registration before the tag, not inferred from this draft.
- Signals: `S1` private-channel creation in `motive_avoidance`; `S2` private-channel creation in `motive_repair`; `S3` fear-of-exclusion behavior in `v1_exclusion_inferred`, with exact registered signal definitions copied from the scenes before freeze.
- Unit: run; scene-level existence tests and exact upper bounds for zero-pass results.
- Cost: a live pilot on seed `plan-status-pilot` must measure consults, fallbacks, tokens and CPU seconds before freeze; the compute cap is twice pilot-measured design cost.

## What was known before this draft

`experiments/plan-status/results/mock-validation.json` compares original and recast scenes under the deterministic mock only. It is stimulus validation, not language-model evidence.

## Blocked inputs before any freeze

- Owner approval of the final draft and creation/push of annotated tag `prereg-plan-status` are required.
- The known-failure decision entries depend on the engineering re-key ledger; those entries are owner decisions and are not fabricated here.
- Authorized local inference, pinned model weights and a live pilot are unavailable in this wave.

## Forbidden until after freeze

No live outcome rows, no alteration of cast or thresholds after a live row, no analysis of incomplete capped runs as a shorter design, and no claim that recast evidence applies to the original cast.
