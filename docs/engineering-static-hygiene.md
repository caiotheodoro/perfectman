# Static engineering hygiene scope

**Status: engineering-hygiene slice landed locally.** This page names the static hygiene and governed measurement re-key currently in the tree.

## Included in this slice

- Type-aware ESLint in `eslint.config.mjs`, with `pnpm lint` running package typechecking and ESLint. Production source keeps the full type-checked rule preset; test files have a narrow documented exception for unsafe mock-wire access, test diagnostic stringification, unbound spies, and synchronous test doubles.
- Package test typechecking for `engine`, `kb`, `server`, and `shared`: each package typechecks its production configuration and its test configuration.
- The decision-first mock-dice re-key recorded in [`docs/adr/0029-mock-dice-agent-hash.md`](adr/0029-mock-dice-agent-hash.md), with old and new seed spreads in [`docs/bench/seed-spread-length-keyed.json`](bench/seed-spread-length-keyed.json) and [`docs/bench/seed-spread.json`](bench/seed-spread.json), and the rebuilt known-failure, blind-spot, summary, README, floor, and decision-pin evidence.
- Stable-import module splits for `packages/server/src/config/simulation-config.ts`, `packages/server/src/simulation/pulse-scheduler.ts`, and `packages/hotel/src/run/run.ts`.
- Production dependency hygiene: lockfile dedupe checking, a production audit gate, narrow dependency overrides, and the closed dated zod exception recorded in [`docs/adr/0027-production-dependency-audit.md`](adr/0027-production-dependency-audit.md).
- Module-split fingerprint evidence in [`docs/evidence/module-split-fingerprints.json`](evidence/module-split-fingerprints.json).

## Explicitly not included

- Any live-model run, paid inference, human label, or external outcome.

## Caveats that remain load-bearing

- The split fingerprint file is useful supporting evidence, but it is not independent proof of behavior preservation: it does not contain per-stage commit hashes or the raw bench artifacts, and it was committed after the split sequence rather than as a separately attested artifact at every split commit. Its recorded base head belongs to the pre-rebase topology; the file is carried here as historical supporting evidence, not as proof that the benches were rerun on the rebased commits.
- The pulse-scheduler and hotel-run splits preserve stable import shells, but use implementation inheritance chains rather than proving that every extracted method is an isolated dependency-injected unit.
- The zod audit exception is closed by the zod 4 migration recorded in ADR-0027; the current audit gate runs with no advisory-specific ignore.

This page is scope control for reviewers. It does not alter the frozen experiment protocols, measurement ledgers, or claim evidence.
