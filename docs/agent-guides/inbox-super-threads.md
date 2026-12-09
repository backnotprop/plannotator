# Super Threads

Super Threads bring external event streams (native GitHub notifications + any trigger-capable Composio app, every event, no AI yet) into the Plannotator Inbox without flooding the main message store or notification channels. Bun-only (no Pi server mirror).

## Experimental switch

Gated behind the experimental switch `super` (`PLANNOTATOR_EXPERIMENTAL=super`, config.json `experimental.super`, off by default; Settings → Capabilities → Experimental). While off:

- Every `/api/inbox/super` and `/api/inbox/super/*` route answers `404 { error: "Super threads are off on this computer.", code: "super_threads_off" }`.
- Nothing polls, nothing drains pending events, and nothing emits `event: super-counts` frames.
- Turning the switch off pauses the in-memory pacer immediately while leaving durable pending items on disk so turning it back on resumes cleanly.

## Records and isolation from Routines

Super Threads grow out of `InboxScheduledThread` in `scheduled.jsonl` by adding optional fields (`packages/core/inbox-super-types.ts`, re-exported through `@plannotator/core/inbox-types` so core's export map stays unchanged):

- `triggers[]`: non-empty list of event triggers:
  - GitHub: `{ kind: "github", repos?, reasons?, poll_seconds? }`
  - Composio (any app): `{ kind: "composio", toolkit, toolkit_name?, triggers: string[], config?, filters?, poll_seconds? }`
- `reach`: `"every"` (every event surfaces directly via pacer) or `"needs_me"` ("An agent curates").
- `curator?`: reading-agent target when `reach === "needs_me"` — either `{ kind: "session", host, session, name? }` (existing connected session) or `{ kind: "launch", agent, model?, effort?, start_in?, folder }` (fresh launch per event, matching New message and Routines).
- `prompt`: the person's "Bring me" criteria when `reach === "needs_me"`.
- `grouping`: `"rolling" | "per_item" | "per_day"` (default `"per_item"` for GitHub and Composio).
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
- **Composio "Any App" poller & catalog (`packages/server/inbox-super-composio.ts`, `packages/server/inbox-composio-key.ts`)**:
  - Uses one pasted Composio project API key stored in the Inbox's secret vault (`inbox-secret-vault.ts`: Keychain / Secret Service / DPAPI / `0600` file fallback; non-secret `{ saved, last4, store }` metadata in `<dataDir>/inbox/super/composio-key-meta.json`; HTTPS required off localhost). Never reads `COMPOSIO_API_KEY` from the environment, never logged, and never returned raw over HTTP.
  - Every Composio HTTPS request sends `x-api-key` with `redirect: "manual"`, 2 MB bounded response reading, clamped `Retry-After` (`[5, 3600]`s), and structured states (`key_missing`, `key_rejected` on 401 — surfaced as HTTP `424` to clients so phones never mistake it for Inbox auth — `quota_exceeded`, `rate_limited`, `bad_shape`, `error`).
  - Preserves Composio's free call budget: polls every 10 minutes by default (`600s`, `>= 60s` floor; stops paging on a short page so normal polls cost 1 call), caches connected accounts for 6 hours, makes zero outbound Composio calls on `GET /api/inbox/super` or when no app is connected, halts automatic polling on 401 until replaced, and applies exponential backoff on transient errors. All 15s timeouts cover both headers and full response body reading.
  - Persists a stable local `user_id`, active trigger bindings, a `pending_delete_trigger_ids` queue (so deletes while offline retry on the next online poll and only drop after Composio confirms or 404s), and a 500-entry `seen_log_ids` ring buffer in `<dataDir>/inbox/super/composio-state.json` (`0600`). Turning off, editing, deleting a Super Thread, or disconnecting an account cleans up unshared remote trigger instances without deleting trigger IDs still used by another Super Thread; failed trigger upserts surface as poll errors rather than silent success.
  - Supports **any** trigger-capable Composio app out of the box via `/api/inbox/super/sources/composio/toolkits`, `/toolkits/:slug/triggers`, `/toolkits/:slug/logo` (same-origin disk-cached logo proxy under `<dataDir>/inbox/super/logos/`, 64 KB cap, strict MIME + SVG script rejection, sandboxed CSP), `/connect/:slug` (auto-creates a managed auth config if needed and returns a hosted OAuth Connect Link), and a generic event normalizer. Dedicated formatting and plain-language client-side filters (`mentions_only`, `channels`, `assigned_to`, `teams`, `from_people_only`, `senders`) layer cleanly on top for **Slack**, **Linear**, **Gmail**, and **Jira**.
  - One shared pull per tick (up to 3 pages, 5-minute first-poll lookback, 3-minute clock-skew overlap on subsequent polls, `bad_shape` error on unrecognized response format, and source status reflects poll errors) fans out to all enabled Composio Super Threads without letting unconnected apps stall cursor advancement for connected apps, persisting all targets' `pending` queues before marking `seen_log_ids` and advancing `"composio:triggers"` in `sources.json`. All untrusted text (including digest lines) escapes markdown + `:`/`~` and prefixes snippet lines with `> ` so external messages can never inject `:::question`/`:::action`/`:::run`/`:::secret` blocks, and external URLs are restricted to `https://`.
- **Per-thread sidecar ledger (`packages/server/inbox-super-ledger.ts`)**: lives under `<dataDir>/inbox/super/<id>/` (`state.json` + `YYYY-MM-DD.jsonl`, 30-day retention) plus `<dataDir>/inbox/super/sources.json` for shared source cursors. Unchanged dedupe hits update `state.json` only (zero JSONL appends). `counts.today` rolls over on the local calendar day. `listQuiet` reads backwards from file tails in 64 KB chunks and defaults to `verdict === "quiet"` only. Deleting a Super Thread removes its ledger directory.
- **Restart safety**: durable `pending` items are persisted in `state.json` **before** advancing the shared source cursor and are resumed on boot (`resumePending()`).
- **Write-budget pacer (`packages/server/inbox-super-pacer.ts`)**: enforces at most 1 `InboxStore` write every 2 seconds globally and at most 1 write every 10 seconds per Super Thread. `>= 5` distinct queued items for one Super Thread collapse into a single deterministic digest line (capped at 30 entries with `+N more`) without overwriting per-item thread links.
- **Store & notifications**: `InboxStore.writeSuperLine` writes surfaced events with `super_event` metadata (including `toolkit` and `toolkit_name` for Composio events) and `author: { kind: "agent", host: "<source>", session: null, name }`. Unbound Super Threads file under a `hidden: true` project named for the event's repo or app (never `"super"`), excluded from `listProjects()` and `inboxProjectLabels` clash resolution. `per_item` threads leave `thread_name` unset so PR/issue/message titles render directly. Phone pushes (`inboxPushKind` / `inboxPushSummary`) are suppressed for `super_event` messages. `event: super-counts` SSE frames coalesce to at most once every 10 seconds without touching `InboxStore` or `rowsMemo`.
