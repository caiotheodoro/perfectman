# Experiment 5 replication — prefreeze build state

Status: **prefreeze plumbing only; not evidence**.

This directory currently contains the clean-room frame/persona machinery needed before the pilot boundary:

- `select-cells.mjs` and `results/frame.json`: deterministic census-frame construction and pilot-cell exclusion. The frame artifact is an input artifact only. It was produced without running a scene and without reading mock, pilot, live, or human outcome data.
- `arms-replication.mjs` and `plan-replication.json`: prefreeze arm/plan machinery, including the consult-matched `yoked-random` arm constructor. These are design/plumbing inputs, not results.
- `check-prefreeze.mjs`: a plumbing-only boundary check that the deterministic frame regenerates and that no outcome or freeze artifacts exist here.
- `packages/shared/src/persona-packs/replication/`: five self-declared clean-room synthetic personas, registered as executable persona source in `provenance/persona-scenario-manifest.json`.

Nothing in this directory is a frozen protocol, a freeze proof, a pilot, a mock consult census, a power result, a scene outcome, a confirmatory row, a call log, an analysis, or a report. In particular, there is intentionally no `PRE-REGISTRATION.md`, no `FROZEN.sha256`, no `pilot/` directory, no rows file, no `results/power.json`, and no `RESULTS.md` at this boundary.

Required later sequence, not performed here: write and review the pre-registration; run only the registered pilot inputs; recompute power from those inputs; write the freeze manifest; obtain the maintainer-controlled merge/tag/comment freeze proof; only then start outcome-producing rows. A local mutable tree must not be treated as freeze evidence.
