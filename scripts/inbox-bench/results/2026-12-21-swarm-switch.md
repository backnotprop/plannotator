# Waiting ghost-thread messages and the Swarm switch

main (with #6112) → this branch. Each look for waiting messages asked the config whether Swarm is on once for every tag of every undelivered ghost-thread message; now once a look.

## One pass (`scripts/inbox-perf/ghost.ts`, 5,000 threads, load about 6)

| Undelivered ghost messages | Wake pass | One poll | Config reads a wake pass |
|---:|---:|---:|---:|
| 0 | 0.2 → 0.2 ms | 0.05 → 0.06 ms | 0 → 0 |
| 200 | 42 → 0.6 ms | 4.5 → 0.2 ms | 1,600 → 1 |
| 800 | 153 → 2.1 ms | 17 → 0.3 ms | 6,400 → 1 |

## A busy Inbox with 300 of them

40 polling sessions, two windows, 40 s a run, three interleaved pairs, load 5.6 to 8.2, file calls counted. Medians.

| | main | branch |
|---|---:|---:|
| Longest block | 993 ms | 266 ms |
| Loop blocked | 73.2% | 32.9% |
| List read p50 / p95 | 360 / 2,767 ms | 159 / 292 ms |
| Click p95 | 728 ms | 109 ms |
| CPU | 90% | 54% |
| `timer:codex-wake` a run | 11.3 ms | 0.4 ms |
| `timer:auto-send` a run | 25.0 ms | 0.7 ms |

An Inbox with no undelivered ghost messages gains nothing.
