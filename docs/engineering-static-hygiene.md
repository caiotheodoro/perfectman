# Static engineering hygiene scope

**Status: partial preparation only.** This page names the static engineering-hygiene slice currently in the tree. It is not completion of engineering issue #281 and must not be cited as evidence that the whole issue is done.

## Included in this slice

- Package test typechecking for `engine`, `kb`, `server`, and `shared`: each package typechecks its production configuration and its test configuration.
- Stable-import module splits for `packages/server/src/config/simulation-config.ts`, `packages/server/src/simulation/pulse-scheduler.ts`, and `packages/hotel/src/run/run.ts`.
- Production dependency hygiene: lockfile dedupe checking, a production audit gate, narrow dependency overrides, and the dated zod exception recorded in [`docs/adr/0027-production-dependency-audit.md`](adr/0027-production-dependency-audit.md).
- Module-split fingerprint evidence in [`docs/evidence/module-split-fingerprints.json`](evidence/module-split-fingerprints.json).

## Explicitly not included and not claimed

- Type-aware ESLint adoption. `pnpm lint` remains package typechecking.
- The decision-first mock dice re-key.
- A rebuild of the known-failure, blind-spot, summary, or decision-pin evidence.
- Completion of engineering issue #281.
- Any live-model run, paid inference, or new measurement outcome.

## Caveats that remain load-bearing

- The split fingerprint file is useful supporting evidence, but it is not independent proof of behavior preservation: it does not contain per-stage commit hashes or the raw bench artifacts, and it was committed after the split sequence rather than as a separately attested artifact at every split commit. Its recorded base head belongs to the pre-rebase topology; the file is carried here as historical supporting evidence, not as proof that the benches were rerun on the rebased commits.
- The pulse-scheduler and hotel-run splits preserve stable import shells, but use implementation inheritance chains rather than proving that every extracted method is an isolated dependency-injected unit.
- The zod audit exception is an explicit, narrow exception for a major-version migration that remains unplanned; it is not a claim that the advisory is absent.

This page is scope control for reviewers. It does not alter the frozen experiment protocols, measurement ledgers, or claim evidence.
