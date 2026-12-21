# Inbox server loop stalls, December 20

Main at `a91fe39239` against `perf/inbox-loop-stalls`. The server ran from source in a sandbox (`PLANNOTATOR_INBOX_DEBUG=1`, launch off) on 8-CPU Linux hosts with Bun 1.4.4. The data was made by `scripts/inbox-perf/seed.ts`.

## The drive

938 threads, 9,000 messages, 120 agent sessions (20 polling), two 720-message threads with 192 files each. Each server life had a 60 s steady phase (one window, polls, one bridge event every 2 s), a burst, and another 60 s steady phase. The burst was 180 s in the first life and 300 s in the second, with a restart between them. Burst traffic was ten 8 KB tells a minute, 3 bridge events and about 5 polls a second, two windows reading the list every 2.6 s, the big threads and their files every 5 s, and an agent send every 4 s.

| Main | Idle host | 8 busy loops | 24 busy loops |
|---|---:|---:|---:|
| Worst `loop_stall`, ms | 108 | 372 | 576 |
| Stalls | 1 | 27 | 104 |
| List p95, ms | 123 / 140 | 315 / 342 | 595 / 779 |
| CPU, steady / burst | 5-8% / 12% | 2-8% / 8% | 3-10% / 11% |

Almost every stall was in `rows` (the list build). No stall of a second or more was reproduced. Competing load multiplies the list build's time, and the build is the longest piece of synchronous work. RSS grew from about 340 MB to 1.2 GB only under `--cpu-prof`. With `--heap-prof` it stayed at 335-368 MB through a 600 s burst, so the profiler's own buffer caused the growth.

## Profile (main, 300 s burst, 52 s busy)

Inclusive: list build 7.7 s (`listModel`, `listRow`), then `askerLive` 5.2 s. `askerLive` asks every wake for its launched sessions. Eight wakes each rebuilt a set from every launched root on each call (`store.launchedRoots` self 2.4 s), once per row and per poll. `launchesOf` filtered every launched root for each row's resume check. The work grows with launched threads × rows.

## The change

The launched-session sets and `launchesOf` are now read again only when `store.launchesVersion()` changes. That version moves with any line that touches a launched message. `loop_stall` now carries `cpu_ms`: the process's CPU time over the late tick. A value close to the stall means the Inbox's own work. A value far below means the machine did not run it. It counts every thread of the process, so it can exceed the stall.

## Store size and Dec 16 (403 MB store: 6,000 threads, 150,000 messages)

One host, each build twice, interleaved. Medians in ms (p95 in brackets).

| Route | Dec 16 `d1c58e41a3` | Main | Branch |
|---|---:|---:|---:|
| health | 0.2 | 0.2-0.3 | 0.2 |
| unknown route | 0.3-0.4 | 0.4 | 0.3-0.5 |
| thread list | 241-271 (274-312) | 304-326 (377-383) | 227-236 (263-277) |
| long thread | 16-20 | 18-19 | 17-19 |
| search, no match | 257-258 | 259-260 | 259 |

Trivial requests do not grow with store size. The list became about 20% slower after Dec 16. The branch is faster than Dec 16. The commit that slowed it is not found yet.

On the drive host, the branch's list p95 was 117 ms against 140 ms on main. That host was about 40% slower on the CPU benchmark.

## 42-minute soak under the live mix

Branch at `5d3441ea39`, one server life of 42 minutes. The mix: one window re-reads a 720-message thread with its patch stamp, plus that thread's files, 25 times a minute. It also reads two of the thread's sub-routes 49 times a minute and the list 34 times a minute. Ten sessions poll 177 times a minute, bridge events come 46 times a minute, two event streams are open, an agent sends every 4 s and a tell comes every 30 s. A preload sampled `process.memoryUsage` every 10 s and ran a full GC with JSC object counts at 5, 20 and 35 minutes.

| | Start (5 min) | End (42 min) |
|---|---:|---:|
| RSS, MB | 374 | 358 |
| heapUsed, MB | 130 | 135 |
| external, MB | 99 | 103 |
| Heap after full GC, MB | 130 | 134 |
| Full GC, ms | 61 | 47 |
| CPU per 5 min, % of a core | 10.0 | 8.0-10.7 |

There were 4 stalls, the longest 156 ms. From 5 to 35 minutes, the objects left after a full GC grew by 2,600 strings and 2,600 plain objects out of 459,000. Neither memory nor CPU climbed.

Thirteen windows, each with its own stream, re-read the list, their thread and its files 80 ms after every stream frame. Ten tells came in bursts of five over two minutes. In 16 minutes that gave 461 list reads a minute (p95 194 ms) and CPU of 15, 18, then 22% of a core. RSS stayed at 326-392 MB, and the longest stall was 233 ms.

The same soak under `--cpu-prof` shows what a growing heap does to this server. The profiler kept its samples on the JS heap, so objects grew from 2.1 to 11.3 million and heapUsed passed 2 GB. A full GC grew from 50 ms to 164 ms, then 466 ms. CPU climbed from 9 to 19%, and stalls grew to 36 in total (10.5 s). The longest was 1,713 ms with `cpu_ms` 4,575, because collection runs on several threads. That matches the live Inbox: 2 GB, stalls of seconds outside any request, and more than one core. The soak without a profiler does not grow, so whatever grows on the live Inbox is not in this mix. `loop_stall` now carries `heap_mb` and `rss_mb`, so the next live stall says whether the heap was large.
