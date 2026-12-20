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
