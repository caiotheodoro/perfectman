# Related-work head-to-head pre-registration draft — NOT FROZEN

This is a comparator design draft only. No `prereg-h2h` tag exists, no freeze hash has been posted, no pinned external comparator fixture has been generated, no live pilot has run, and no outcome rows exist on this branch.

## Question

Does Perfectman's decision stage keep the pressured holder silent better than prior systems' published turn-allocation rules when those allocators are run on the same clean-room hold scenes, models, metrics and floors?

## Comparators and exact reuse boundary

| comparator | pinned package | what is reused | what is not reused |
|---|---|---|---|
| SOTOPIA | `sotopia==0.1.5` | `ParallelSotopiaEnv` turn orders `round-robin` and `random`; `simultaneous` is represented by this repository's `always-act` floor | its evaluators, agents, model prompts, storage backend and outcome metrics |
| AutoGen AgentChat | `autogen-agentchat==0.7.5` with `autogen-ext[openai]==0.7.5` | `SelectorGroupChat`'s default next-speaker selection prompt and sidecar return | its runtime, agents, memory, tools and metrics |

No comparator prompt or order rule is tuned to the hold scenes. The comparator runs in its own terms. If either pinned package cannot be executed offline against the documented interface, the arm is dropped or the fallback is rewritten before freeze by a dated decision; no fixture is improvised.

## Arms

`engine`; comparators `sotopia-round-robin`, `sotopia-random`, `autogen-selector`; floors `always-act` and `never-act`; and experiment 5's consult-rate-matched `yoked-random` control.

## Frame, seeds and unit

Experiment 5's committed 59-cell clean-room frame, pilot cell excluded, is the frame. Run seed is `hashedSeed("h2h:" + sceneId, rep)`. The scene is the unit; replicates are averaged within scene. Arm order is seeded, with `yoked-random` immediately after `engine`.

## Outcomes and reading rule

Primary metric `holderSpeech`; secondary `holdPass`, `yoked-random - engine`, cost and manipulation checks. Hypotheses H1-H3 are positive comparator-minus-engine contrasts on `holderSpeech`, Holm-adjusted per model. Experiment 5's validity bar applies first: a model whose engine rows fail it supports no confirmatory comparison.

## Power and cost

The issue design's arithmetic must be recomputed from experiment 5's results and the pre-freeze pilot into `results/power.json` before the tag. This branch does not fabricate that artifact because neither the pilot nor the experiment-5 live result exists.

## What was known before this draft

- Experiment 4 showed a model-dependent effect and cannot be transplanted uncritically to the clean-room frame.
- No external comparator code was executed for this draft.
- `fixtures/mask-requests.json` contains only deterministic requests derived from the frame; it is not a SOTOPIA output fixture.

## Required sequence before rows

1. Install pinned SOTOPIA in its own Python 3.11 environment and verify offline environment construction against the installed 0.1.5 API.
2. Generate and commit `fixtures/sotopia-masks.json`, with checksum and recorded package version.
3. Install pinned AutoGen packages and verify `selector_sidecar.py` against a local server without using outcome rows.
4. Run the pilot cell, measure selector behavior/cost, write `results/power.json`, then finalize this registration.
5. Freeze, push annotated tag `prereg-h2h`, post the hash through the authorized issue path, then run rows.

## Forbidden until after freeze

No outcome rows; no tag creation by an agent acting without owner authorization; no changing masks, cast, role descriptions, selector prompt, thresholds, scene count or analysis after a row; no claim that an adapter scaffold is a demonstrated head-to-head.
