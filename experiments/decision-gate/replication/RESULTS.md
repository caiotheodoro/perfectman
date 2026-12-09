# Experiment 5 decision-hold replication

Status: prefreeze harness. 59 census cells are registered in draft form after excluding pilot cell `hold_anxiety_sofie_ines`; no live rows, freeze tag, issue comment, or confirmatory result exists in this branch.

The first sentence of any future model section must be its validity status. No outcome is reported here because no experiment-5 row exists.

## Registered draft design

- Cells: 59 (3 recipes × 5 holders × 4 ordered speakers, census after pilot exclusion).
- Planned rows per model: 1003.
- Arms: engine; always-act; coin-act; always-act-blind; always-act-state-blind; yoked-random; never-act.
- Primary metric: holderSpeech. Unit: scene, averaging registered replicates.
- P5 is read only after the yoked-random holder/speaker consult counts exactly equal the engine row in every scene.

## Current artifact boundary

- `pilot/mock-consults.json` contains engine consult counts under the deterministic mock only. It is not an outcome analysis.
- `results/power.json` is a prefreeze power draft using that census and experiment-4 per-consult rates.
- Live pilot cost and contentless-speech measurements are unavailable; the freeze cannot honestly proceed without them.

Model results: registered-live-result-unavailable (no rows files).
