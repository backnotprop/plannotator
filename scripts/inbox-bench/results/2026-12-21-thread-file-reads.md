# File calls on the Inbox server's own thread

main `c6d3cd39b9` → this branch. One seeded Inbox: 5,000 threads, 60,000 messages, 1,750 launched agents, 40 sessions polling, two windows, three stand-in linked machines. 40 s a run, three pairs, interleaved on one Mac in use (load 5.5 to 15.7, most under 8). Every synchronous `node:fs` call was counted by its caller, which itself costs time, more where there are more calls. Medians.

| | main | branch |
|---|---:|---:|
| File opens a minute | 6,584 | 188 |
| `existsSync` a minute | 183,573 | 246 |
| Longest block | 281 ms | 134 ms |
| Loop blocked | 31.4% | 17.4% |
| List read p50 / p95 | 284 / 441 ms | 170 / 225 ms |
| Click p95 | 152 ms | 74 ms |
| CPU | 51% | 28% |

## A slow disk

The same, with 5 ms added to each `openSync` (a stand-in for a busy disk; the disk itself was not loaded). Three pairs.

| | main | branch |
|---|---:|---:|
| Longest block | 3,059 ms | 486 ms |
| Loop blocked | 83.6% | 15.0% |
| List read p95 | 3,687 ms | 222 ms |
| Click p95 | 2,670 ms | 63 ms |

## Where the calls came from

| Calls a minute on main | Caller |
|---:|---|
| 151,875 | is the data folder the default one, asked per launched Pi and OpenCode agent on every list read |
| 4,786 opens | who can take a thread (`/threads/:id/sessions`): read every thread of the project from disk |
| 1,002 opens | the launch a coordinator's held thread follows (gone too: its threads now stay in memory) |
| 256 writes and renames | `agents-first-seen.json`, written again on every list read past 1,000 sessions |

The second one runs only when a live session has no known project folder (its folder is gone, or its connection sent none). A quarter of the seed's sessions name a folder of another machine, so here it always runs; on a real Inbox it depends on such a session being live.

## First-seen alone

| Sessions | main, a read | branch | File writes in 15 reads |
|---:|---:|---:|---:|
| 900 | 0.10 ms | 0.11 ms | 0 → 0 |
| 1,100 | 4.9 ms | 0.13 ms | 15 → 0 |
| 1,750 | 34 to 41 ms | 0.21 ms | 15 → 0 |

The index answers "did this session write in this project" as the full read did: 37,660 session and project pairs of the seed compared, none different.
