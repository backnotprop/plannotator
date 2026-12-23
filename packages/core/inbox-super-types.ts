/**
 * Super Threads: unified event-triggered and scheduled threads living inside the main Inbox.
 * Grows out of `InboxScheduledThread` (`scheduled.jsonl`) so existing Routines carry over untouched.
 * Browser-safe: types and pure helpers only.
 */
import type { InboxScheduledFolder } from "./inbox-scheduled-types";
import type { InboxLaunchNotReady, InboxStartIn } from "./inbox-types";

/** Closed set of Super Thread source identifiers (known apps + `"composio"` for any other Composio app). */
export type InboxSuperSource = "github" | "composio" | "sentry" | "linear" | "jira" | "gitlab" | "slack" | "gmail" | "webhook" | "schedule";

/** The two ways a Super Thread surfaces into the main Inbox: every event directly, or only what needs you. */
export type InboxSuperReach = "every" | "needs_me";

/** How surfaced events map to threads: one rolling thread, one per item/conversation, one per day, or one per customer/entity. */
export type InboxSuperGrouping = "rolling" | "per_item" | "per_day" | "per_entity";

/** Optional target metric/goal tracked quietly at the top of a Super Thread. */
export interface InboxSuperGoal {
  label: string;
  target?: string;
  unit?: string;
}

/** Optional client-side filters for polished Composio apps (Slack, Linear, Gmail, Jira). */
export interface InboxSuperComposioFilters {
  /** Slack: keep DMs and messages mentioning the user (or channel/here). */
  mentions_only?: boolean;
  /** Slack: optional channel ID or channel name allowlist. */
  channels?: string[];
  /** Slack: optional Slack user ID to match `<@USER_ID>` mentions against. */
  user_id?: string;
  /** Linear / Jira: only events assigned to this user name, email, or id. */
  assigned_to?: string;
  /** Linear / Jira: optional team or project key allowlist (e.g. `["ENG", "PLAT"]`). */
  teams?: string[];
  /** Gmail: skip automated, no-reply, and bulk/promo senders. */
  from_people_only?: boolean;
  /** Gmail: optional sender email or domain allowlist. */
  senders?: string[];
  /** Generic scope allowlist (calendar ids, Zendesk view ids, Stripe accounts, etc.) matched client-side when a trigger has no server-side filter. */
  scope_values?: string[];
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

/** Composio trigger configuration supporting any trigger-capable Composio app. */
export interface InboxSuperComposioTrigger {
  kind: "composio";
  /** Lowercase Composio toolkit slug (e.g. `"slack"`, `"linear"`, `"gmail"`, `"jira"`, `"stripe"`). */
  toolkit: string;
  /** Optional human display name for the toolkit (e.g. `"Stripe"`). */
  toolkit_name?: string;
  /** Non-empty list of Composio trigger slugs to watch (e.g. `["SLACK_DIRECT_MESSAGE_RECEIVED"]`). */
  triggers: string[];
  /** Optional trigger-specific config forwarded to Composio trigger upsert. */
  config?: Record<string, unknown>;
  /** Optional client-side filters for polished apps (Slack, Linear, Gmail, Jira). */
  filters?: InboxSuperComposioFilters;
  /** Requested poll cadence in seconds (clamped to >= 15s, default 30s). */
  poll_seconds?: number;
}

/**
 * "Check on a schedule": an agent looks every `every_minutes` with whatever it has (the app's tools when it has them,
 * the person's own computer) and posts into the super thread only what is new or strange (inbox-super-watch.ts).
 * For any app, triggers or not; `toolkit` names the app, none is "anything".
 */
export interface InboxSuperWatchTrigger {
  kind: "watch";
  /** The one thing to watch, in the person's words (up to 4,000 characters, newlines kept). */
  what: string;
  /** Minutes between checks (5 to 1,440; default 10). */
  every_minutes: number;
  toolkit?: string;
  toolkit_name?: string;
}

export type InboxSuperTrigger = InboxSuperGitHubTrigger | InboxSuperComposioTrigger | InboxSuperWatchTrigger;

/** An app the person said a super thread is focused on, beside its source (`apps` on the record). */
export interface InboxSuperApp {
  toolkit: string;
  toolkit_name?: string;
}

/** The apps a super thread is focused on: its source's app (an app trigger or a watch's), then the ones added. */
export function superFocusApps(record: { triggers?: readonly InboxSuperTrigger[]; apps?: readonly InboxSuperApp[] }): InboxSuperApp[] {
  const source = record.triggers?.find((t) => (t.kind === "composio" || t.kind === "watch") && t.toolkit) as InboxSuperApp | undefined;
  const all = [...(source ? [{ toolkit: source.toolkit, ...(source.toolkit_name ? { toolkit_name: source.toolkit_name } : {}) }] : []), ...(record.apps ?? [])];
  return all.filter((app, i) => all.findIndex((a) => a.toolkit === app.toolkit) === i);
}

/**
 * Who reads incoming events when `reach === "needs_me"` ("An agent curates", window contract):
 * - `{ kind: "session", host, session }`: an existing running session reads every event (batched <= 1/min).
 * - `{ kind: "new" }`: a new agent launched per event from the record's `agent`, `model?`, `effort?`, `start_in?`, `folder`.
 */
export type InboxSuperReader =
  | {
      kind: "session";
      /** Host name of the connected session (e.g. `claude-code`, `codex`, `pi`, `opencode`). */
      host: string;
      /** Connected session id to wake with incoming event batches. */
      session: string;
    }
  | {
      kind: "new";
    };

/** Live health of the reading agent on a `needs_me` Super Thread. While not `ok`, events fall back to ordinary threads. */
export interface InboxSuperReaderState {
  state: "ok" | "ended" | "cant_start";
  code?: InboxLaunchNotReady;
}

/** Reading agent identity attached to brought threads (`super_event.brought.by`) and quiet entries (`by`). */
export interface InboxSuperReaderBy {
  session?: string;
  /** Agent host id for the mark (e.g. `claude-code`, `codex`, `pi`). */
  agent: string;
  /** Display name (e.g. `Claude Code`, `Codex`, `Pi`). */
  name: string;
}

/** Shown under a message brought by the reading agent ("<name> brought this to you · <why>"). Omitted on manual "Bring to Inbox". */
export interface InboxSuperBroughtMeta {
  by: InboxSuperReaderBy;
  why: string;
  at: string;
}

/** Internal normalized curator config (still accepted as input alias alongside `reader`). */
export type InboxSuperCurator =
  | {
      kind: "session";
      host: string;
      session: string;
      name?: string;
    }
  | {
      kind: "launch";
      agent: string;
      model?: string;
      effort?: string;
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
  /** Composio toolkit slug when surfaced from a Composio trigger (e.g. `"slack"`, `"stripe"`). */
  toolkit?: string;
  /** Human display name of the Composio toolkit when surfaced (e.g. `"Slack"`, `"Stripe"`). */
  toolkit_name?: string;
  /** Stable dedupe key for the external item (e.g. `gh:owner/repo#42` or `composio:slack:C123:170000.001`). */
  key: string;
  /** Deep link to the source item (validated `https://` URL). */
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
  /** Reading-agent attribution when brought by an agent in `needs_me` mode (absent on manual "Bring to Inbox"). */
  brought?: InboxSuperBroughtMeta;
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
  toolkit?: string;
  toolkit_name?: string;
  icon?: string;
  key?: string;
  url?: string;
  reach?: InboxSuperReach;
  grouping?: InboxSuperGrouping;
  /** Total surfaced event occurrences represented in this thread (>= 1). */
  event_count?: number;
  /** Its newest event landed as it is: no agent read it (a fail-safe `curated_reason`, no `brought`). */
  landed?: true;
}

/** Normalized event produced by every `EventAdapter` (GitHub, Composio, etc.). */
export interface InboxSuperIncomingEvent {
  source: InboxSuperSource;
  toolkit?: string;
  toolkit_name?: string;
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
  /** Stable customer/organization/channel/project key used by `grouping: "per_entity"`. */
  entity_key?: string;
  /** Human-readable customer/organization/channel/project name used as thread subject for `grouping: "per_entity"`. */
  entity_label?: string;
}

export type InboxSuperVerdict = "surfaced" | "deduped" | "quiet" | "digest" | "failed";

/** One line in the isolated sidecar day-file ledger (`<dataDir>/inbox/super/<id>/YYYY-MM-DD.jsonl`). */
export interface InboxSuperActivityRecord {
  id: string;
  super_thread_id: string;
  source: InboxSuperSource;
  toolkit?: string;
  toolkit_name?: string;
  external_key: string;
  title: string;
  /** Full event text retained on quiet entries so opening one shows the event and "Bring to Inbox" can surface it. */
  body?: string;
  author?: string;
  repo?: string;
  url?: string;
  verdict: InboxSuperVerdict;
  reason?: string;
  by?: InboxSuperReaderBy;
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
  /** Surfaced (brought) events counted for the current local calendar day. */
  today: number;
  /** Quietly filed events counted for the current local calendar day. */
  quiet_today: number;
  /** Of `today`, the events the reading agent brought (not those that came as they are, or the person brought). */
  brought_today?: number;
  /** Events queued for the reading agent: behind the hourly curation cap, or about to go with the next batch. */
  waiting: number;
  /**
   * Of `waiting`, the events held back by the hourly cap alone (the window's "N events wait for <agent>"); 0 while
   * "Read them now" lifted it. Sent by every read and `super-counts`. Additive: an older server leaves it out.
   */
  capped?: number;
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

/** Masked Composio API key state (never returns the raw key). */
export interface InboxComposioKeyState {
  source: "saved" | null;
  last4: string | null;
  store?: "keychain" | "secret-service" | "dpapi" | "file" | null;
}

export type InboxSuperComposioState = "ok" | "key_missing" | "key_rejected" | "quota_exceeded" | "rate_limited" | "error";

export type InboxComposioAccountState = "connected" | "expired" | "pending" | "disconnected";

export type InboxComposioConnectionState = "connected" | "expired" | "not_connected";

/** One connected external app account inside Composio (e.g. Slack, Linear, Stripe). */
export interface InboxComposioAccount {
  id: string;
  toolkit: string;
  status: string;
  /** Normalized connection health derived from Composio's account status (`ACTIVE` vs `EXPIRED`/`FAILED`/`INACTIVE`). */
  connection_state?: InboxComposioAccountState;
  /** Optional non-secret account/workspace label (e.g. `"Acme Inc live"`, `"Charlie Dunn"`). */
  account_label?: string;
  created_at?: string | null;
}

/** Rich Composio source connection status for Super Threads. */
export interface InboxSuperComposioStatus {
  connected: boolean;
  state: InboxSuperComposioState;
  key: InboxComposioKeyState;
  user_id: string | null;
  accounts: InboxComposioAccount[];
  retry_at?: string | null;
  error?: string | null;
}

/** One trigger-capable app entry from Composio's toolkit catalog. */
export interface InboxComposioToolkit {
  slug: string;
  name: string;
  description?: string;
  logo?: string;
  triggers_count: number;
  connected: boolean;
  /** Distinguishes active connections from expired accounts that need reconnecting. */
  connection_state?: InboxComposioConnectionState;
  /** Optional non-secret label for the connected or expired account (e.g. `"Acme Inc live"`). */
  account_label?: string;
  /** True for apps with dedicated formatting and plain-language filters (Slack, Linear, Gmail, Jira). */
  polished: boolean;
}

export type InboxComposioConfigFieldKind = "string" | "number" | "boolean" | "enum" | "string_list";

/** Parsed trigger configuration field derived from Composio's trigger `config_schema`. */
export interface InboxComposioConfigField {
  key: string;
  label: string;
  description?: string;
  kind: InboxComposioConfigFieldKind;
  required?: boolean;
  default?: string | number | boolean | string[];
  options?: string[];
}

/** One selectable scope option fetched via a read-only Composio action (e.g. a calendar, view, channel, project, team, or account). */
export interface InboxComposioScopeOption {
  value: string;
  label: string;
  detail?: string;
  is_default?: boolean;
}

/** Response shape for `GET /api/inbox/super/sources/composio/toolkits/:slug/options`. */
export interface InboxComposioToolkitOptions {
  toolkit: string;
  label: string;
  config_key?: string;
  options: InboxComposioScopeOption[];
  supported: boolean;
  error: string | null;
  error_code: string | null;
}

/** One trigger type offered by a Composio toolkit. */
export interface InboxComposioTriggerType {
  slug: string;
  name: string;
  description?: string;
  toolkit: string;
  config_schema?: Record<string, unknown>;
  /** UI-ready fields parsed from `config_schema` so the dialog can render per-app settings cleanly. */
  config_fields?: InboxComposioConfigField[];
}

/** Hosted Connect Link returned so the person can OAuth into any Composio app in their browser. */
export interface InboxComposioConnectLink {
  url: string;
  connected_account_id?: string | null;
  expires_at?: string | null;
  toolkit: string;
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
  composio?: InboxSuperComposioStatus;
  total_fetched: number;
  matched: number;
  sample: Array<{
    key: string;
    title: string;
    reason: string;
    url?: string;
    repo?: string;
    toolkit?: string;
    at: string;
  }>;
  error: string | null;
  error_code: string | null;
}

/** One row returned by `GET /api/inbox/super/:id/quiet?before=<cursor>`. */
export interface InboxSuperQuietItem {
  id: string;
  key: string;
  source: InboxSuperSource;
  title: string;
  /** Event body shown when opening a quiet entry in the Super Thread list. */
  body: string;
  /** Event author (null when unknown). */
  who: string | null;
  /** Repo or channel where the event came from (e.g. `acme/harbor`, `#harbor-dev`, null when unknown). */
  where: string | null;
  /** The reading agent's one-line reason for filing it quietly. */
  why: string;
  /** Reading agent that filed it quietly (mark + display name). */
  by: InboxSuperReaderBy;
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
    quiet_today: 0,
    brought_today: 0,
    waiting: 0,
    curating: 0,
    last_event_at: null,
    last_poll_at: null,
    last_error: null,
    last_error_code: null,
  };
}
