# The Priority view (2026-12-21)

5,000 threads, 177 of them ranked, 1,446 rows in the view; a compiled Inbox and Chromium at 1900 x 1000 on one Mac, runs of the two builds interleaved. Before: main at 30eaeccb92.

| | Before | After |
|---|---|---|
| List read over HTTP, median / p95 | 87.8-93.3 / 100-120 ms, 5.62 MB | 81.7-83.3 / 90-105 ms, 5.69 MB |
| New to Recent | 48 / 57 ms | 46-51 / 63 ms |
| New to Not seen | 54-56 / 61 ms | 55-59 / 63 ms |
| New to Needs you (before), Priority (after) | 52-53 / 60 ms | 71 / 84 ms |
| Back to New from it | 138-142 / 150 ms | 78-79 / 84 ms |
| Open a row's details | | 12-16 ms |

In the store (`bench-store.ts`, 25 runs, three interleaved rounds) the list read is 2.0, 3.7 and 4.6 ms before and 2.6, 3.7 and 3.7 ms after: no difference beyond the noise. The ranking is kept until a store line, a pin or a snooze changes it.

## The ranking after a memory sweep (2026-12-22)

`bench-store.ts`, the `medium` seed, 98 ranked threads, every thread out of memory, one message in an unrelated thread, then the ranking. 25 runs, three interleaved rounds of the two builds on one 16-CPU Linux machine. Before: 6fe8a78ee5.

| | Before | After |
|---|---|---|
| Threads read from disk | 100 | 0 |
| Ranking, median | 5.4, 5.8, 6.6 ms | 0.8, 0.6, 1.1 ms |
| Ranking, p95 | 7.8, 8.9, 10.9 ms | 1.2, 1.2, 1.9 ms |

An item's standing is kept until a line touches its thread or one it names.

Drawing every row of the view in the switch itself took 150 ms. It draws its first 60 rows, then the rest in small steps, as the list does when it opens.
