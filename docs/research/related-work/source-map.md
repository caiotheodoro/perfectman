# Related Work Source Map

Objective: keep the comparison in [README.md](README.md) tied to primary sources. Read order: README → source-map → [notes.md](notes.md) → [gaps.md](gaps.md).

## Primary Sources

| Topic | Source | Type / Version | Fetch Date | Verification Status | Local Use |
|---|---|---|---|---|---|
| Generative Agents / Smallville | https://arxiv.org/abs/2304.03442 | arXiv:2304.03442v2; UIST 2023 paper, DOI 10.1145/3586183.3606763 | 2026-12-08 | tier 1 — arXiv abstract and HTML primary text opened | Sandbox time-step loop, dialogue conditioned on memory, memory stream/reflection/planning, interview and end-to-end evaluations |
| CAMEL | https://arxiv.org/abs/2303.17760 | arXiv:2303.17760v2; NeurIPS 2023 paper | 2026-12-08 | tier 1 — arXiv abstract and HTML primary text opened | Assistant/user role-playing loop, termination conditions, task/cooperation evaluation |
| SOTOPIA | https://arxiv.org/abs/2310.11667 | arXiv:2310.11667v2 | 2026-12-08 | tier 1 — arXiv abstract and HTML primary text opened | Round-robin action allocation, `none` silence action, private goals/information, seven-dimension evaluation |
| AgentSims | https://arxiv.org/abs/2308.04026 | arXiv:2308.04026v1 | 2026-12-08 | tier 1 — arXiv abstract and HTML primary text opened | Evaluation infrastructure framing, pluggable memory/planning/tool systems, example task uses |
| Concordia | https://arxiv.org/abs/2312.03664 | arXiv:2312.03664v2 | 2026-12-08 | tier 1 — arXiv abstract and HTML primary text opened | Game Master pattern, sequential/quasi-simultaneous turn modes, associative memory, service/social-dilemma evaluation uses |

## Local Sources Checked

| Local Source | Code Verification Status | Evidence |
|---|---|---|
| [../../../packages/engine/src/decision/resolve-decision.ts](../../../packages/engine/src/decision/resolve-decision.ts) | verified by reading source | Decision outcomes, direct-address exception, low-urge floor, and `needsLLM` ownership used in the Perfectman row. |
| [../../../packages/shared/src/channel/channel.types.ts](../../../packages/shared/src/channel/channel.types.ts) | verified by reading source | `private_channel` is a typed channel variant. |
| [../../../packages/shared/src/memory/memory.types.ts](../../../packages/shared/src/memory/memory.types.ts) | verified by reading source | Memory type names and affect-bearing fields used in the Perfectman row. |
| [../../../packages/engine/src/perception/memory-salience.ts](../../../packages/engine/src/perception/memory-salience.ts) | verified by reading source | Retrieval salience uses memory type, decayed confidence, unresolved state, recency, and intensity-protected decay. |
| [../../../packages/engine/src/visibility/filter-visible-events.ts](../../../packages/engine/src/visibility/filter-visible-events.ts) | verified by reading source | Channel membership and event visibility determine agent-visible committed events. |
| [../../../packages/shared/src/scenarios/scenario.types.ts](../../../packages/shared/src/scenarios/scenario.types.ts) | verified by reading source | Behavior expected signals include private-channel creation/use and memory/chosen-silence signals. |
| [../../../experiments/decision-gate/sampled/RESULTS.md](../../../experiments/decision-gate/sampled/RESULTS.md) | verified as committed generated evidence | Current sampled live verdicts and caveats summarized without changing the artifact. |
| [../../../README.md](../../../README.md) | verified as public positioning surface | The README now links here and uses the corrected direct-address/sampled-result wording. |

## Freshness Notes

- All five external primary sources were opened on 2026-12-08 through their arXiv abstract/HTML pages.
- The review compares the versions named above. Later revisions or implementations can add capabilities not reflected here.
- Negative cells are scoped: they mean the cited primary source did not report the feature as a first-class primitive or measured behavior.
