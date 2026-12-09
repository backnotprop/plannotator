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
- `reach`: `"every"` in Step 1 (`"needs_me"` is refused with `422 validation_error`).
- `grouping`: `"rolling" | "per_item" | "per_day"` (default `"per_item"` for GitHub).
- `icon?`, `goal?`.

Routines (`packages/server/inbox-scheduled.ts`) and Super Threads (`packages/server/inbox-super.ts`) share `scheduled.jsonl` and the single 30-second clock, but stay strictly isolated by `Array.isArray(record.triggers) && record.triggers.length > 0`: neither lists, reads, or mutates the other's records.

## Polling, sidecar EventLedger, and pacing firewall

- **GitHub poller (`packages/server/inbox-super-github.ts`)**: resolves credentials asynchronously (`GITHUB_TOKEN` / `GH_TOKEN`, else async `Bun.spawn(["gh", "auth", "token"])` with 4s timeout, 5-min TTL cache, single-flight dedupe, and 401 invalidation). One shared `GET /notifications` fetch per tick fans out to all enabled GitHub Super Threads, sending `If-Modified-Since` (304 spends 0 rate-limit points), `redirect: "manual"`, same-origin `Link: rel="next"` pagination (up to 3 pages), honoring `X-Poll-Interval` without clamping below GitHub's floor, and preserving `Last-Modified` on HTTP or JSON errors. All untrusted GitHub text is escaped before markdown embedding, and URLs are restricted to `https://github.com/`.
- **Per-thread sidecar ledger (`packages/server/inbox-super-ledger.ts`)**: lives under `<dataDir>/inbox/super/<id>/` (`state.json` + `YYYY-MM-DD.jsonl`, 30-day retention) plus `<dataDir>/inbox/super/sources.json` for shared source cursors. Unchanged dedupe hits update `state.json` only (zero JSONL appends). `counts.today` rolls over on the local calendar day. `listQuiet` reads backwards from file tails in 64 KB chunks and defaults to `verdict === "quiet"` only. Deleting a Super Thread removes its ledger directory.
- **Restart safety**: durable `pending` items are persisted in `state.json` **before** advancing the shared `Last-Modified` cursor and are resumed on boot (`resumePending()`).
- **Write-budget pacer (`packages/server/inbox-super-pacer.ts`)**: enforces at most 1 `InboxStore` write every 2 seconds globally and at most 1 write every 10 seconds per Super Thread. `>= 5` distinct queued items for one Super Thread collapse into a single deterministic digest line (capped at 30 entries with `+N more`) without overwriting per-item thread links.
- **Store & notifications**: `InboxStore.writeSuperLine` writes surfaced events with `super_event` metadata and `author: { kind: "agent", host: "<source>", session: null, name }`. Unbound Super Threads file under a `hidden: true` project named for the event's repo (or source), excluded from `listProjects()` and `inboxProjectLabels` clash resolution. `per_item` threads leave `thread_name` unset so PR/issue titles render directly. Phone pushes (`inboxPushKind` / `inboxPushSummary`) are suppressed for `super_event` messages. `event: super-counts` SSE frames coalesce to at most once every 10 seconds without touching `InboxStore` or `rowsMemo`.
