# ADR-0030: Act-rate judged per scene window and per actor, never extrapolated

**Status**: Accepted (2026-12-12) — the drama probe `act-rate` judges a scene on the time the scene was actually open, counts repetition per actor, and assigns no per-minute rate to a window shorter than a minute. No alternative reading was adopted or bench-shopped; the rationale below is independent of any bench outcome.

## Context

The drama probe `act-rate` (the D6 spam guard, band `[0,3]` acts per scene-minute, calibration-pending like every band) had two measurement defects, both visible in `packages/eval/src/probes/drama.ts` before this change:

1. **The floor extrapolation** (engineering issue #263's "one probe lie to fix first", carried by issue #309): a scene shorter than 60 seconds counted as a minute (`Math.max(windowMs, 60_000)`), so acts in a window that never was a minute were normalized into a per-minute verdict. In the owner-reported live kill run (`probe-run3-assassinato.json`, not committed in this tree and not independently verifiable here) 4 acts in a sub-minute scene scored 4 per minute and failed D6. A window shorter than a minute is not a minute; normalizing it into a per-minute rate is extrapolation however the arithmetic is arranged.
2. **The run-length denominator**: whenever `durationMs` was passed it became the window of *every* scene, so a scene open for 60 seconds of a 110-second run was judged as if it had been open the whole run. Concentrated spam in one short scene was diluted; honest density in one short scene was hidden. The mock bench passed under this denominator partly because it inflated every window.

Correcting the denominator exposed a third, independent defect: scene-wide counting across all actors cannot be a correct spam guard at any band near `[0,3]`, because the rest of the contract machinery permits and produces more than that in a legitimate minute. The ladder's own budget (`ladder-compliance`) explicitly allows one physical beat per 20 seconds per scene — three violent acts a minute, before a single word is spoken — and the witness design (errata P4-01/P4-03, pinned in `drama-sim-follow-up.test.ts`) deliberately has several witnesses tend a victim within seconds of a kill. Under true per-scene windows the deterministic bench showed exactly this: `drama_dead_silent_until_revive` scene 7.1 measured 4.91 acts/scene-minute (glare, insult, kill, two actors rushing to tend the fallen — five different dramatic events, not repetition) and `assassinato-na-festa` scene 7.1 measured 3.15 (the killer's escalation spread over three minutes plus three witnesses tending). Neither scene contains spam in any reading of D6 ("the same physical act repeated so often that it stops meaning anything"); both were convicted only because the count was scene-wide.

## Decision

1. **Scene windows are the time the scene was open.** A scene's window runs from the `scene_cut` that opened it (run start when none did) to the `scene_cut` that closed it (run end when none did, where run end is `durationMs` or, without it, the last event's stamp — a documented fallback that misses quiet time after the final event). A cut closes the scene its `prev` names; a cut without `prev` ends whatever scene it does not open. A legacy stream with neither cuts nor scenes falls back to the room key, as before, with the whole observed span as the window.
2. **No window is ever extrapolated.** A scene whose window never reached 60 seconds is not judged: its acts are reported in the evidence with `judged: false` and no per-minute rate is computed against the band. The probe's measured value ranges over judged scenes only; when nothing is judged the reading is 0 with a note saying so. The 60-second floor is removed entirely, so a judged scene divides by its true window.
3. **Repetition is counted per actor.** The verdict is the busiest actor of the busiest judged scene, not the scene-wide total. D6 is repetition — one actor starting acts again and again; a crowd in which everyone acts once is a busy scene, not spam, and what a scene as a whole may physically do is already bounded by the ladder's spacing and kill budgets. The per-scene evidence keeps the scene-wide total and a per-actor breakdown, so the dilution the busiest-scene rule guards against is still visible.
4. **What does not change.** The band `[0,3]` is not retuned; reaction acts the contract owes are still excluded; a blocked act still never counts and an aborted one still counts once; verb-diversity, the ladder and every other probe are untouched.
5. **Explicitly left open.** Whether the numerator should narrow further (per verb, or ladder acts only), whether the band survives calibration, and whether a rolling-window reading is the better guard are judge-calibration questions and stay with issue #263, which this lane does not close. The rolling-window reading was considered and rejected for now because it convicts the exact short-run shape issue #263 reports: 4 acts inside 6 seconds fall inside some 60-second window. Burst-dilution inside long windows (a burst averaging out under 3/min over a quiet scene) is a known remaining weakness of any average-rate reading and is documented here rather than hidden.
6. **Reversal clause.** This reading is reverted only if a measured case shows it misreading events (acts attributed to the wrong scene or actor, windows misderived from contract-cut streams), never to recover a green bench or a preferred verdict.

## Rationale

A per-minute rate is a statement about a minute. Where no minute elapsed, the honest output is "not judged", and the other guards — the 20-second physical-beat spacing and the one-kill-per-scene budget, which are per scene whatever its length — still bind brief scenes, so the unjudged reading opens no hole for violence spam. The per-actor count is the only reading consistent with both the axis text and the machinery the system deliberately runs: the errata's own pacing repairs (P4-02/P5-05, `minGapMs` and `repeatMs`) are per-actor, because the pace problem always was one actor repeating. Keeping the failing witness-tending measurements in this ADR, and rejecting band recalibration outright, keeps the change measurement governance rather than a search for green.

## Rejected Alternatives

- **Keep the floor, relabel only** — rejected: cosmetic, the extrapolation remains.
- **Exact-duration normalization** (divide by the true sub-minute window) — rejected: strictly stronger extrapolation, the opposite of the issue's instruction.
- **Rolling 60-second windows** — rejected for now: convicts the sub-minute shape the issue reports as misjudged; recorded as a calibration question for #263.
- **Per-verb or ladder-only counting** — rejected: per-verb is blind to mixed-verb repetition (exactly the `turn_back` pace problem of errata P4-02); ladder-only is blind to the non-ladder repetition that motivated the probe.
- **Keep the run-length denominator** — rejected: knowingly keeping a measurement error because correcting it exposes an inconsistency is outcome-driven measurement selection by omission.
- **Recalibrate the band** — rejected: band calibration is judge/owner work and stays with issue #263; the `[0,3]` seed is untouched.

## Consequences

- Two tests that pinned the buggy behavior are repinned under this ADR: the sub-minute burst no longer counts as a minute (`drama-probes-rates.test.ts`), and the unprompted-witness-cries fixture no longer convicts four actors acting once each (`drama-probes-fixtures.test.ts`); its exclusion-boundary purpose is preserved and a repetition case is added.
- The drama bench and the preset pace sims pass under the corrected measurement with no scenario, tuning or band change; the two measurements this decision was informed by are quoted in the context above, not hidden.
- Issue #262 and issue #263 remain open: no live-model behavior is verified here, no human label or judge calibration exists in this lane, and every number cited is deterministic mock/sim machinery evidence only.

## Cross-links

- `packages/eval/src/probes/drama.ts` — the probe this decision governs.
- `docs/drama/errata.md` — P4-01/P4-03 (witnesses tend the fallen), P4-02/P5-05 (the pace repairs), the rows that make scene-wide counting incoherent.
- `docs/adr/0029-mock-dice-agent-hash.md` — the measurement-governance precedent this lane follows.
