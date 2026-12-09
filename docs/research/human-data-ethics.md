# Human-data and interaction defaults

Round-17 decision entry: 2026-12-06. Round-18 corrective entry: summary scrubbing, fail-closed fixtures, and boundary assumptions.

Implemented boundaries:

- `may_target_humans` now fails closed. Exact `PERFECTMAN_HUMAN_TARGETS=1`, scene `may_target_humans: true`, drama enabled, session opt-in, and the per-act consent chip are all required before an intimate/violent act at a human can proceed. The flag means eligible to be asked; it never waives GATE-6 or makes an act chipless.
- Malformed or absent environment values are false. The director test rig inherits the same false default; a fixture that exercises human targeting must explicitly pass `humans: true`, which opts in both the scene extension and the process environment for that fixture.
- Newly written player-memory content stores only coarse interaction notes such as “spoke in the room”, not direct quotations of human lines. Existing backing-store rows are **not migrated merely by being read**: loaded rows are scrubbed before prompt use/reseeding but remain `dirty: false` until a later interaction or rewrite, so a legacy direct quotation can remain at rest until expiration deletion, a later write, or an operator-run backing-store migration. No at-rest migration is claimed here.
- Player memory rows older than 30 days since last interaction are not loaded; deletion is opportunistic at that read boundary through the sidecar contract. This is not an expiration-time guarantee: an unread expired row can remain at rest, backing-store `DELETE` support is deployment-dependent, operators must verify it rather than assume deletion occurred, and no at-rest migration exists. Legacy direct-quote notes and legacy `last_interaction.summary` text are scrubbed to coarse notes before reseeding or rewrite, and a regression test inspects the final seeded memory text rather than only the stored arrays.
- In the hotel drama-negotiated prompt-builder surface, actors are instructed that a direct question about being an AI/bot/model/fictional character must be answered truthfully and briefly. That builder-line change is deliberately absent from non-hotel and drama-off pre-chain byte-pinned baselines. Final provider-visible hotel prompts are separately chain-hardened under `house-rules-v2-truthful-ai-disclosure` when hardening is on, including drama-off; that deliberate ethical baseline correction is not byte-preserving and is documented in `docs/persona-provenance.md`. Output-side truthfulness guards are deterministic regex heuristics over explicit forms only. They do not own natural-language meaning, implication, reported speech, or general multilingual paraphrase, and they are not behavioral evidence.

## Human-facing deployment boundary checklist

Round-78 decision entry: 2026-12-09. This checklist is an operator boundary, not a deployment-safety certification. The machine-readable summary is `provenance/persona-scenario-manifest.json` under `deploymentSafetyBoundaries`.

- **No real-user or real-person material.** Do not deploy personas or scenes modeled on users, private people, customer/tenant data, chat evidence, or identifiable composites. Unresolved provenance is limited to deterministic mock/compile/remediation inspection.
- **No covert manipulation.** Hidden objectives and private motives are fictional-agent dramatic state. They must not encode a real participant's vulnerability, desired behavioral outcome, or exploitation target. The static audit bans `@human` in scenario Markdown, but semantic manipulation review remains an operator duty because no runtime control can detect it reliably.
- **No deception.** Direct AI/bot/model/fictional-character questions require truthful answers. The output guard is narrow and heuristic; operators still need visible disclosure and must not present synthetic agents as humans.
- **Consent.** Human-targeted intimate or violent drama requires the exact process opt-in, scene opt-in, session opt-in, and per-act consent chip. Absence or malformation fails closed. Consent must be informed, specific, revocable, and never inferred from silence outside the chip protocol.
- **Rate limits.** Platform, message, and harm-window rate limits are safety boundaries, not convenience tuning. Do not raise them to force a scene outcome.
- **Auditability.** Preserve provenance-gate refusals, consent-chip events, blocked actions, operator interventions, deletion/forgetting actions, and enough run metadata for a later review. Do not delete audit logs to hide refusals.
- **Contestability.** Exposed people need a visible way to contest, opt out, block interaction, correct or delete retained interaction data, and reach human review. This repository does not implement a complete self-service receipt/tombstone protocol; if a deployment cannot provide one, human deployment is outside the supported boundary.

Boundary assumptions:

- Where the space integration exists, human presence is the non-trimmable room-occupancy fact described below; `h:` actor/person references and `untrusted: true` payloads are supplemental compatibility signals, not complete occupancy proof.
- Loopback provider classification is a conservative egress heuristic, not custody proof. `localhost` is trusted by name without resolution or service verification, and a loopback service can proxy prompts elsewhere. Real non-mock loopback inference is therefore still consent-gated as `research_local`; only deterministic mock/eval inspection is exempt. Operators must verify model-service custody independently when that guarantee matters.

Still bounded/incomplete in this round: this branch is not deployment-safe human-data infrastructure. External hotel protocol support for machine-readable `drama_opt_in`, `data_processing_opt_in`, `:pm privacy`, `:pm data optout`, `:pm data optin`, and `:pm forget` is not assumed. The sidecar already honors forwarded admin `wipe_memory` deletion, but a complete self-service receipt/tombstone protocol remains future work and must fail closed where the hotel cannot negotiate it.

## Human occupancy boundary

Where the room/space integration exists, human presence is a top-level runtime control fact derived from room occupants before prompt-facing perception compression. It is not a causal guarantee about physical occupancy outside that integration, and absence of the fact in adapters outside space mode is not proof of absence of humans. It exists so safety gates do not depend on whether a quiet or distant person survived lossy prompt rendering.
