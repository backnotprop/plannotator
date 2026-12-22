# The first minutes after an update

`scripts/inbox-perf/start.ts` (README, "After a restart") on a lopsided world: about 1,750 threads, 48,000 messages, 174,000 stored lines, 220 MB of messages and questions, 800 ghost-thread messages nobody took. Forty polling sessions, two windows, three stand-in linked machines and an open thread all connect at once; 200 messages were written after the index. Apple silicon Mac in use by other work; load average beside each run. (The committed `lopsided` preset is the same shape with rounded numbers.)

"Before" starts with an index another version wrote, as after every update that changed the store. "After" starts with one this version wrote.

## Three minutes, runs taken in turn

| run | load | server ready | list answered | blocked | longest block |
|---|---|---|---|---|---|
| before 1 | 9.1 | 1.38 s | 2.49 s | 6.8 s | 1,100 ms |
| after 1 | 5.1 | 0.57 s | 1.70 s | 6.0 s | 289 ms |
| before 2 | 8.6 | 1.47 s | 2.76 s | 8.1 s | 1,177 ms |
| after 2 | 5.1 | 0.55 s | 1.67 s | 4.7 s | 271 ms |
| before 3 | 6.1 | 1.43 s | 2.65 s | 6.7 s | 1,148 ms |
| after 3 | 7.0 | 0.52 s | 1.45 s | 4.8 s | 256 ms |

Up to 0.5 s of "list answered" was the harness reading its own world; fixed before the runs below.

## Fifteen minutes, one run each

| | load at start | list answered | first 3 min blocked | first 15 min blocked | longest block |
|---|---|---|---|---|---|
| before | 9.5 | 2.23 s | 7.6 s | 29.3 s | 1,381 ms |
| after | 7.6 | 0.97 s | 4.6 s | 22.2 s | 270 ms |

The index only changes the start: about 1 s of blocking and the longest block. After minute 1 both runs do the same work, 1.1 to 2.1 s blocked a minute, so the rest of the 15-minute difference is the machine's load, not the change.

## Compaction and index saves

They run in children from minute 11 on. Minutes 10 to 14 blocked 1.4 to 2.1 s each, the minutes before them 1.2 to 2.0 s; longest block 104 ms. They do not stack up on the loop, so their timing was left as it is.

## The compiled binary, end to end

Two binaries of this branch, the second with one more line in `store.ts` (another shape). The first runs, its file is replaced by the second, messages keep coming, it is stopped and the second starts.

| | index at the restart | store loaded | list answered | messages |
|---|---|---|---|---|
| main | the old version's: not used | 1,060 ms | 1,727 ms | 220 of 220, once each |
| this branch | the new version's, written 54 s after the swap | 64 ms | 548 ms | 156 of 156, once each |
| stopped 5 s after the swap | the old version's: not used | 853 ms | not compared | 19 of 19, once each |
| the writer killed mid-write | the old version's: not used | 824 ms | 1,320 ms | 206 of 206, once each |

The running Inbox notices a swapped binary at its next one-minute look, so a restart in the first minute starts as before.
