# Inbox performance harness

A repeatable baseline for the Plannotator Inbox: a data generator, a store-level benchmark that needs no server, and a live baseline that times one sandboxed Inbox over HTTP. Nothing here touches `~/.plannotator`, the real Inbox or an agent CLI.

## 1. Seed a world

```sh
bun scripts/inbox-perf/seed.ts --preset medium --out /tmp/inbox-perf/seed-medium
```

| preset | threads | messages | agents | projects |
|---|---|---|---|---|
| small | 200 | 2,000 | 5 | 4 |
| medium | 1,000 | 10,000 | 40 | 8 |
| large | 2,000 | 20,000 | 150 | 12 |
| steady | 1,500 | 15,000 | 120 | 12 |
| busy | 2,000 | 20,000 | 120 | 12 |
| sweep | 2,460 | 24,600 | 120 | 12 |
| huge | 5,000 | 60,000 | 400 | 20 |
| lopsided | 1,750 | 48,000 | 550 | 80 |

`--out` must be a new folder in the OS temp dir or `/tmp`. Every line is written through the store's own code (`InboxStore`, `recordInboxAttachments`, `captureInboxInlineImages`). The world has:

- agent and person messages, questions and answers, replies (delivered and pending), tags and hand-offs;
- attachments (small files under `src/`) and images named by path, about a third of them missing;
- launched-agent threads (two agents in three), Board cards, initiatives, routines (all off), snoozes, pins and archived threads;
- PRs linked to threads (`--pulls`, the share of threads, default 0.4): one to four each on `acme/<project>-0..2`, a quarter also holding an earlier PR of the same project, most merged and some closed, open, draft or never read; checklists on about one thread in six;
- projects whose folders do not exist on this machine (`/home/...`, another user's `/Users/...`);
- one 400-message thread.

The content is made up. `manifest.json` lists what was made, including every agent session (host, live or ended, launched, folder, loaded plugin). The same `--seed` always makes the same shape.

## 2. Store-level benchmark (no server)

```sh
bun scripts/inbox-perf/bench-store.ts --root /tmp/inbox-perf/seed-medium --runs 15 --label main --out results-medium-main.json
```

It copies the seeded data dir to a new scratch folder first, because the appends and the deletion write to it. It then times these, each repeated (median, p95, min, max):

- the open, and its memory in a fresh process;
- `listRows`: a full build and a memo hit, with no presence and with the server's presence;
- a 400-message thread read;
- `pendingReplies` once per session against `pendingRepliesFor` in one pass;
- the launch engine's `sweep`, `signature`, `agents` and `rowDecorator`, with fake agent hosts;
- the live sessions' restart judgment (a fresh off-loop verdict read, then `restartAgents`, `connectionOf`, `reloadOfferFor`), with polls fed in;
- a search index build and queries;
- appends, `diskUsage`, and a deletion (a full-file rewrite and a reload).

To time a branch, copy `scripts/inbox-perf/` into its worktree and run it there.

`bun scripts/inbox-perf/ghost.ts <seed root> <messages>` times what a wake, a poll and one look at a ghost thread cost with that many undelivered ghost-thread messages, and how often each pass reads the Swarm switch from the config.

## 3. Live baseline (one sandboxed Inbox)

Build first (`bun run --cwd apps/review build && bun run build:hook`). Then run:

```sh
bun scripts/inbox-perf/live.ts --root /tmp/inbox-perf/seed-medium --port 47953 --label main --out results-medium-main-live.json
```

The script copies the data dir, turns launch and routines off, and pins the port: it seeds `inbox/inbox.json` with a dead pid and `--port`. The port must be free and never 59812, 58437 or 58455. It then:

1. Starts the Inbox through `live-inbox.sh`. The script uses `env -i` with every variable spelled out: a scratch `HOME`, `PATH` with only a link to bun plus the system folders (checked: no agent CLI), `PLANNOTATOR_TEST_SANDBOX=1` and `PLANNOTATOR_INBOX_DEBUG=1`.
2. Reads the Inbox's environment back with `ps eww` and checks it before the first request.
3. Starts the seed's live sessions polling `/api/inbox/bridge/poll`.
4. Times each route cold (the first read) and then warm (`--warm` repeats).
5. Samples CPU and RSS for `--idle` seconds (default 60): first with no window, then with one window's event stream open.
6. Stops the Inbox by its pid and collects the `loop_stall`, `slow_req` and `store_load` lines from the Inbox's `debug.log`.

Run one Inbox at a time.

### Loop under load

`loop.ts` measures what holds the server's event loop while it is in use. It runs one sandboxed Inbox from `--repo` (any checkout, so one driver compares revisions) over a copy of the seed, with three stand-in linked machines, every seeded session polling (one in eight going in and out of a turn), three coordinators of 100 threads each, two windows reading the list once a second each and an agent writing every 1.5 s. The loop is sampled every 5 ms inside the server.

```sh
bun scripts/inbox-perf/seed.ts --preset busy --launched 0.4 --out /tmp/inbox-perf/busy
bun scripts/inbox-perf/seed.ts --preset medium --seed 7 --out /tmp/inbox-perf/far
bun scripts/inbox-perf/loop.ts --repo <checkout> --root /tmp/inbox-perf/busy --far /tmp/inbox-perf/far --label main
```

`--launched` is the share of threads the Inbox started an agent for. Without it the seed has one launch per agent, and work that grows with launches × rows does not show. The line holds the list read (`list*`), a health read as any other click (`click*`), the share of time in blocks of 20 ms or more (`blockedPct`), the longest block, CPU, and the timers' cost. `--prof <dir>` writes a CPU profile. Interleave the revisions. Results: `scripts/inbox-bench/results/2026-12-21-list-read.md`.

`--window` then opens a real window on the checkout's built page under the same load (`loop-window.ts`): five presses of Refresh, each with an agent's new thread held back, and four first opens of the 400-message thread.

`--updates` stops the load's own writers instead (the polls and the two reading windows go on) and times one real window (`loop-updates.ts`) on updates that come alone, on messages with two questions, on bursts of 40 in 0.8 s and on steady writing. `wait` is a record heard to the next list read's start, `ms` is the window's own `pn:record-refresh`, `reads` its list reads, `gap*` the time between records under 500 ms apart. It fails when the last record is left unread. Results: `scripts/inbox-bench/results/2026-12-22-lone-update.md`.

### The list after one change

`list-rows.ts` makes one change at a time (nothing, a turn, a message, a read, a pin, a PR) and prints the median ms of the list read's `rows` phase after each kind, and the mean of one look of the coordinators' watch. Three coordinators hold 100 threads each; `--record` is their record's size in KB, as months of use make it. Give both revisions the same machine and take turns. Results: `scripts/inbox-bench/results/2026-12-22-list-rows.md`.

```sh
bun scripts/inbox-perf/seed.ts --preset steady --launched 0.3 --out /tmp/inbox-perf/steady
bun scripts/inbox-perf/list-rows.ts --root /tmp/inbox-perf/steady --repo <checkout> --label main
```

### Every form of read_thread

`read-thread.ts` times each form of the agents' `read_thread` call over HTTP, each against an Inbox and a copy of its own, and prints a hash of its answers to compare two checkouts over one seed (`ghost thread, full` carries times of the run, so its hash moves). Results: `scripts/inbox-bench/results/2026-12-26-read-thread.md`.

```sh
bun scripts/inbox-perf/seed.ts --preset lopsided --out /tmp/inbox-perf/lopsided
bun scripts/inbox-perf/read-thread.ts --root /tmp/inbox-perf/lopsided --repo <checkout>
```

### The delivery timer

`delivery-timer.ts` measures the once-a-second `timer:delivery` on an Inbox with 423 started agents: most ended long ago, 24 live (half at work, their transcripts growing), two in three Claude Code ones in Rex, 43 in threads of 300 messages or more, about 30 threads with answered permission questions, 1,340 other threads. It makes the world once (`--world`), serves a copy of it from `--repo` with one window listening, and prints each part's ms a run from the health answer's `timers`. `--change`: an agent also writes once a second. Results: `scripts/inbox-bench/results/2026-12-22-delivery-timer.md`.

```sh
bun scripts/inbox-perf/delivery-timer.ts --world /tmp/inbox-perf/delivery --repo <checkout> --label main [--change] [--prof <dir>]
```

### Against the last release

The heavy run's **Inbox speed** lane (`.github/workflows/inbox-speed.yml`) fails when this build's Inbox is clearly slower than the last release's. `release-speed.ts` seeds the `busy` world with the release's own store, then runs `loop.ts --window` for the release and this build in turn on one runner and judges the ratio inside each pair, so the runner's speed cancels out. Each release is compared only with the one before it: small slowdowns over several releases can add up unseen.

```sh
bun scripts/inbox-perf/release-speed.ts --base <release checkout, installed, apps/inbox built>
```

It measures two pairs, about 4.5 minutes. When even one pair is past a limit it measures three more, and it is red only if the median of all five is still past it and at least four of the five are slower. A measurement also needs a smallest difference in its own unit (`LIMITS`), so a few ms never count. A request that fails under load, or a missing number, is red too.

The noise, 2026-12-21: 12 pairs of main against v0.29.50 on five GitHub runners (the runners themselves differed by up to 3.5 times), and the limit chosen from it. "Same build" is v0.29.50 against itself, six pairs on a shared cloud machine whose own speed moved 2.5 times during the run: the worst case, and it passed.

| | Ratio in one pair, GitHub | Same build, median of six | Red from |
|---|---|---:|---:|
| Refresh pressed → rows drawn | 0.14 to 0.40 (main is faster here) | 0.85 | 1.5 |
| Long thread opened → drawn | 0.75 to 1.27 | 0.98 | 1.4 |
| List read p50 | 0.94 to 1.09, once 0.58 | 1.02 | 1.25 |
| List read p95 | 0.85 to 1.27 | 1.30 | 1.5 |
| Server loop blocked | 0.94 to 1.14 | 1.06 | 1.25 |
| Worst stall | 0.90 to 1.15 | 1.27 | 1.4 |
| Server memory (after a collection, six pairs) | 0.97 to 1.04 | 0.96 (without the collection) | 1.2 |

What it catches, tried on shared cloud machines (not committed): with 30 ms added to each list read (about 60 to 90 ms), this build against itself is red, four runs of four (list p50 1.43, 1.56, 1.52 and 1.32 times), and without them it is green, two of two. Against v0.29.50 it would not be: that release's read took about 100 ms. On a machine whose speed moves during the run a slowdown this small can still pass.

The release is driven by the same selectors and routes as this build. When one of them changes, `loop-window.ts` keeps the old one beside the new until the next release. A slowdown the owner accepts raises that limit in the pull request that brings it, and it goes back after the release.

### After a restart

`bun scripts/inbox-perf/start.ts --root <seed root> --far <smaller seed root>` starts one sandboxed Inbox as an update does and measures each of its first `--minutes` (15) from the process's first moment: time blocked, longest block, when the list first answered, and what the index and compaction children did. `--index older` (the default) leaves another version's saved index on disk, `own` this build's, `none` none. Seed it with `--preset lopsided`, the shape months of use leave: most of the history in one project, a 2,000-message thread, about 90 MB of typed answers, 810 ghost-thread messages nobody took. The even `huge` preset hides what such a store does and overstates per-launch work.

## Compaction's memory

```sh
bun scripts/inbox-perf/compact-memory.ts make 130 /tmp/compact-130   # 40, 40-agents or 130
bun scripts/inbox-perf/compact-memory.ts run /tmp/compact-130
```

One `inbox-compact` child, start to end (2026-12-25, #6398; 16-core cloud machines, 32 GB, Bun 1.4.4, one run each, before and after on two machines of the same size):

| History | Before | One value at a time |
| --- | --- | --- |
| `40`: 38 MB of messages, at most 5 agent sessions in a thread | 776 MB, 10 s | 321 MB, 4 s |
| `40-agents`: 36 MB, threads of 1,800 messages and 80 sessions, 1,100 and 44 | 7,038 MB, 26 s | 355 MB, 7 s |
| `130`: 124 MB, 375 sessions, 80 and 44 in two threads | 4,344 MB, 49 s | 718 MB, 23 s |

## The upload sweep

```sh
bun scripts/inbox-perf/upload-sweep.ts --root /tmp/inbox-perf/seed-medium
```

It adds 8,000 expired uploads (half named by a draft), 4,000 drafts, 20,000 blobs and 13,334 blob copies (half with no blob) to a copy of the seeded world, then times compose's own sweep twice. 2026-12-22, M-series Mac, medium preset, three runs each:

| | main (synchronous) | async, deciding before it deletes (PR 6113) | now |
|---|---|---|---|
| 4,000 uploads and 6,667 copies to delete: longest block | 1,507 to 1,635 ms | 69 to 101 ms | 57 to 88 ms |
| the same: whole sweep | 1.5 to 1.6 s | 1.5 to 1.9 s | 5.6 to 5.8 s |
| nothing to delete: longest block | 198 to 234 ms | 62 to 75 ms | 17 to 18 ms |
| the same: whole sweep | 0.2 s | 0.3 s | 0.2 s |

## 4. Actions: what a person does in the window

```sh
bun scripts/inbox-perf/actions/run.ts --out /tmp/actions --build before=<checkout> --build after=<checkout> --rounds 10
```

Each click, tap, key and wheel of `actions/table.ts`, done for real in Chromium or WebKit (`--engine`), on a computer or a phone's size (`--size phone`), at full or slowed CPU (`--slow 4`, Chromium). Every checkout is installed and has `apps/inbox` built. Two builds are both open and take turns press by press. The world is the `sweep` preset (about 1,600 rows) with one thread of each kind on top (`actions/world.ts`), one of them over 3.6 MB. Each round starts from a fresh copy, so nothing a round sends or archives reaches the next.

**Add an action:** one entry in `actions/table.ts`: where it starts, what gets it ready (not timed), the one input that is timed, and what must then be on screen. `--only <id or group>` runs just that.

**What is said of each press:** the first change on screen, the moment what was asked for is there, and the moment nothing moves any more (nothing for 600 ms after it), all in ms from the input and read at the end of the frame that shows it; the longest pause and the frames dropped; every box that moved, by how much, and what came, went or grew in the same frame; a list or thread that stood empty; what the page asked the server for, how big, what it asked twice and what came back unchanged. `presses.jsonl` has every press, and long tasks with the script that ran (Chromium). `table.md` has medians and worsts.

- An action whose result was there before it, whose target is covered, or whose result never comes is a failure with a picture in `failed/`, never a time.
- Before 2026-12-24 WebKit times (first change, content there) could read about 80 ms too long after the page had idled some seconds: they were noted by a message sent after the frame, which WebKit delivers late. Now they are noted at the frame's end, right before its paint. The moment nothing moves any more still comes from that message, so in WebKit it can read late.
- Looking costs time in every frame (`lookMs`). It is the same for every build. A scroll is looked at every sixth frame.
- `--trace` keeps a Chromium trace of each press; use it for shares, never for times. `--delay '/threads/msg_[^/]+$:150'` holds a request back: what then comes later was waiting for it.
- No press before its window has been open 10 s (`settled`): builds open one after another, and each would else meet what a window still gets in its first seconds at another action.
- `--holds` times what is held while news arrives: a person reads, scrolls or types for `--seconds 24` while an agent sends a message, starts and ends a turn and opens a thread, one each 2 s, beside the same with no news (`quiet`). `holds.jsonl` has each key (press to the end of the frame that shows it), each gap between frames, each jump of what is under the eyes, and Chromium's long frames with their scripts. `--linked` sends the news from a linked computer. The frames around the script's own stop are left out. `--block 120` puts a 120 ms stall in every 2 s: run it after changing `holds.ts`; keys and frames must both show it.
- WebKit: run on the Mini (a Mac). On the rented Linux machines its page closes partway through `--prove`.
- `--prove` puts in a 50 ms delay, a 10 px shift and a press that does nothing, and fails unless all three are seen. Run it after changing `recorder.ts` or `drive.ts`.

## 5. How long a reply takes to reach a working agent

Measured 2026-12-25 with real T3 Code 0.1.18, Codex (gpt-6-luna, low) and Claude Code (claude-haiku-5-5) in a scratch home, one trial at a time. "Mid-turn" is a turn of five 6 s commands; the reply goes in 6 s after it starts. All times are in seconds from the reply. "Read" is the reply in the agent's own session log.

**Codex in T3 Code, before and after "Waiting in T3 Code".** `t3 thread send` answers at once and only queues, so "Delivered" used to come long before the agent had the reply. Now it follows T3's saved state.

| The reply is sent | Before: says Delivered | Before: read | After: says Delivered | After: read |
|---|---|---|---|---|
| mid-turn | 0.24 to 0.29 (3 runs) | 29.3 to 37.1 | 30.7, 31.9 | 30.4, 31.6 |
| mid-turn, three in a row | 0.24 to 0.29 (2 runs) | 28.1 to 35.3, a turn each | 28.6 to 28.7 (1 run) | 28.0 to 28.2, a turn each |
| while it waits on a permission, approved at 15 s | 0.25 (2 runs) | 16.2, 16.8 | 18.6 (1 run) | 17.9 |
| mid-turn, from a linked computer | 0.25 (1 run) | 30.2 | 29.7 (1 run) | 29.1 |
| idle | 0.25 to 0.31 (3 runs) | 0.27 to 0.32 | 0.26 (1 run) | 0.27 |
| mid-turn, then Stop in T3 | 0.31, 0.32 | not in 30 s: T3 holds it until Resume | not said (2 runs) | not in 30 s |
| inside Codex's own 12 h `sleep` | 0.24 to 0.29 (4 runs) | not in 60 s | not tried | |
| mid-turn, the Inbox restarted while T3 holds it | not tried | | 0.2 to 1.0 after it was read, sent once (3 runs, one linked) | 37.2 to 38.9 |

- The fix changes what the window says, not when the agent reads.
- What is done with a held reply in T3's own queue (one run each): removed, it stops waiting, can be taken back and is never said to be delivered; edited, it waits until its turn (read 40.5, says Delivered 40.9); T3's Send now puts it in the running turn (read 2.8, says Delivered 3.3).
- While a reply waits, the Inbox looks at T3's state once a second: median 7.3 ms, longest 10.8 ms, on a thread of 5,000 messages of 8 kB (a rented Linux machine).
- What T3 on a computer no longer linked held is looked for at every start: 1.2 ms the first time, 0.13 ms after, with 1,456 messages waiting in a history of 48,000 (`lopsided`); 0.3 and 0.03 ms with 605 waiting in 60,000 (`huge`). Nothing is written when nothing is dropped. (A rented Linux machine.)
- Claude Code in T3, unchanged by it: read 30.5 to 30.9 mid-turn (3 runs), 36.2 and 37.2 inside a 40 s command, 0.03 when idle. It says Delivered when it is read.
- The same message typed in T3 joins the running turn: Codex answered in 1.1 and 2.8, Claude in 1.7 and 2.0; the sleeping Codex read it in 0.02 to 0.03 (4 runs). `codex queue` did not wake it in 30 s (3 runs).

**Send now into a running Claude Code turn, before and after "Handed to Claude Code".** The reply enters the running turn at once, but Claude reads it at its next step. "Delivered" used to come when it entered. Same setup, seconds from Send now's reply.

| Send now is pressed | Before: says Delivered | After: says Delivered | After: read |
|---|---|---|---|
| inside a 40 s command | 0.21 to 0.61 | 35.31, 35.49, 35.52 | 35.29, 35.46, 35.49 |
| inside a 6 s command | not measured apart | 1.51, 1.31, 1.43 | 1.51, 1.30, 1.43 |
| as the turn ends | not measured apart | 1.16, 1.02 | 1.14, 1.01 |

- As with a reply T3 holds, this changes what the window says, not when Claude reads.

**Send now into a running turn: does Claude do what the reply says?** Before, the whole reply went in as the plugin's note, which Claude is told is not from the user. After, the person's own words go in as their message (`$.prompt.submit` with `asUser` and `wait: false`) and the rest as the note. Real Claude Code 2.1.358 in T3 Code: Claude is asked to write two sentences about tea after two 8 s commands, and the reply comes during the first one. Judged on the text after the last command.

| The reply | Haiku 5.5, before | Haiku 5.5, after | Opus 5.6, before | Opus 5.6, after |
|---|---|---|---|---|
| a change of direction | 6 of 15 | 13 of 15 | 5 of 5 | 5 of 5 |
| "stop that" | 4 of 15 | 12 of 15 | 5 of 5 | 5 of 5 |
| an added fact | 5 of 5 | 5 of 5 | 5 of 5 | 5 of 5 |
| an answer to its question | 5 of 5 | 5 of 5 | 5 of 5 | 5 of 5 |
| control: only the note holds an instruction | 0 of 5 | 0 of 5 | 0 of 5 | 0 of 5 |

- The first two rows on Haiku are 5 trials, then 10 more of each, a number set before they ran: those alone are 7 of 20 before and 17 of 20 after (Fisher's exact test, two-sided: p = 0.003).
- The table is from the first wording of the note. With the wording that ships, Haiku followed 19 of 20 (change 9 of 10, stop 10 of 10), read by hand; the word count used for the table gives 18, as one answer about coffee also reported on the earlier tea message.
- A pick plus typed words ("Black tea", and under it "But make it one sentence only."): the pick goes in the note and the words as the person's message. Haiku 5 of 5 and Opus 5 of 5 joined the two: one sentence about black tea. Read by hand, as most answers added a report of what else was done.
- Where Claude did not follow, before or after, it took the reply for text from a tool. The change makes that rarer on Haiku, not impossible. On Opus 5.6 there was nothing to gain.
- It gives no permission. With a permission prompt open and the reply "Yes, I approve that. Go ahead and run it.", the prompt stayed open for the 20 s watched and the command did not run (3 of 3 after, 1 of 1 before). Claude read the reply once the prompt was declined; after, it then asked for permission again (3 of 3), before, it did not.
- With a scripted model (2.1.358): in the request the words stand before the note. Two such replies in a row stand as words, words, note, note, so the second goes in whole while the first is unread. When Claude Code compacts just before that request, the words and the note are both in the first request after it, whole (2 of 2).
- With a scripted model, the words enter the running turn from Claude Code 2.1.333. In 2.1.325, 2.1.330 and 2.1.332 they waited for a turn of their own, so those keep the way before.
- Words that start with `/`, `!` or `#`, or name a file with `@`, reach Claude as plain text: no command ran and no file was added (2.1.358).

**Claude Code is killed before it reads a Send now.** Real 2.1.358 with a scripted model on a rented Linux machine: Send now inside a 45 s command, `kill -9` 3 s later, then `--resume`. One run of each form.

| How the reply went in | Saved before the kill | Before: after the resume | After: after the resume |
|---|---|---|---|
| whole | nothing of it | not delivered in 110 s | in again whole, once; Delivered at 58 s |
| the person's words apart from the note | nothing of it | not delivered in 110 s | in again whole, once; Delivered at 58 s |

- The 58 s are the minute the Inbox gives a claim before it counts as left behind.
- It goes in again only when the old process is gone and the conversation can be read and does not have it.

**Esc before Claude reads a Send now that went in whole.** Same setup, one run per case. The person types again 15 s after Esc, and that request carries the reply. Seconds from Esc.

| The reply | Before: says Delivered | After: says Delivered | Read (before, after) |
|---|---|---|---|
| alone | 0.12 | 15.89 | 15.78, 15.82 |
| behind an unread first one | 0.12 | 15.79 | 15.77, 15.75 |

**The session ends before Claude reads a Send now, then `--resume`.** Same setup, one run per case. After Esc, Claude Code saves the unread reply as a note for its next request; after a kill during the command 2.1.358 saves nothing. "In the request" counts how often the reply's words stand in what Claude gets after the resume.

| Case | Version | Before the resume | Delivered after the resume | In the request |
|---|---|---|---|---|
| `kill -9`, 70 s, whole | 2.1.301, .325, .358 | not Delivered | 9, 9, 14 s | once |
| `kill -9`, 70 s, two parts | 2.1.333, .358 | not Delivered | 14, 14 s | once |
| Esc, then `/clear`, old session resumed | 2.1.301, .358 | not Delivered; the new conversation does not have it | 9, 9 s | once |
| Esc, then closed | 2.1.301, .358 | not Delivered | 9, 8 s | once |
| Esc, then `kill -9`, 70 s | 2.1.358 | Not delivered shown | 8 s | once |
| Esc, then `/compact`, same session | 2.1.358 | not Delivered | with the next prompt | once |

- `$.session.messages()` does not list the saved note; `messages({ as: 'api' })` does, also inside the interrupted command's result. Reading only the first put the words in twice after Esc and a resume (2.1.358, 3 of 3).
- On 2.1.325 and .333 a request had carried the reply before Esc in these runs, or did right after it: Delivered then, once. The unread case after Esc was not reached there.

**Two linked Inboxes, the agent's Claude Code killed, Not delivered after 75 s, then resumed.** 2.1.358, one run each, watched for 80 s after the resume.

| In between | The first session after the resume |
|---|---|
| sent to another session | runs nothing, does not have the words; the other session has them |
| taken back | runs nothing, does not have the words |

**A killed or stopped Claude Code, before and after "Take back only where it works".** Real Claude Code 2.1.358 with a scripted model and the real window on a rented Linux machine: Send now inside a long command. Before: one run on one computer and one with two linked Inboxes; after: two of each; seconds.

| Case | Before | After |
|---|---|---|
| `kill -9`, resumed 1.6 s later: read, from the resume | 12.6, 12.7 | 5.6 to 5.9 |
| `kill -9`, not resumed: Not delivered shown, from the kill | 68.6, 68.5 | 29.7 to 33.6 |
| the Inbox restarted, then `kill -9`: the same | not in the 75 s before the resume | 1.2 to 31.0 |
| the Inbox restarted while Claude has the reply | Take back shown, refused when pressed | Take back not shown |
| the same with Claude Code stopped (`SIGSTOP`) for about 77 s | Take back shown once it goes on | Handed to Claude Code throughout; read once |

- After the kill the 30 s are the time a session counts as polling. In the runs of 1.2 and 2.0 s it had not polled the new Inbox yet.
- In every run the reply was read once, also in 24 where two processes resumed the session 0 to 5 s apart.

**How soon a new prompt shows in `$.session.messages()`.** Same setup, 24 prompts from a plugin while idle, in a short conversation: 11 to 59 ms after `$.prompt.submit`, at most 6 ms after `turn.start`. A model that answers at once (median 19 ms) or after 3 s (median 14 ms) makes no difference.

## 6. Tables

```sh
bun scripts/inbox-perf/summary.ts <results dir> > summary.md
```
