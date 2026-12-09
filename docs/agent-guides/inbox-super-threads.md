# Super Threads

Super Threads bring external event streams (Step 1: GitHub notifications, every event, no AI) into the Plannotator Inbox without flooding the main message store or notification channels. Bun-only (no Pi server mirror).

## Experimental switch

Gated behind the experimental switch `super` (`PLANNOTATOR_EXPERIMENTAL=super`, config.json `experimental.super`, off by default; Settings → Capabilities → Experimental). While off:

- Every `/api/inbox/super` and `/api/inbox/super/*` route answers `404 { error: "Super threads are off on this computer.", code: "super_threads_off" }`.
- Nothing polls, nothing drains pending events, and nothing emits `event: super-counts` frames.
- Turning the switch off pauses the in-memory pacer immediately while leaving durable pending items on disk so turning it back on resumes cleanly.

## Records and isolation from Routines

Super Threads grow out of `InboxScheduledThread` in `scheduled.jsonl` by adding optional fields (`packages/core/inbox-super-types.ts`, re-exported through `@plannotator/core/inbox-types` so core's export map stays unchanged):

- `triggers[]`: non-empty list of event triggers (`{ kind: "github", repos?, reasons?, poll_seconds? }`).
- `reach`: `"every"` (every event surfaces directly via pacer) or `"needs_me"` ("An agent curates").
- `curator?`: reading-agent target when `reach === "needs_me"` — either `{ kind: "session", host, session, name? }` (existing connected session) or `{ kind: "launch", agent, model?, effort?, folder }` (fresh background launch per event, matching New message and Routines).
- `prompt`: the person's "Bring me" criteria when `reach === "needs_me"`.
- `grouping`: `"rolling" | "per_item" | "per_day"` (default `"per_item"` for GitHub).
- `icon?`, `goal?`.

Routines (`packages/server/inbox-scheduled.ts`) and Super Threads (`packages/server/inbox-super.ts`) share `scheduled.jsonl` and the single 30-second clock, but stay strictly isolated by `Array.isArray(record.triggers) && record.triggers.length > 0`: neither lists, reads, or mutates the other's records.

## "An agent curates" (`reach: "needs_me"`)

- **Model (`packages/server/inbox-super-curate.ts`)**: incoming events are NOT threads yet. They enter a durable `waiting_curate` queue in `state.json`, subject to a sliding 60-events/hour cap per Super Thread (overflow stays queued as `counts.waiting`, never dropped).
- **Two handoff paths**:
  - **Existing connected session (`curator.kind === "session"`)**: batches events and delivers them at most once a minute (`SUPER_CURATE_SESSION_BATCH_MS = 60_000`) through `superCurateWakes` (bridge poll wakes, zero fake Inbox threads) or `launch.deliver`.
  - **New agent per event (`curator.kind === "launch"`)**: starts a fresh ephemeral background agent via `launch.startEphemeral` (capped at 3 concurrent starts per Super Thread) with the saved `agent`, `model`, `effort`, and `folder`.
- **Verdicts (`POST /api/inbox/super/verdict`, CLI `plannotator inbox bring|quiet <event-id> --why "..."`)**: only `"bring"` and `"quiet"` are accepted (no outward send). `bring` surfaces a real Inbox thread with the agent's one-line reason (+ optional summary/draft); `quiet` appends the full event (`body`, `author`, `repo`, `url`, `reason`) to the sidecar day-file ledger with zero writes to `InboxStore`. Retries are idempotent.
- **Window "Bring to Inbox" (`POST /api/inbox/super/:id/quiet/:eventId/bring`)**: promotes any quiet ledger entry into a real Inbox thread idempotently and records `promoted_thread_id`.
- **Fail-safe guarantee**: if the target session is disconnected, launch is off/unavailable/untrusted/fails, or an in-flight ticket goes undecided for 10 minutes (`SUPER_CURATE_TIMEOUT_MS`, persisted across restarts), the event is surfaced into the Inbox as-is so nothing is ever lost or silently hidden.
- **Prompt seam (`packages/server/inbox-super-curate-prompt.ts`)**: keeps all reading-agent prompt text in one isolated module (provisional until the owner approves the wording card).

## Polling, sidecar EventLedger, and pacing firewall

- **GitHub poller (`packages/server/inbox-super-github.ts`)**: resolves credentials asynchronously (`GITHUB_TOKEN` / `GH_TOKEN`, else async `Bun.spawn(["gh", "auth", "token"])` with 4s timeout, 5-min TTL cache, single-flight dedupe, and 401 invalidation). One shared `GET /notifications` fetch per tick fans out to all enabled GitHub Super Threads, sending `If-Modified-Since` (304 spends 0 rate-limit points), `redirect: "manual"`, same-origin `Link: rel="next"` pagination (up to 3 pages), honoring `X-Poll-Interval` without clamping below GitHub's floor, and preserving `Last-Modified` on HTTP or JSON errors. All untrusted GitHub text is escaped before markdown embedding, and URLs are restricted to `https://github.com/`.
- **Per-thread sidecar ledger (`packages/server/inbox-super-ledger.ts`)**: lives under `<dataDir>/inbox/super/<id>/` (`state.json` + `YYYY-MM-DD.jsonl`, 30-day retention) plus `<dataDir>/inbox/super/sources.json` for shared source cursors. Unchanged dedupe hits update `state.json` only (zero JSONL appends). `counts.today` rolls over on the local calendar day. `listQuiet` reads backwards from file tails in 64 KB chunks and defaults to `verdict === "quiet"` only. Deleting a Super Thread removes its ledger directory.
- **Restart safety**: durable `pending` items are persisted in `state.json` **before** advancing the shared `Last-Modified` cursor and are resumed on boot (`resumePending()`).
- **Write-budget pacer (`packages/server/inbox-super-pacer.ts`)**: enforces at most 1 `InboxStore` write every 2 seconds globally and at most 1 write every 10 seconds per Super Thread. `>= 5` distinct queued items for one Super Thread collapse into a single deterministic digest line (capped at 30 entries with `+N more`) without overwriting per-item thread links.
- **Store & notifications**: `InboxStore.writeSuperLine` writes surfaced events with `super_event` metadata and `author: { kind: "agent", host: "<source>", session: null, name }`. Unbound Super Threads file under a `hidden: true` project named for the event's repo (or source), excluded from `listProjects()` and `inboxProjectLabels` clash resolution. `per_item` threads leave `thread_name` unset so PR/issue titles render directly. Phone pushes (`inboxPushKind` / `inboxPushSummary`) are suppressed for `super_event` messages. `event: super-counts` SSE frames coalesce to at most once every 10 seconds without touching `InboxStore` or `rowsMemo`.
