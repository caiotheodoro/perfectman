# Decisions after the freeze

Dated entries only. `PRE-REGISTRATION.md` is not edited after commit `bdecd3f`.

## 2026-12-02: scene order in the live run

The protocol says each server takes its scenes "in rank order". `run.mjs` iterates scenes in the order of the scenario registry. Each server still ran exactly the four scenes assigned to it. Order would matter only if the run had stopped at the time limit with scenes missing; all 32 runs finished (last row 2026-12-03 00:02 UTC, limit 04:00 UTC), so no table is affected.

## 2026-12-02: partial live files in an earlier commit

Commit `4e708e2` was made while the live run was in progress and included the live logs as they stood (19 completions, 1 run). No analysis was run on them. The final files replace them.

## 2026-12-03: combined rows file

`results/live-rows.jsonl` is `live-rows-a.jsonl` followed by `live-rows-b.jsonl`, so `analyze.mjs` reads one file. All 8 scenes have all four arms; none was dropped.

## 2026-12-03: post hoc readings

Not planned, and marked where they appear in `RESULTS.md`: the 2 by 2 reading of the mock arm totals; the count of live completions without `visibleContent`; the fallback share by arm; the observation that the live model rarely chooses silence. None has an interval or a test.
