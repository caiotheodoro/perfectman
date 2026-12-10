# ADR-0029: Mock dice keyed on a hash of the agent id

**Status**: Accepted (2026-12-10) — the behavior bench mock keys its per-pulse dice on `randDigest(input.agentId, 31)`; this keying was selected before the code change and no alternative keying will be tried.

## Context

The deterministic behavior bench mock previously seeded each agent's per-pulse stream with `input.agentId.length * 31`. Equal-length ids therefore drew identical streams in the same pulse; four canonical five-letter ids shared a stream. The defect was documented in `docs/bench/behavior-floor.md`, but changing the keying re-rolls every deterministic bench trajectory. That re-roll is measurement governance, not a search for a better pass count.

The old keying's 20-offset spread was measured before this decision and is committed as `docs/bench/seed-spread-length-keyed.json`. Its declared-seed pass count range is the predeclared comparison range for the new keying. The protocol in engineering issue #281 is binding: keying on a hash is expected to remove same-length collisions and to leave the declared-seed pass count inside that old range; equal-length identical streams or a pass count outside the range falsify the corresponding part of the hypothesis. The new keying is adopted whatever the bench shows.

## Decision

1. The single new mock keying is `randDigest(input.agentId, 31)`, used exactly as `this.seed + (context.pulseIndex ?? 0) * 7919 + randDigest(input.agentId, 31)`. No alternative keying, salt, seed layout, or scenario selection will be tried.
2. The zero-pulse and inhibitions-off floor arms are rerun under the new keying and compared with the old keying's committed bench summary. The 20-offset seed spread is rerun under the new keying and committed as `docs/bench/seed-spread.json`; the old-keying spread remains committed as `docs/bench/seed-spread-length-keyed.json`. Each spread records every signal's failure count and Wilson 95% interval across the fixed offsets.
3. From the new declared-seed run, rebuild `scripts/ci/bench-known-failures.json`, `scripts/ci/bench-known-blind-spots.json`, `docs/bench/summary.json`, the bench figures bound in `README.md` and `docs/bench/behavior-floor.md`, and `scripts/ci/readme-numbers.json`. A signal that fails at some offsets and passes at others is documented as seed-sensitive. A new failure receives a reasoned ledger entry; no threshold or expectation is lowered to make it pass.
4. Decision-gate pins change only under this rule. If every mutant is still killed on replicates 0–2 and the `coin-act` witness still survives on replicates 0–1, the test is unchanged. If `coin-act` is killed on replicates 0–1, the non-vacuity witness moves to replicate 0 alone. If it is killed there too, the natural witness is recorded as gone and the non-vacuity check becomes a constructed-rows test of `decisionGateVerdict`. If any mutant survives on replicates 0–2, the gate is red and that is a finding about the gate; the kill rule is not loosened.
5. Reversal clause: revert this keying only if the hash introduces a measured collision; never to recover a green signal.

## Rationale

`randDigest` already existed in the mock for other deterministic id-keyed choices. Hashing the whole id removes the structural collision imposed by length-only keying while preserving determinism. Writing the keying and the adoption rule before seeing the new outcomes prevents outcome-driven key selection.

## Rejected Alternatives

- **Keep length-only keying** — rejected because same-length agents provably share dice streams in the same pulse.
- **Try candidate keyings and keep the bench-green one** — rejected as outcome-driven measurement selection.
- **Retune failing scene expectations after the re-roll** — rejected; the ledger records failures and reasons, while scene semantics stay with their owners.

## Consequences

Every deterministic bench trajectory is re-rolled once. Known failures, blind spots, summary figures, floor text, README numbers, seed-sensitive signals, and decision-gate pins must move together in the re-key change. If the new declared-seed pass count is outside the old 20-offset range, the README must carry the negative sentence prescribed by issue #281 rather than hiding the result.

## Cross-links

- `docs/bench/behavior-floor.md` — bench floor, known failures, blind spots, and seed-spread interpretation.
- `docs/bench/seed-spread-length-keyed.json` and `docs/bench/seed-spread.json` — old and new keying spread measurements.
- `packages/eval/src/bench/persona-aware-mock.ts` — the deterministic mock whose keying this decision governs.
- `packages/eval/src/test/decision-hold.test.ts` — decision-gate pin governed by the rule above.
