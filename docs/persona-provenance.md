# Persona provenance and use gates

Round-17 decision entry: 2026-12-06.

The canonical TypeScript persona packs were rewritten as synthetic composites. They keep only high-level dramatic functions (provocateur, observer, connector, strategist, enthusiast) and receive a `PersonaProvenance` v1 ledger embedded in each pack. The ledger declares `synthetic_composite`, marks identifiers/incidents/relationship graphs/style as fictionalized, forbids human deployment, and supersedes the pre-round-17 profiles. This is not a claim that git history disappeared; it is the current deployment boundary.

The historical rename chain (`goulart→vasco`, `caio→tomas`, `mariana→lara`, `leo→renan`, `bruno→dario`, `rex→kiko`, `ian→omar`, `jota→silas`) is treated as real-person-derived/quarantined unless a future evidence envelope demonstrates documented consent. Rename-only material is never sufficient provenance. The old briefs that described interviews, peer testimonials, chat evidence, or actual communication patterns are superseded design documents, not approved instructions.

Schema and gates are implemented in `packages/shared/src/persona/persona-provenance.types.ts`:

- publish/deployable uses fail closed on missing provenance;
- published artifacts require synthetic or licensed fictional provenance, explicit publication permission, and documented/not-applicable consent for every derived input; an unknown-consent input cannot be laundered into a publishable "synthetic composite";
- human deployment requires explicit permission, documented/not-applicable consent for every derived input and, for real-person-derived material, documented deployment consent with no withdrawal;
- non-local provider egress requires explicit machine-leaving permission and the same input-consent closure; only loopback URLs count as local, while RFC1918 and `host.docker.internal` are network egress;
- local mock/eval use may inspect quarantined material only for remediation.
- consent metadata is fail-closed by omission: for every source other than `none`, both `consentScope` and a terminal `consentStatus` are required before publication, provider egress, or human deployment.

The schema intentionally stores references and envelope hashes, never raw interviews, names, transcripts, or sensitive source text.

Current wiring is deliberately narrow: the runtime enforcement point is the `action_intent` surface before provider invocation. There is no production publication/export path in this repository today, so the `published` rule is a shared predicate and testable contract rather than a wired publisher control. Any future export, card, article, or additional prompt surface must call the appropriate mode before use; this branch does not claim coverage beyond the wired surface.
