# ADR-0027: Production Dependency Audit and the Zod Major-Version Exception

**Status**: Accepted (2026-12-09) — production dependency hygiene is gated in CI; the single remaining high advisory is a documented zod major-version exception, not a silent ignore.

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
