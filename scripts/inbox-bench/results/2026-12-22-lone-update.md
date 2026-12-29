# An update that comes alone, December 22

`scripts/inbox-perf/loop.ts --updates` (its README section): one real window on the list of 1,641 threads, main `b4b2d16f7a` and the branch in turn, three pairs on each of two 16-core cloud machines. Median of the six runs' medians, lowest and highest in brackets, ms.

| | main | branch |
|---|---:|---:|
| Alone: heard → its list read starts | 81 (81 to 81) | 17 (17 to 17) |
| Alone: heard → drawn | 202 (147 to 262) | 119 (83 to 178) |
| A message with two questions: heard → drawn | 180 (146 to 223) | 123 (85 to 179) |
| One every 150 ms: last heard → drawn | 180 (141 to 216) | 184 (142 to 227) |
| One every 50 ms: last heard → drawn | 117 (102 to 150) | 124 (99 to 171) |

List reads, all six runs together:

| | main | branch |
|---|---:|---:|
| 150 updates alone | 295 | 319 |
| 90 messages with two questions | 168 | 166 |
| 30 bursts of 40 in 0.8 s, reads a burst | 8.6 (6 to 14) | 9.1 (5 to 13) |
| 1,200 at one every 50 ms | 495 | 488 |
| 360 at one every 150 ms | 355 | 355 |

No run left the last record unread. An update alone has about two reads on both sides: its own, and one for the agent's session moving (`deliveries`). The old pause was sometimes long enough to take the second with it, which is the 0.16 more a lone update.

## The two times

- 16 ms to gather: one write's records come 0.2 to 2 ms apart (medians of the 12 runs), 2 to 8 ms at the 95th percentile. The 8 ms tried first would cut some in two.
- 500 ms of quiet: a stream at one every 150 ms never has it, so it is read as before.

An earlier three pairs on a busier machine gave the same 81 → 17 ms wait, with the drawn time too noisy to compare. The first versions of this run listed a read only once it had ended, and stopped on both sides over a read still out; it now lists a read as it starts.
