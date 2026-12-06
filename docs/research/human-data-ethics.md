# Human-data and interaction defaults

Round-17 decision entry: 2026-12-06. Round-18 corrective entry: summary scrubbing, fail-closed fixtures, and boundary assumptions.

Implemented boundaries:

- `may_target_humans` now fails closed. Exact `PERFECTMAN_HUMAN_TARGETS=1`, scene `may_target_humans: true`, drama enabled, session opt-in, and the per-act consent chip are all required before an intimate/violent act at a human can proceed. The flag means eligible to be asked; it never waives GATE-6 or makes an act chipless.
- Malformed or absent environment values are false. The director test rig inherits the same false default; a fixture that exercises human targeting must explicitly pass `humans: true`, which opts in both the scene extension and the process environment for that fixture.
- Newly written player-memory content stores only coarse interaction notes such as “spoke in the room”, not direct quotations of human lines. Existing backing-store rows are **not migrated merely by being read**: loaded rows are scrubbed before prompt use/reseeding but remain `dirty: false` until a later interaction or rewrite, so a legacy direct quotation can remain at rest until expiration deletion, a later write, or an operator-run backing-store migration. No at-rest migration is claimed here.
- Player memory rows older than 30 days since last interaction are not loaded; they are deleted at that read boundary through the sidecar contract; because backing-store `DELETE` support is deployment-dependent, operators must verify it rather than assume deletion occurred. Legacy direct-quote notes and legacy `last_interaction.summary` text are scrubbed to coarse notes before reseeding or rewrite, and a regression test inspects the final seeded memory text rather than only the stored arrays.
- In the hotel drama-negotiated prompt-builder surface, actors are instructed that a direct question about being an AI/bot/model/fictional character must be answered truthfully and briefly. That builder-line change is deliberately absent from non-hotel and drama-off pre-chain byte-pinned baselines. Final provider-visible hotel prompts are separately chain-hardened under `house-rules-v2-truthful-ai-disclosure` when hardening is on, including drama-off; that deliberate ethical baseline correction is not byte-preserving and is documented in `docs/persona-provenance.md`. Output-side truthfulness guards are deterministic regex heuristics and are not behavioral evidence.

Boundary assumptions:

- Human presence at the runtime provenance gate is inferred from `h:` actor/person references or `untrusted: true` payloads. Production ingestion currently follows those conventions, but the gate does not prove every future adapter preserves them.
- Loopback provider classification is a conservative egress heuristic, not custody proof. `localhost` is trusted by name without resolution or service verification, and a loopback service can proxy prompts elsewhere. Operators must verify model-service custody independently when that guarantee matters.

Still bounded/incomplete in this round: this branch is not deployment-safe human-data infrastructure. External hotel protocol support for machine-readable `drama_opt_in`, `data_processing_opt_in`, `:pm privacy`, `:pm data optout`, `:pm data optin`, and `:pm forget` is not assumed. The sidecar already honors forwarded admin `wipe_memory` deletion, but a complete self-service receipt/tombstone protocol remains future work and must fail closed where the hotel cannot negotiate it.
