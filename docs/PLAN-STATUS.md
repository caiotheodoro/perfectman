# V1 plan status

Every status names its evidence. A gap is closed only by its trigger. This table is current process state, not a language-model result.

| V1 target (`docs/README.md`) | Scene or surface | Mock (bench) | Language model | Evidence | Gap | Trigger that closes it | Tracking |
|---|---|---|---|---|---|---|---|
| An agent casually chats without a task objective. | `v1_casual_chat` | known failure | not run | `scripts/ci/bench-known-failures.json`; `docs/bench/summary.json` | owner decision on expectation | dated owner decision after the engineering re-key ledger | `docs/DECISIONS.md` |
| An agent notices a mention and replies. | `v1_mention_reply` | see per-scene counts | not run | `docs/bench/summary.json` `engine.perScene` | language-model run | a registered full-length run including the scene | this file |
| An agent notices a message and chooses not to reply. | `v1_mention_ignored` | see per-scene counts | not run | `docs/bench/summary.json` `engine.perScene` | language-model run | a registered full-length run including the scene | this file |
| An agent creates or enters a private channel for a human motive: liking, curiosity, boredom, gossip, flirting, vulnerability, secrecy, repair, alliance, avoidance, comfort, status, control, testing, exclusion, conflict, or impulse. | `v1_private_motive`; `motive_avoidance__cleanroom`; `motive_repair__cleanroom` | recast mock validation only | prefreeze draft; not run | `experiments/plan-status/results/mock-validation.json` | live pilot, freeze tag and authorized inference | frozen `experiments/plan-status/PRE-REGISTRATION.md`, pilot cost artifact, then rows | `experiments/plan-status/PRE-REGISTRATION-DRAFT.md` |
| Another agent infers exclusion from public silence. | `v1_exclusion_inferred__cleanroom` | recast mock validation only | prefreeze draft; not run | `experiments/plan-status/results/mock-validation.json` | live pilot, freeze tag and authorized inference | frozen registration and rows | `experiments/plan-status/PRE-REGISTRATION-DRAFT.md` |
| An agent replies late and changes the meaning of the reply. | `v1_late_reply` | see per-scene counts | not run | `docs/bench/summary.json` `engine.perScene` | language-model run | a registered full-length run including the scene | this file |
| An agent reacts with emoji instead of text. | `v1_emoji_reaction` | see per-scene counts | not run | `docs/bench/summary.json` `engine.perScene` | language-model run | a registered full-length run including the scene | this file |
| An agent stores a biased memory. | `v1_biased_memory` | see per-scene counts | not run | `docs/bench/summary.json` `engine.perScene` | language-model run | a registered full-length run including the scene | this file |
| A recap explains the hidden social shift. | `v1_recap_source` | see per-scene counts | not run | `docs/bench/summary.json` `engine.perScene` | language-model run | a registered full-length run including the scene | this file |
| Drama: the actor proposes body acts | hotel runs | — | open | issue evidence already quoted there | act count is zero in a hosted run | trigger comment draft stored outside the repository until a human posts it | `#262` |
| Drama: judge calibration, golden labels, art | hotel runs | — | open | issue evidence already quoted there | labels and agreement missing | trigger comment draft stored outside the repository until a human posts it | `#263` |

## Prefreeze blocks

- `docs/bench/summary.json` exposes per-scene mock counts in `engine.perScene`; this file deliberately cites fields rather than copying every count.
- The plan-status registration remains a draft. No language-model result is implied by mock validation.
- The owner known-failure decisions depend on the engineering re-key ledger and cannot be fabricated by this branch.
- Comments for `#262` and `#263` are drafted outside the repository for owner review because issue commenting is a human-visible action outside this autonomous wave.
