# Decision gate: results

Written by `report.mjs` from the files in `results/`. The protocol is `PRE-REGISTRATION.md`, frozen before these runs; anything decided later is in `DECISIONS.md`. The tables are generated; the paragraphs between them come from `notes.md`.

## Experiment 1: mock, whole registry

5280 runs. Intervals resample the scenes; p is a two-sided sign-flip test over scenes; the Holm family is the 18 tests in `plan-mock.json`.

| Arm | Scenes | Runs | Agent-pulses | Provider consults (per agent-pulse) | Messages and replies (per agent-pulse) | Provider chose silence | Fallbacks | Signals passed |
|---|---|---|---|---|---|---|---|---|
| `engine` | 42 | 660 | 55630 | 27171 (0.488) | 11674 (0.210) | 641 of 19877 | 128 | 1622 of 1680 |
| `decision-only` | 42 | 660 | 55630 | 35442 (0.637) | 11973 (0.215) | 7494 of 27174 | 95 | 1625 of 1680 |
| `provider-blind` | 42 | 660 | 55630 | 27423 (0.493) | 12130 (0.218) | 0 of 19889 | 128 | 1623 of 1680 |
| `inhibitions-off` | 42 | 660 | 55630 | 32332 (0.581) | 14193 (0.255) | 0 of 22117 | 93 | 1621 of 1680 |
| `always-act` | 42 | 660 | 55630 | 55630 (1.000) | 15635 (0.281) | 9744 of 35470 | 32 | 1619 of 1680 |
| `coin-act` | 42 | 660 | 55630 | 27815 (0.500) | 10630 (0.191) | 4628 of 21273 | 77 | 1642 of 1680 |
| `seed-shift` | 42 | 660 | 55630 | 27246 (0.490) | 11742 (0.211) | 631 of 19934 | 132 | 1624 of 1680 |
| `zero-pulse` | 42 | 660 | 55630 | 0 (0.000) | 0 (0.000) | 0 of 0 | 0 | 945 of 1680 |

| Arm, against `engine` | Metric | Arm | Engine | Difference | 95% interval | Scenes higher / lower | p | Holm p | Separated |
|---|---|---|---|---|---|---|---|---|---|
| `decision-only` | callRate | 0.631 | 0.495 | 0.136 | [0.101, 0.172] | 40 / 0 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `decision-only` | speechRate | 0.225 | 0.218 | 0.007 | [0.004, 0.011] | 32 / 8 of 42 | 2.0e-5 | 2.4e-4 | yes |
| `decision-only` | signalPassRate | 0.969 | 0.967 | 0.002 | [0.000, 0.004] | 3 / 0 of 42 | 0.251 | 1.000 | no |
| `provider-blind` | callRate | 0.497 | 0.495 | 0.003 | [-0.001, 0.009] | 12 / 10 of 42 | 0.324 | 1.000 | no |
| `provider-blind` | speechRate | 0.225 | 0.218 | 0.008 | [0.004, 0.012] | 22 / 1 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `provider-blind` | signalPassRate | 0.968 | 0.967 | 0.000 | [0.000, 0.001] | 1 / 0 of 42 | 1.000 | 1.000 | no |
| `inhibitions-off` | callRate | 0.580 | 0.495 | 0.086 | [0.065, 0.107] | 40 / 0 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `inhibitions-off` | speechRate | 0.263 | 0.218 | 0.045 | [0.032, 0.059] | 39 / 2 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `inhibitions-off` | signalPassRate | 0.967 | 0.967 | -0.000 | [-0.002, 0.002] | 1 / 1 of 42 | 1.000 | 1.000 | no |
| `always-act` | callRate | 1.000 | 0.495 | 0.505 | [0.462, 0.550] | 42 / 0 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `always-act` | speechRate | 0.301 | 0.218 | 0.083 | [0.066, 0.101] | 38 / 4 of 42 | 1.0e-5 | 1.8e-4 | yes |
| `always-act` | signalPassRate | 0.966 | 0.967 | -0.001 | [-0.003, 0.000] | 0 / 2 of 42 | 0.500 | 1.000 | no |
| `coin-act` | callRate | 0.500 | 0.495 | 0.005 | [-0.038, 0.050] | 18 / 24 of 42 | 0.811 | 1.000 | no |
| `coin-act` | speechRate | 0.197 | 0.218 | -0.020 | [-0.034, -0.005] | 10 / 31 of 42 | 0.010 | 0.115 | no |
| `coin-act` | signalPassRate | 0.980 | 0.967 | 0.013 | [-0.011, 0.040] | 4 / 3 of 42 | 0.391 | 1.000 | no |
| `seed-shift` | callRate | 0.495 | 0.495 | 0.001 | [-0.001, 0.003] | 23 / 18 of 42 | 0.453 | 1.000 | no |
| `seed-shift` | speechRate | 0.219 | 0.218 | 0.001 | [-0.002, 0.003] | 22 / 19 of 42 | 0.475 | 1.000 | no |
| `seed-shift` | signalPassRate | 0.968 | 0.967 | 0.001 | [-0.000, 0.003] | 2 / 1 of 42 | 0.500 | 1.000 | no |

| Arm, against `engine` | Runs paired | Runs whose failed signals differ | Scenes with such a run |
|---|---|---|---|
| `decision-only` | 660 | 7 | 3 |
| `provider-blind` | 660 | 5 | 1 |
| `inhibitions-off` | 660 | 9 | 3 |
| `always-act` | 660 | 7 | 3 |
| `coin-act` | 660 | 56 | 8 |
| `seed-shift` | 660 | 8 | 3 |

