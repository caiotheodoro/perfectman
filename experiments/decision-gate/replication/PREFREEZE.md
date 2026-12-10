# Experiment 5 replication — prefreeze build state

Status: **prefreeze plumbing only; not evidence**.

This directory currently contains clean-room frame/persona machinery and deliberately incomplete prefreeze measurement plumbing:

- `select-cells.mjs` and `results/frame.json`: deterministic census-frame construction and pilot-cell exclusion. The frame artifact is an input artifact only. It was produced without running a scene and without reading mock, pilot, live, or human outcome data.
- `arms-replication.mjs` and `plan-replication.json`: prefreeze arm/plan machinery, including the consult-matched `yoked-random` arm constructor. These are design/plumbing inputs, not results.
- `packages/shared/src/persona-packs/replication/`: five self-declared clean-room synthetic personas, registered as executable persona source in `provenance/persona-scenario-manifest.json`.
- `mock-consult-census.mjs` and `pilot/mock-consults.json`: engine-arm mock consult counts over the 59 census cells. This artifact is **consult-count plumbing only**. It omits speech, pass/fail and every other outcome field; it is not outcome evidence, contrast evidence, validity evidence, behavioral evidence, or a pilot result.
- `power-replication.mjs` and `results/power.json`: power arithmetic using the mock consult-count distribution plus experiment-4 committed per-consult rates read programmatically from experiment-4 artifacts. It is planning arithmetic, not experiment-5 evidence. Its output document alone uses the governed ten-significant-digit canonical serialization recorded in `../DECISIONS.md` on 2026-12-10; this is a strict-byte canonicalization for cross-platform plumbing, never a tolerance and never an outcome-row or outcome-analysis rounding rule.
- `analyze-replication.mjs`, `report-replication.mjs`, `check-replication.mjs`, and `run-replication.mjs`: prefreeze analysis/report/check/runner machinery. The generated `RESULTS.md` skeleton honestly reports `registered-live-result-unavailable`; the runner skeleton is implemented but has not been executed. These files do not create freeze proof.
- `check-prefreeze.mjs`: a plumbing-only boundary check that deterministic inputs regenerate, non-evidence metadata is explicit, and no outcome or freeze artifacts exist here.

Known at this boundary: experiment 4's committed results exist as historical inputs; the phase-1 clean-room persona/frame/plan/arm build exists; the mock census consult-count distribution and power arithmetic exist as plumbing. Absent at this boundary: no frozen protocol, no freeze proof, no `PRE-REGISTRATION.md`, no `FROZEN.sha256`, no tag, no pushed freeze proof, no live pilot, no live inference, no experiment-5 confirmatory row, no outcome row, no call log, no experiment-5 analysis, no outcome/contrast verdict, and no behavioral result.

Required later sequence, not performed here: write and review the pre-registration; run only the registered pilot inputs; write the freeze manifest; obtain the maintainer-controlled merge/tag/comment freeze proof; only then start outcome-producing rows. A local mutable tree must not be treated as freeze evidence. The mock census remains consult-count plumbing even after later freeze artifacts exist.
