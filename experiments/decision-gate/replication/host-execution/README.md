# Experiment-5 host execution plan — machinery only

Status: **prefreeze planning machinery only; not evidence; not authorization**.

This directory contains the versioned host execution plan emitted by
`../plan-compiler/compile-row-manifest.mjs`:

- `plan/manifest.v1.json` — closed-schema design manifest binding exact frame, plan,
  persona-registry, and model-metadata digests; arm and replicate sets; deterministic
  ordering; caps and invalidation semantics; nonce custody; arithmetic checks; and the
  explicit self-consistency-versus-external-pin status.
- `plan/rows.v1.jsonl` — exactly 2,006 closed-schema row-plan records, one per line.
  Each record binds the exact six-field measurement row key (`experimentId`, `arm`,
  `sceneId`, `replicate`, `modelId`, `seed`), its canonical `row-[32hex]` row id,
  deterministic arm position/order, maximum accepted provider calls, and runtime
  dependency metadata.
- `plan/SHA256SUMS` — local byte pins for the two plan artifacts only. These hashes are
  custody/self-consistency machinery, never external freeze proof.

## What is bound

The compiler reads only committed/plumbing inputs:

1. `experiments/decision-gate/replication/results/frame.json`
2. `experiments/decision-gate/replication/plan-replication.json`
3. `provenance/persona-scenario-manifest.json` (clean-room replication persona registration metadata)
4. `scripts/repro/models.json`

It performs no inference, creates no measurement or outcome rows, reads no outcome data,
and uses no wall-clock input. Planning arithmetic is fixed at:

- 59 confirmatory cells;
- 17 registered replicate-weighted arm instances per scene;
- 1,003 rows per model;
- 2,006 rows across the two registered models;
- 6 maximum accepted provider calls per row;
- 12,036 maximum accepted confirmatory calls.

These numbers are planning arithmetic only, not measurements.

The confirmatory experiment identity string `exp5-replication-confirmatory-v1` is a
compiler-introduced planning constant because no owner-authorized frozen confirmatory
identity exists yet. It is provisional pending maintainer confirmation and is never, by
itself, protocol registration, freeze evidence, or execution authorization.

Execution ordering is one model at a time in the fixed order `qwen15`, then `llama1b`;
cross-model interleaving is prohibited. Within a model the order is committed frame-cell
order, then replicate order, then the deterministic seeded arm order produced by the
registered replication ordering rule. `yoked-random` remains immediately after its paired
engine row. The yoked row's key, seed, order, and dependency identity are precomputable,
but its per-agent consult counts are not: those counts must be copied by the future host
kernel from the already committed paired engine row. This is explicitly represented as a
runtime dependency on consult-count plumbing only, never as outcome data.

## Row nonces and capabilities

Row nonces are **not precomputed** and do not appear in this plan. A future measurement
host kernel must mint each row nonce/capability inside the kernel at row-open time, scope
it to exactly one row attempt, and keep custody outside these artifacts. Any nonce or
capability-like field in a row-plan artifact is a checker violation.

## Caps and invalidation

The per-row accepted-provider-call cap is exactly 6. Hitting or exceeding a structural
cap invalidates rather than truncates. Invalidation is terminal and typed: failed or
invalidated rows cannot be resumed mid-row, silently rerun, or converted into evidence.
Scientific row-start CPU thresholds and hard host CPU caps are deliberately absent here
because they are derived only after the separately gated sealed operational pilot exists.

## Self-consistency is not external pinning

The manifest states this distinction explicitly. The artifacts are deterministic and
internally digest-consistent, but they are not externally pinned, not owner-authorized,
not timestamped by an external authority, and not freeze evidence. Before any
outcome-producing execution, the required hard gates remain: dedicated measurement host,
external pins, exact frozen inputs, M1–M3 machinery gates, dated owner authorization,
the pushed annotated `prereg-exp5` tag, the issue-#282 comment URL containing the freeze
commit hash, and the schema-explicit external freeze-proof custody input.

There is an unresolved governance tension in the existing sequence: the prefreeze design
currently treats the scratch operational pilot as an input to cap arithmetic and draft
freeze preparation, while issue #305 says no pilot may execute before all hard gates.
This compiler does not resolve that owner-level question and does not execute any pilot.

## Direct JavaScript runner prohibition

`../run-replication.mjs` is prefreeze plumbing/skeleton machinery only. It is useful for
negative control-flow tests and interface validation, but it is **prohibited as the
scientific measurement orchestrator**. The adjudication-compatible scientific path must
be a measurement host kernel that consumes this versioned plan, enforces exact ordering
and caps, mints row nonces/capabilities itself, writes witnessed append-only artifacts,
and satisfies all external gates. Direct JavaScript orchestration must never be represented
as the scientific measurement path.

## Validation

- Compiler/idempotent byte-current write check:
  `node experiments/decision-gate/replication/plan-compiler/compile-row-manifest.mjs`
- Closed row-manifest checker:
  `node experiments/decision-gate/replication/plan-compiler/check-row-manifest.mjs`
- Positive and negative schema/arithmetic tests:
  `node --test experiments/decision-gate/replication/row-manifest.test.mjs`

The negative tests cover missing/duplicate rows, input and model digest mismatch,
foreign fields, mixed schema versions, cap violations, ordering violations, pilot identity
in confirmatory mode, and precomputed nonce/capability-like fields.
