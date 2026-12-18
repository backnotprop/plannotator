# Inbox benchmark

From the repository root with the team's offload CLI, run

```sh
OFFLOAD_SESSION=my-session scripts/inbox-bench/compare.sh v0.29.32 origin/main
```

Use a public upstream base and a compatible candidate commit. Boat downloads
the base and applies the binary Git diff for the candidate. One Linux machine
uses the same local driver for both. It builds both production Inbox
windows with their own lockfiles, then runs three pairs in sequence. The
second pair runs the candidate first to expose ordering effects. Keep
the machine's output.txt and host.json. Report the median of the three
RESULT lines per revision and size with the hashes and browser version.
Repeat small or inconsistent differences before attributing them to a patch.

For a navigation bisect, add `--navigation-only` after the two revisions.
It stops each pass when both the coordinator chat and a worker counter
have appeared, skipping the panel change, idle minute and memory samples.
Keep the same release as the first revision on each machine. Compare the
paired differences, including the range and direction across passes.
When a change appears, repeat on its immediate parent and the merge.

`--cpu=6` slows the page's CPU sixfold (`BENCH_CPU`) for any fixture.
`--pairs=8` runs eight pairs instead of three; `--size=xlarge` takes a
16-CPU machine.

The default is a coordinator with 1,000 workers. Append `--workers=20`
for a smaller coordinator. Use `--ordinary` for the default Inbox with
Projects off, 1,000 ordinary threads and one connected agent per thread.
That case measures the same interaction through Back, then spends its
idle minute on the Inbox list. The server checks the row count before
the run and `ordinaryRows` counts mounted rows after Back. All flags
also work with the single-pass driver below.

For one pass inside the Linux image with Bun, Node 24 and the pinned Playwright Chromium installed, run

```sh
bun install --frozen-lockfile
bun run --cwd apps/inbox build
bun scripts/inbox-bench/run.ts
```

Each desktop (1440 × 900) and phone-sized (390 × 844) run has a fresh scratch
home, data store, Bun Inbox server and headless Chromium profile. Both use
loopback at native CPU speed. This exercises the responsive window without
simulating touch, a mobile CPU, a paired device or a mobile network.

By default the coordinator holds 1,000 threads with 20 messages and two checklist steps
each. There are also its chat and one ordinary thread from the last worker
so there is always an Inbox row to open and return to. The coordinator and
each worker poll the real bridge once. Only the session clock is fixed so
they stay connected without 1,001 agents polling in the background. This
measures a populated window. Concurrent agent throughput needs a separate test.

- Timings in ms include driver dispatch through the frame after the requested
  element is visible. This gives Chromium an opportunity to paint. It does
  not measure physical display latency.
  Inbox starts at navigation to the running server. Thread and coordinator
  require a rendered message. Back uses browser history and requires the
  original list row and the thread pane gone.
- `coordinatorMs` ends at the reachable chat message. `rowsAtChat` counts
  mounted worker rows on that frame, including any offscreen rows.
  `chatAndRowMs` ends after the same chat and the first visible worker
  counter. On phone this includes opening Threads. `rowsAtWorker` is the
  mounted count at that point. Compare both times when the order of
  rendering changes.
  From the click, in the page, `chatFrameMs`, `firstRowMs` and
  `countFrameMs` end in the animation frame callback that first finds the
  chat message, a worker row (any count) and a worker's `0/2` in view. That
  frame paints them next; neither its layout and paint nor work queued
  after it is counted. `gridStartMs` and `gridListMs` are the start and
  end of the list read with Grid's fields (`grid=1`) that fills the counts;
  `gridReads` counts those reads finished by then.
- Typing uses Chromium text insertion, one character at a time in the reply
  field, with a 60 ms pause between samples. P50 and P95 are nearest ranks
  over 20 insertions. The draft is never sent.
- `stepMs` starts at a worker's MCP steps POST and ends when the open
  checklist shows the new active step. A second POST measures `panelStepMs`
  until the first visible worker in the coordinator advances from 0/2 to 1/2.
  A successful write without a visible update in 15 seconds records
  `panelTimeout` and the counter text. Do not count that as a timing.
  On phone the sidebar opens before timing coordinator navigation. The
  message must be reachable through the closing drawer. Threads opens
  before timing the panel update.
- The coordinator runs leave Threads visible during idle. Busy ms is the renderer main
  thread's TaskDuration delta. Memory is retained JS heap in MiB after two
  forced collections before and after idle, plus DOM node count before idle.
  Collections are outside the idle interval. This excludes native memory,
  GPU and server processes. Raw CDP keeps Network disabled to avoid retaining
  copies of every response.

[Freeze results and raw samples](results/2026-12-15-freeze.md) cover all
three cases against v0.29.32. The [first pass](results/2026-12-15.md)
precedes the render and panel changes.

## History benchmark

`--history` measures opening, reopening and switching threads over a large
made-up history instead of the coordinator:

```sh
OFFLOAD_SESSION=my-session scripts/inbox-bench/compare.sh origin/main <candidate> --history
```

The store is `scripts/inbox-large-store.ts`'s worst case (4,000 threads,
30,000 messages, about 3,000 listed; a 3.5 MB list answer) plus one thread of
1,200 messages, one with six 8 MB pictures, six probe threads that end on an
open question (so they stay listed once read) and three opened only after a
reopen. One browser profile runs the whole pass (`history-window.ts`), at
1440 × 900:

| Key | From → to |
|---|---|
| `openMs` | navigation in an empty profile → the first list row in view |
| `switchUnseenMs` | click on a row never opened → its first message in view |
| `longUnseenMs`, `picturesUnseenMs` | the same for the long thread and the pictures |
| `switchSeenMs` | click on a row opened a minute before, in this page |
| `agentLineMs` | an agent's `send_message` to the open thread → its line in view |
| `reopenMs` | the page left for `about:blank`, then opened again → the first row |
| `reopenThreadMs`, `reopenLongMs` | the same, opened at `#thread=<id>` → its first message |
| `switchSeenEarlierMs`, `picturesSeenEarlierMs` | after a reopen: a thread opened before it |
| `switchChangedEarlierMs` | after a reopen: a thread opened before it that an agent wrote in meanwhile |
| `switchUnseenAfterMs` | after a reopen: a thread never opened |

Each sample also notes `blank` (frames where a thread pane is in view with no
message drawn), `jumpPx` (how far the topmost drawn message moved in the
second after it appeared), `shift` (layout shift), `longMs` (long tasks),
`lateChanges` (changes in the pane in that second), and `reads`: every
`/api/inbox/` request that started before the content was drawn, as
`[route, start, server wait, end, KiB]` in ms from the action. The RESULT line
holds medians (sums for `blank`, maxima for the rest). `BENCH_PROFILE=1`
prints a CPU profile of one switch, the long thread and one reopen (keep
names in the build for readable frames); `BENCH_CONTEXTS=1` names the React
context values that change in those same actions; `BENCH_CPU=4` slows the CPU; `BENCH_NET=60,20` (or `compare.sh ... --history --net=60,20`) gives the page a
60 ms round trip and 20 Mbit/s, as over Tailscale or a hosted Inbox;
`BENCH_SMALL=1` seeds 300 threads for a quick check; `BENCH_THREADS=50` (`--threads=50`) seeds that many
threads, an ordinary Inbox; `BENCH_FRAMES=1` (`--frames`) opens a 1900 × 1000 window with the sidebar closed and
prints `FRAME` lines (a JPEG every 200 ms) of the second reopen, a thread-link reopen and a switch. `--cpu=4` is
`BENCH_CPU=4`; `BENCH_VIEW=list` (`--view=list`) starts the Inbox on Simple list.
`BENCH_CHAT=1000` (`--chat=1000`) replaces the pass with four cold opens of caught-up coordinator chats of that many
reports, a new one each time, from the sidebar with the site's storage cleared (`--chat=1000:200`: the last 200 not
seen yet), then 20 keys typed in its reply box at once: `chatMs`
(press to a chat message in view), `chatGapMs` and `chatMissed` (longest frame gap and missed frames through 300 ms
after it), `chatInitialKiB` (decoded chat reads before then), `chatRows` and `chatUnbuilt` (articles, and those still empty, then), `chatDoneMs` (no unbuilt older row left),
`chatKeyMs` and `chatKeyBackfillMs` (each key's wait, and only those pressed while older rows were still unbuilt).

Boat machines differ by up to 5× in CPU speed (`host.json`'s
`sha256_256mb_ms`): compare revisions only within one job. The same build run
twice in one job gives medians within about 7% of each other.
