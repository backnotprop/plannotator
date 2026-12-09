/**
 * Super Threads: unified event-triggered and scheduled threads living inside the main Inbox.
 * Grows out of `InboxScheduledThread` (`scheduled.jsonl`) so existing Routines carry over untouched.
 * Browser-safe: types and pure helpers only.
 */
import type { InboxScheduledFolder } from "./inbox-scheduled-types";
import type { InboxStartIn } from "./inbox-types";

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
 * Who reads incoming events when `reach === "needs_me"` ("An agent curates"):
 * either an existing connected agent session (batched at most once a minute) or a new
 * agent launched per event with the same settings New message and Routines use.
 */
export type InboxSuperCurator =
  | {
      kind: "session";
      /** Host name of the connected session (e.g. `claude-code`, `codex`, `pi`, `opencode`, `antigravity`). */
      host: string;
      /** Connected session id to wake with incoming event batches. */
      session: string;
      /** Optional display label remembered for the UI. */
      name?: string;
    }
  | {
      kind: "launch";
      /** Launch agent id (`claude-code`, `codex`, `opencode`, `pi`, `oh-my-pi`, `mistral-vibe`). */
      agent: string;
      model?: string;
      effort?: string;
      /** Optional runtime place (`inbox` background, `rex`, `t3`, `orca`), matching New message's "Starts in". */
      start_in?: InboxStartIn;
      folder: InboxScheduledFolder;
    };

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
  /** One-line reason from the reading agent (or fail-safe note) when curated in `needs_me` mode. */
  curated_reason?: string;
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

/** One line in the isolated sidecar day-file ledger (`<dataDir>/inbox/super/<id>/YYYY-MM-DD.jsonl`). */
export interface InboxSuperActivityRecord {
  id: string;
  super_thread_id: string;
  source: InboxSuperSource;
  external_key: string;
  title: string;
  /** Full event text retained on quiet entries so opening one shows the event and "Bring to Inbox" can surface it. */
  body?: string;
  author?: string;
  repo?: string;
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
  /** Events queued behind the 60/hour curation cap or next 1-minute batch window (shown as "Waiting · N"). */
  waiting?: number;
  /** Events currently with the reading agent awaiting a bring/quiet verdict. */
  curating?: number;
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
  source?: InboxSuperSource;
  title: string;
  /** Event body shown when opening a quiet entry in the Super Thread list. */
  body?: string;
  author?: string;
  repo?: string;
  reason: string;
  count: number;
  at: string;
  url?: string;
  verdict: InboxSuperVerdict;
  /** Set once the person clicks "Bring to Inbox" on this quiet entry. */
  promoted_thread_id?: string | null;
}

/** Wire shape for `GET /api/inbox/super/:id/quiet?before=<cursor>`. */
export interface InboxSuperQuietPage {
  items: InboxSuperQuietItem[];
  next: string | null;
  counts: InboxSuperCountEntry;
}

/** The only two verdict actions a reading agent may take on a curated event (no outward send). */
export type InboxSuperVerdictAction = "bring" | "quiet";

/** Request body for `POST /api/inbox/super/verdict` (agent verdict action). */
export interface InboxSuperVerdictInput {
  action: InboxSuperVerdictAction;
  event_id: string;
  why: string;
  /** Optional short summary written into the surfaced thread on `bring`. */
  summary?: string;
  /** Optional draft reply written in the surfaced thread for the person to review and send (never sent outward). */
  draft?: string;
  by?: { host?: string; session?: string; name?: string };
}

/** Response body for `POST /api/inbox/super/verdict`. */
export interface InboxSuperVerdictResult {
  ok: true;
  action: InboxSuperVerdictAction;
  event_id: string;
  super_thread_id: string;
  already_settled?: boolean;
  thread_id?: string | null;
  message_id?: string | null;
  text: string;
}

/** Response body for `POST /api/inbox/super/:id/quiet/:eventId/bring` ("Bring to Inbox"). */
export interface InboxSuperPromoteResult {
  thread_id: string;
  message_id: string;
  already_brought: boolean;
}

/** Default empty counters for a Super Thread with no ledger entries yet. */
export function emptySuperCounts(): InboxSuperCountEntry {
  return {
    quiet: 0,
    surfaced: 0,
    deduped: 0,
    today: 0,
    waiting: 0,
    curating: 0,
    last_event_at: null,
    last_poll_at: null,
    last_error: null,
    last_error_code: null,
  };
}
