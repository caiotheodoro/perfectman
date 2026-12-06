# Persona provenance and use gates

Round-17 decision entry: 2026-12-06.

The canonical TypeScript persona packs were rewritten as synthetic composites. They keep only high-level dramatic functions (provocateur, observer, connector, strategist, enthusiast) and receive a `PersonaProvenance` v1 ledger embedded in each pack. The ledger declares `synthetic_composite`, marks identifiers/incidents/relationship graphs/style as fictionalized, forbids human deployment, and supersedes the pre-round-17 profiles. This is not a claim that git history disappeared; it is the current deployment boundary.

The historical rename chain (`goulart→vasco`, `caio→tomas`, `mariana→lara`, `leo→renan`, `bruno→dario`, `rex→kiko`, `ian→omar`, `jota→silas`) is treated as real-person-derived/quarantined unless a future evidence envelope demonstrates documented consent. Rename-only material is never sufficient provenance. The old briefs that described interviews, peer testimonials, chat evidence, or actual communication patterns are superseded design documents, not approved instructions.

Schema and gates are implemented in `packages/shared/src/persona/persona-provenance.types.ts`:

- publish/deployable uses fail closed on missing provenance;
- published artifacts require synthetic or licensed fictional provenance;
- human deployment requires explicit permission and, for real-person-derived material, documented deployment consent with no withdrawal;
- non-local provider egress refuses unknown/quarantined provenance and uncleared real-person-derived material;
- local mock/eval use may inspect quarantined material only for remediation.

The schema intentionally stores references and envelope hashes, never raw interviews, names, transcripts, or sensitive source text.
