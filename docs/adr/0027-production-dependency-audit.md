# ADR-0027: Production Dependency Audit and the Zod Major-Version Exception

**Status**: Accepted (2026-12-09), zod exception closed (2026-12-10) — production dependency hygiene is gated in CI; the zod major migration is implemented and the advisory-specific ignore is removed.

## Context

The workspace already froze its lockfile and allow-listed native build scripts, but no audit gate ran. A production audit on 2026-12-09 reported high advisories in patch/minor-upgradeable transitive packages (`sharp`, `tar`, `ws`, and the `undici` lines under Discord) and one high advisory in `zod` (`GHSA-mrhx-c7xc-m3w5`, `CVE-2023-54404`, memory exhaustion while validating oversized constrained collections, fixed in zod 4.6.6).

## Decision

1. CI runs `pnpm audit --prod --audit-level high` beside the existing `pnpm dedupe --check`.
2. Patch/minor dependency hygiene is applied directly or through narrow pnpm overrides: `sharp` 0.35.6, `tar` 8.1.6, `ws` 8.23.1, Discord 14.28.1, Discord-side `undici` 6.29.2, direct `undici` at least 7.29.1, and `nanoid` at least 5.1.16.
3. Zod remains on the v3 line for this change. Moving shared, server and eval schemas to zod v4 is a semantic migration of the validation surface, not a behavior-preserving hygiene patch. Until that migration is separately planned and validated, the audit configuration ignores only `CVE-2023-54404` / `GHSA-mrhx-c7xc-m3w5`.

## Rationale

The audit gate makes new production advisories visible without pretending that a major schema-library migration is a drop-in patch. The ignore is advisory-specific, so it does not hide later zod advisories or any other package.

## Rejected Alternatives

- **Upgrade zod in the same hygiene change** — rejected because validation errors, type inference and schema edge behavior are part of the public/runtime surface; the migration needs its own compatibility review and tests.
- **No audit gate because one exception exists** — rejected; an ungated dependency set hides every future advisory, while the scoped ignore hides only the named one.

## Consequences

- A future zod migration must remove the ignore entries and prove the schema behavior it changes.
- If another high production advisory appears, CI is red until it is fixed or a similarly specific dated exception is recorded.

## Follow-up: zod 4 migration (2026-12-10)

The migration required by the consequence above is now implemented:

1. `packages/shared`, `packages/server`, and `packages/eval` depend on zod `^4.6.7`; `zod-to-json-schema` is removed. Every `z.record` call now names its key schema explicitly as `z.string()`, preserving the v3 object-key domain rather than widening keys.
2. The intent-packet JSON Schema is produced by zod's native draft-07 converter in input mode, then normalized back to the closed flattened grammar the wire already used. The normalizer closes object schemas and renders mutually exclusive discriminated-union branches as `anyOf`; it also preserves key insertion order because `JSON.stringify` order is observable in the existing byte-level golden. The drama-off grammar hashes remain `467947144b370f55e917f45d7f7866f09ae5e3f8310c38a3b399b973c09d3452` (plain) and `92f76a0999ad89ef87d094cf82f52d3487ccc40a6d65b401f8eea9c67a5196a5` (with body), byte-identical to the pre-migration output.
3. `puppeteer-core` is overridden within hyperframes' declared semver range to `25.18.1`, whose `chromium-bidi` dependency uses zod 4; `@puppeteer/browsers` is held at the matching `3.2.7` so the two browser-automation consumers share one semver-compatible copy. The lockfile resolves exactly one zod version, `4.6.7`; no zod 3 instance remains in the workspace dependency graph.
4. Behavior differences are pinned in `packages/shared/src/__tests__/zod-v4-compat.test.ts`: zod 4 rejects positive and negative infinity for plain number schemas (zod 3 accepted them); integer schemas now reject unsafe integers above the exact-integer boundary; missing required input now produces the diagnostic `Invalid input: expected string, received undefined` instead of `Required`; enum issues are `invalid_value` rather than `invalid_enum_value`. The hand-edited judge provider enum deliberately preserves the offending value in its message because that is operator-facing configuration diagnostics.
5. The `CVE-2023-54404` / `GHSA-mrhx-c7xc-m3w5` ignore entries are removed rather than widened. `pnpm audit --prod --audit-level high` passes with no ignore entries.

This follow-up changes validation-library behavior and dependency hygiene only. It is not a live measurement, a model-quality result, or a deployment-safety claim.
