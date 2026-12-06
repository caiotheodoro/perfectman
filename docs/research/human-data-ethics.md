# Human-data and interaction defaults

Round-17 decision entry: 2026-12-06.

Implemented boundaries:

- `may_target_humans` now fails closed. Exact `PERFECTMAN_HUMAN_TARGETS=1`, scene `may_target_humans: true`, drama enabled, session opt-in, and the per-act consent chip are all required before an intimate/violent act at a human can proceed. The flag means eligible to be asked; it never waives GATE-6 or makes an act chipless.
- Malformed or absent environment values are false.
- Player memory no longer stores direct quotations of human lines. It stores only coarse interaction notes such as “spoke in the room”.
- Player memory rows older than 30 days since last interaction are not loaded; they are deleted at that read boundary through the sidecar contract; because backing-store `DELETE` support is deployment-dependent, operators must verify it rather than assume deletion occurred. Legacy direct-quote notes are scrubbed to coarse notes before reseeding or rewrite.
- Actors are instructed that a direct question about being an AI/bot/model/fictional character must be answered truthfully and briefly.

Still bounded/incomplete in this round: this branch is not deployment-safe human-data infrastructure. External hotel protocol support for machine-readable `drama_opt_in`, `data_processing_opt_in`, `:pm privacy`, `:pm data optout`, `:pm data optin`, and `:pm forget` is not assumed. The sidecar already honors forwarded admin `wipe_memory` deletion, but a complete self-service receipt/tombstone protocol remains future work and must fail closed where the hotel cannot negotiate it.
