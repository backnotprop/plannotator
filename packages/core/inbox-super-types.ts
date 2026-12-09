/**
 * Super Threads: unified event-triggered and scheduled threads living inside the main Inbox.
 * Grows out of `InboxScheduledThread` (`scheduled.jsonl`) so existing Routines carry over untouched.
 * Browser-safe: types and pure helpers only.
 */

/** Closed set of first-party Super Thread sources (Step 1 ships `github` alongside existing `schedule`). */
export type InboxSuperSource = "github" | "sentry" | "linear" | "jira" | "gitlab" | "slack" | "gmail" | "webhook" | "schedule";

/** The two ways a Super Thread surfaces into the main Inbox: every event directly, or only what needs you. */
export type InboxSuperReach = "every" | "needs_me";

/** How surfaced events map to threads: one rolling thread, one per item/conversation, or one per day. */
export type InboxSuperGrouping = "rolling" | "per_item" | "per_day";

/** Optional target metric/goal tracked quietly at the top of a Super Thread. */
export interface InboxSuperGoal {
  label: string;
  target?: string;
  unit?: string;
}

/** Event trigger configuration attached to `InboxScheduledThread.triggers`. */
export interface InboxSuperGitHubTrigger {
  kind: "github";
  /** Optional repo allowlist (`owner/repo`, case-insensitive). Empty/omitted watches all repos. */
  repos?: string[];
  /** Optional GitHub notification reasons (e.g. `mention`, `review_requested`, `assign`, `ci_activity`). */
  reasons?: string[];
  /** Requested poll cadence in seconds (clamped to >= 60s and honors GitHub's `X-Poll-Interval`). */
  poll_seconds?: number;
}

export type InboxSuperTrigger = InboxSuperGitHubTrigger;

/**
 * Metadata carried on a surfaced Super Thread message in `InboxStore`.
 * Present only on messages written by `writeSuperLine` (never on raw/quiet ledger entries).
 */
export interface InboxSuperEventMeta {
  /** The Super Thread record id (`sch_…`). */
  super_id: string;
  source: InboxSuperSource;
  /** Stable dedupe key for the external item (e.g. `gh:owner/repo#42`). */
  key: string;
  /** Deep link to the source item (e.g. GitHub PR/Issue URL). */
  url?: string;
  /** Number of source occurrences collapsed into this message (>= 1). */
  count?: number;
  /** True when this message is a burst-collapsed digest of multiple distinct events. */
  digest?: true;
  /** The Super Thread's display name when surfaced (fallback if the record was later deleted). */
  name?: string;
  /** Optional custom icon id when surfaced. */
  icon?: string;
  /** Grouping mode when surfaced (fallback if the record was later deleted). */
  grouping?: InboxSuperGrouping;
}

/**
 * Compact Super Thread summary attached onto `InboxListRow.super` so the main Inbox list
 * renders the integration/custom icon and Super Thread label natively.
 */
export interface InboxListRowSuper {
  id: string;
  name?: string;
  source?: InboxSuperSource;
  icon?: string;
  key?: string;
  url?: string;
  reach?: InboxSuperReach;
  grouping?: InboxSuperGrouping;
  /** Total surfaced event occurrences represented in this thread (>= 1). */
  event_count?: number;
}

/** Normalized event produced by every `EventAdapter` (GitHub, Sentry, Linear, etc.). */
export interface InboxSuperIncomingEvent {
  source: InboxSuperSource;
  external_key: string;
  /** Optional monotonic version/timestamp from upstream so unchanged items never re-surface. */
  version?: string;
  title: string;
  body: string;
  author?: string;
  url?: string;
  occurred_at: string;
  repo?: string;
  reason?: string;
}

export type InboxSuperVerdict = "surfaced" | "deduped" | "quiet" | "digest" | "failed";

/** One line in the isolated sidecar day-file ledger (`<dataDir>/inbox/super-events/YYYY-MM-DD.jsonl`). */
export interface InboxSuperActivityRecord {
  id: string;
  super_thread_id: string;
  source: InboxSuperSource;
  external_key: string;
  title: string;
  url?: string;
  verdict: InboxSuperVerdict;
  reason?: string;
  count: number;
  thread_id?: string | null;
  message_id?: string | null;
  occurred_at: string;
  recorded_at: string;
}

/** Lightweight per-Super-Thread counters kept off `InboxStore` and broadcast via `event: super-counts` (max 1/10s). */
export interface InboxSuperCountEntry {
  quiet: number;
  surfaced: number;
  deduped: number;
  /** Surfaced events counted for the current local calendar day. */
  today: number;
  last_event_at: string | null;
  last_poll_at: string | null;
  last_error: string | null;
  last_error_code?: string | null;
}

export type InboxSuperGitHubState = "ok" | "gh_missing" | "signed_out" | "token_rejected" | "rate_limited" | "error";

/** Rich GitHub source connection status for Super Threads. */
export interface InboxSuperGitHubStatus {
  connected: boolean;
  state: InboxSuperGitHubState;
  via: "env" | "gh" | null;
  retry_at?: string | null;
  error?: string | null;
}

/** Response shape for `POST /api/inbox/super/:id/poll`. */
export interface InboxSuperPollResult {
  polled: boolean;
  queued: number;
  deduped: number;
  not_modified: boolean;
  error: string | null;
  error_code: string | null;
  retry_at?: string | null;
}

/** Response shape for `POST /api/inbox/super/:id/test` with `{ dry_run: true }`. */
export interface InboxSuperDryRunResult {
  dry_run: true;
  github: InboxSuperGitHubStatus;
  total_fetched: number;
  matched: number;
  sample: Array<{
    key: string;
    title: string;
    reason: string;
    url?: string;
    repo?: string;
    at: string;
  }>;
  error: string | null;
  error_code: string | null;
}

/** One row returned by `GET /api/inbox/super/:id/quiet?before=<cursor>`. */
export interface InboxSuperQuietItem {
  id: string;
  key: string;
  title: string;
  reason: string;
  count: number;
  at: string;
  url?: string;
  verdict: InboxSuperVerdict;
}

/** Wire shape for `GET /api/inbox/super/:id/quiet?before=<cursor>`. */
export interface InboxSuperQuietPage {
  items: InboxSuperQuietItem[];
  next: string | null;
  counts: InboxSuperCountEntry;
}

/** Default empty counters for a Super Thread with no ledger entries yet. */
export function emptySuperCounts(): InboxSuperCountEntry {
  return {
    quiet: 0,
    surfaced: 0,
    deduped: 0,
    today: 0,
    last_event_at: null,
    last_poll_at: null,
    last_error: null,
    last_error_code: null,
  };
}
