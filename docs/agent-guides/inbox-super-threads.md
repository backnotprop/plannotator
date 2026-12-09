# Super Threads

Super Threads bring external event streams (Step 1: GitHub notifications, every event, no AI) into the Plannotator Inbox without flooding the main message store or notification channels. Bun-only (no Pi server mirror).

## Experimental switch

Gated behind the experimental switch `super` (`PLANNOTATOR_EXPERIMENTAL=super`, config.json `experimental.super`, off by default; Settings → Capabilities → Experimental). While off:

- Every `/api/inbox/super` and `/api/inbox/super/*` route answers `404 { error: "Super threads are off on this computer.", code: "super_threads_off" }`.
- Nothing polls, nothing drains pending events, and nothing emits `event: super-counts` frames.
- Turning the switch off pauses the in-memory pacer immediately while leaving durable pending items on disk so turning it back on resumes cleanly.

## New super thread dialog

The sidebar group's "+" opens `packages/inbox/super/NewSuperThread.tsx`: one modal of one fixed size (720 × 588 on a computer, a sheet from under the header on a phone; `super.css` `.sp-new`) that never changes height between its two steps. An existing super thread's settings (`SuperDialog.tsx`) use the same frame and the same rows (below).

- **Step 1, the chooser.** Title "New super thread" and a quiet "?" whose Tip says what a super thread is; no subtitle. The two modes are two separate cards with a radio dot: Event per thread (picked) and An agent curates (shown, never pickable: the server refuses `reach: needs_me`). Then the sources and the ready-made ones (template cards: mark, name, one line, a mono recipe). Only what the back end watches is listed (`SOURCES` in `NewSuperThread.tsx`, `SUPER_STARTERS` in `superInput.ts`: GitHub and its Review requests, Checks, GitHub today); a new source joins both lists when its back end lands. Foot: Cancel (no foot on a phone; the head's close).
- **Step 2, the setup** (`NewSuperRows.tsx`). Back, the mark (icon menu), the editable name, the GitHub connection line (`SuperGitHubLine.tsx`). Rows: Mode, Repos (each repo's menu removes it; Add a repo checks `owner/repo`), Listen for (checkbox menu; none ticked is every notification), Group into (one per PR or issue, one thread for all, one per day). Values are quiet text buttons with a chevron that open the window's menu; no segmented controls or switches. Escape with a menu open closes the menu only. Add a repo's text not added yet is the draft's (`pending`): while it is not `owner/repo`, Start watching and Try it are disabled (it would otherwise go out as no repos, every repo), and a right one is added by their press. Try it posts the unsaved filters to `POST /api/inbox/super/try` and lists the matches where its hint was. Foot: Cancel, Start watching (`POST /api/inbox/super`). Back returns to the chooser; picking the same source or ready-made one again finds the second step as it was left, picking another starts fresh from that one's settings.
- **An existing super thread's settings** (`SuperDialog.tsx`, from its top line or a row's ⋯). The same frame and head as step 2 without Back: the mark (icon menu), the name, the ⋯ (Pause or Turn on, Delete; no confirmation), the GitHub line with its own Try it (the saved settings, `POST /api/inbox/super/:id/test` with `dry_run`). Then the same rows (`NewSuperRows` without its Try it row) and Recent (what reached the Inbox, five at a time, Show more). Foot: Cancel, Save (disabled while Add a repo's text is wrong, as above). There is no Send a test event.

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
