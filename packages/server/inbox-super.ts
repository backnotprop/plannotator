/**
 * Super Threads engine (Step 1: GitHub · Every event · No AI, growing out of `scheduled.jsonl`).
 *
 * Contract aligned with the window UI:
 * - Grows `InboxScheduledThread` with `triggers[]`, `reach: "every"` (`"needs_me"` refused in Step 1),
 *   `grouping: "rolling" | "per_item" | "per_day"`, `icon?`, `goal?`.
 * - Strictly isolated from Routines: only records with `triggers.length > 0` belong here.
 * - Shares Routines' single 30s clock (`tick()` invoked by `inbox-scheduled.ts` — no duplicate timer).
 * - One shared GitHub `/notifications` fetch per tick fanned out across all enabled GitHub Super Threads,
 *   using async cached token resolution with `gh_missing`/`signed_out` probing and 401 invalidation.
 * - Per-thread sidecar ledger (`<dataDir>/inbox/super/<id>/`) with zero disk spam on dedupes,
 *   local-day `counts.today`, durable `pending` persisted BEFORE advancing `Last-Modified`, and
 *   full folder cleanup on delete.
 * - Global write budget (`InboxSuperPacer`): max 1 `InboxStore` write / 2s globally + 10s gap per Super Thread,
 *   collapsing bursts of >= 5 into a single deterministic, capped (30 lines) escaped digest line.
 * - Quiet/surfaced/`today` count updates coalesce to at most once every 10s on `event: super-counts`.
 */
import { type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { InboxScheduledFolder, InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import {
  inboxId,
  isInboxStartIn,
  type InboxComposioAccount,
  type InboxComposioConfigField,
  type InboxComposioConnectLink,
  type InboxComposioKeyState,
  type InboxComposioToolkit,
  type InboxComposioToolkitOptions,
  type InboxComposioTriggerType,
  type InboxLaunchNotReady,
  type InboxMessage,
  type InboxProject,
  type InboxStartIn,
  type InboxSuperComposioFilters,
  type InboxSuperComposioStatus,
  type InboxSuperComposioTrigger,
  type InboxSuperCountEntry,
  type InboxSuperCurator,
  type InboxSuperDryRunResult,
  type InboxSuperGitHubStatus,
  type InboxSuperApp,
  type InboxSuperGoal,
  type InboxSuperGrouping,
  type InboxSuperIncomingEvent,
  type InboxSuperPollResult,
  type InboxSuperPromoteResult,
  type InboxSuperQuietPage,
  type InboxSuperReach,
  type InboxSuperReader,
  type InboxSuperReaderState,
  type InboxSuperTrigger,
  type InboxSuperVerdict,
  type InboxSuperVerdictResult,
} from "@plannotator/core/inbox-types";
export type { InboxSuperDryRunResult, InboxSuperPollResult, InboxSuperPromoteResult, InboxSuperVerdictResult };
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { createComposioKeyStore, type ComposioKeyStore } from "./inbox-composio-key";
import type { InboxSecretVault } from "./inbox-secret-vault";
import {
  classifyComposioAccountStatus,
  computeComposioPollSeconds,
  createComposioClient,
  displayNameForToolkit,
  escapeComposioMarkdown,
  filterComposioEvents,
  mergeTriggerConfigFields,
  safeExternalUrl,
  sourceForToolkit,
  type ComposioFetch,
} from "./inbox-super-composio";
import { formatCuratedBody } from "./inbox-super-curated-body";
import {
  createSuperCurateWakes,
  createSuperCurator,
  type SuperCurateLauncher,
  type SuperCurateSessionDeliverResult,
  type SuperCurateSurfaceContext,
  type SuperCurateWakes,
} from "./inbox-super-curate";
import type { CuratePromptRenderer } from "./inbox-super-curate-prompt";
import { createWatchTools } from "./inbox-super-watch-tools";
import { createSuperWatch, SUPER_WATCH_CHEAP_MODEL, SUPER_WATCH_DEFAULT_MINUTES, SUPER_WATCH_MAX_MINUTES, SUPER_WATCH_MIN_MINUTES, watchTriggerOf } from "./inbox-super-watch";
import { createDayFileSuperLedger, type InboxSuperEventLedger } from "./inbox-super-ledger";
import { createSuperPacer, type InboxSuperPacer, type PacedSuperEmission } from "./inbox-super-pacer";
import {
  computePollSeconds,
  createCachedGitHubTokenResolver,
  escapeMarkdownText,
  fetchGitHubNotifications,
  filterGitHubEvents,
  safeGitHubUrl,
  sanitizePlainText,
  type GitHubFetch,
  type GitHubTokenResolver,
} from "./inbox-super-github";

export interface InboxSuperCreateInput {
  /** The Inbox it is made in. */
  inbox?: unknown;
  name?: unknown;
  triggers?: unknown;
  reach?: unknown;
  reader?: unknown;
  start_in?: unknown;
  curator?: unknown;
  grouping?: unknown;
  icon?: unknown;
  goal?: unknown;
  apps?: unknown;
  folder?: unknown;
  prompt?: unknown;
  agent?: unknown;
  model?: unknown;
  effort?: unknown;
  enabled?: unknown;
}

export interface InboxSuperRow extends InboxScheduledThread {
  /** The Inbox it is in (`box_…`), once there are several. */
  inbox?: string;
  /** Its last move between Inboxes. */
  moved?: string;
  counts: InboxSuperCountEntry;
  /** Live health of the reading agent when `reach === "needs_me"` (CONTRACT.md). */
  reader_state?: InboxSuperReaderState;
}

const NAME_MAX = 80;
const ICON_MAX = 40;
const PROMPT_MAX = 4_000;
const MAX_REPOS = 50;
const MAX_REASONS = 20;
const MAX_COMPOSIO_TRIGGERS = 20;
const MAX_COMPOSIO_CONFIG_BYTES = 16_384;
const DIGEST_MAX_LINES = 30;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REASON_RE = /^[a-z][a-z0-9_]{0,39}$/;
const TOOLKIT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const COMPOSIO_TRIGGER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,119}$/;
const COUNT_EMIT_MIN_MS = 10_000;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
/** A deleted super thread's ledger is kept this long, for the window's Undo (one held for an away computer lands late). */
const DELETED_LEDGER_KEPT_MS = 24 * 60 * 60 * 1000;
const COMPOSIO_ACCOUNTS_CACHE_MS = 15 * 60 * 1000;
const COMPOSIO_FIRST_POLL_LOOKBACK_MS = 5 * 60 * 1000;
const COMPOSIO_CLOCK_SKEW_LOOKBACK_MS = 3 * 60 * 1000;
const COMPOSIO_CURSOR_HOLD_MAX_MS = 60 * 60 * 1000;
const COMPOSIO_MAX_BACKOFF_SECONDS = 1_800;
const GITHUB_SOURCE_KEY = "github:notifications";
const DAY_MS = 24 * 60 * 60 * 1000;
const COMPOSIO_SOURCE_KEY = "composio:triggers";

export function createInboxSuperThreads(deps: {
  dataDir: string;
  store: InboxStore;
  /** Hidden experimental switch (`experimental.super` / `PLANNOTATOR_EXPERIMENTAL=super`): nothing polls or writes while off. */
  on: () => boolean;
  resolveProject: (path: string) => Promise<InboxProject>;
  ledger?: InboxSuperEventLedger;
  curateWakes?: SuperCurateWakes;
  curateSessionDeliver?: (input: {
    superThreadId: string;
    host: string;
    session: string;
    promptText: string;
    command: import("@plannotator/shared/inbox/connection").InboxReplyCommand;
  }) => Promise<SuperCurateSessionDeliverResult> | SuperCurateSessionDeliverResult;
  curateLauncher?: SuperCurateLauncher;
  /** Live check for whether a connected session can be woken (used for `reader` validation and `reader_state`). */
  isCurateSessionLive?: (session: string, host: string) => boolean;
  /** Live check for whether a launch agent can start on this computer (used for `reader_state`). */
  checkCurateLaunchReady?: (
    agent: string,
  ) => Promise<{ ok: true } | { ok: false; code: InboxLaunchNotReady }> | { ok: true } | { ok: false; code: InboxLaunchNotReady };
  curateRenderPrompt?: CuratePromptRenderer;
  curateMaxPerHour?: number;
  curateSessionBatchMs?: number;
  curateTimeoutMs?: number;
  curateMaxBatchSize?: number;
  curateMaxConcurrentLaunches?: number;
  /** How long one scheduled check may run (inbox-super-watch.ts; tests shorten it). */
  watchRunLimitMs?: number;
  githubToken?: GitHubTokenResolver;
  ghInstalled?: () => boolean;
  githubFetch?: GitHubFetch;
  githubApiBase?: string;
  composioKeyStore?: ComposioKeyStore;
  composioVault?: InboxSecretVault;
  composioFetch?: ComposioFetch;
  composioApiBase?: string;
  paceMs?: number;
  perThreadGapMs?: number;
  burstDigestThreshold?: number;
  countThrottleMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const iso = () => new Date(now()).toISOString();
  const ledger = deps.ledger ?? createDayFileSuperLedger(deps.dataDir, { now });
  const curateWakes = deps.curateWakes ?? createSuperCurateWakes();
  const tokenCache = createCachedGitHubTokenResolver({
    resolveRaw: deps.githubToken,
    ghInstalled: deps.ghInstalled,
    now,
  });
  let composioAccountsCache: { at: number; accounts: InboxComposioAccount[] } | null = null;
  const composioKey =
    deps.composioKeyStore ??
    createComposioKeyStore({
      dataDir: deps.dataDir,
      vault: deps.composioVault,
    });
  const composioClient = createComposioClient({
    dataDir: deps.dataDir,
    apiKey: () => composioKey.apiKey(),
    fetchImpl: deps.composioFetch,
    apiBase: deps.composioApiBase,
    now,
  });
  const countThrottleMs = Math.max(0, deps.countThrottleMs ?? COUNT_EMIT_MIN_MS);

  let githubPollInflight: Promise<
    Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }>
  > | null = null;
  let composioPollInflight: Promise<
    Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }>
  > | null = null;
  const savedCursor = ledger.sourceCursor(GITHUB_SOURCE_KEY);
  const savedRetryMs = savedCursor.retry_at ? Date.parse(savedCursor.retry_at) : NaN;
  let githubRateLimitedUntil = Number.isFinite(savedRetryMs) && savedRetryMs > now() ? savedRetryMs : 0;
  let githubNextPollAt = githubRateLimitedUntil;

  const savedComposioCursor = ledger.sourceCursor(COMPOSIO_SOURCE_KEY);
  const savedComposioRetryMs = savedComposioCursor.retry_at ? Date.parse(savedComposioCursor.retry_at) : NaN;
  let composioRateLimitedUntil = Number.isFinite(savedComposioRetryMs) && savedComposioRetryMs > now() ? savedComposioRetryMs : 0;
  let composioNextPollAt = composioRateLimitedUntil;
  let composioAuthBlocked = savedComposioCursor.last_error_code === "key_rejected";
  let composioConsecutiveErrors = 0;
  let lastPruneAt = 0;
  let pendingResumed = false;

  // Coalesce quiet/surfaced/today count broadcasts to at most once every 10s across all Super Threads.
  const countListeners = new Set<(counts: Record<string, InboxSuperCountEntry>) => void>();
  const dirtyCounts = new Set<string>();
  let lastCountEmitAt = -Infinity;
  let countTimer: ReturnType<typeof setTimeout> | null = null;

  const flushCounts = () => {
    if (countTimer) {
      clearTimeout(countTimer);
      countTimer = null;
    }
    if (dirtyCounts.size === 0 || countListeners.size === 0) {
      dirtyCounts.clear();
      return;
    }
    const patch: Record<string, InboxSuperCountEntry> = {};
    for (const id of dirtyCounts) patch[id] = countsOf(id);
    dirtyCounts.clear();
    lastCountEmitAt = now();
    for (const listener of countListeners) listener(patch);
  };

  const unsubLedger = ledger.subscribe((superThreadId) => {
    dirtyCounts.add(superThreadId);
    if (countListeners.size === 0) return;
    const wait = Math.max(0, lastCountEmitAt + countThrottleMs - now());
    if (wait === 0) {
      flushCounts();
    } else if (!countTimer) {
      countTimer = setTimeout(flushCounts, wait);
      if (typeof countTimer === "object" && "unref" in countTimer && typeof countTimer.unref === "function") countTimer.unref();
    }
  });

  const hasTriggers = (record: InboxScheduledThread): boolean => Array.isArray(record.triggers) && record.triggers.length > 0;
  const githubTriggerOf = (record: InboxScheduledThread) =>
    record.triggers?.find((t): t is Extract<InboxSuperTrigger, { kind: "github" }> => t.kind === "github") ?? null;
  const composioTriggerOf = (record: InboxScheduledThread): InboxSuperComposioTrigger | null =>
    record.triggers?.find((t): t is InboxSuperComposioTrigger => t.kind === "composio") ?? null;

  const safeEventUrl = (event: InboxSuperIncomingEvent): string | undefined => {
    if (!event.url) return undefined;
    return event.source === "github" ? safeGitHubUrl(event.url) : safeExternalUrl(event.url);
  };

  const found = (id: string): InboxScheduledThread => {
    const record = store.scheduledThread(id);
    if (!record || !hasTriggers(record)) throw new InboxError("super_thread_not_found", `No super thread ${id}.`);
    return record;
  };

  /**
   * Resolve the project for a surfaced message:
   * - Explicit project or folder bound on the Super Thread -> that real project.
   * - Unbound Super Thread -> hidden backing project named for the real repo or app,
   *   so it never appears under sidebar Projects and never leaks `"in super"`.
   */
  const projectFor = (record: InboxScheduledThread, eventRepo?: string, eventToolkitName?: string): string => {
    if ("project_id" in record.folder && store.project(record.folder.project_id)) return record.folder.project_id;
    if ("path" in record.folder) {
      const root = (record.folder as { path: string }).path;
      const existing = store.allProjects().find((p) => p.root === root);
      if (existing) return existing.id;
      return store.ensureProject({ name: basename(root) || root, root }).id;
    }
    const ghTrigger = githubTriggerOf(record);
    const compTrigger = composioTriggerOf(record);
    const watchTrigger = watchTriggerOf(record);
    let label: string;
    if (compTrigger) {
      label =
        (eventToolkitName && sanitizePlainText(eventToolkitName, 80)) ||
        displayNameForToolkit(compTrigger.toolkit, compTrigger.toolkit_name);
    } else if (watchTrigger) {
      // A watch files under its app, or under its own name when it watches no app.
      label = watchTrigger.toolkit ? displayNameForToolkit(watchTrigger.toolkit, watchTrigger.toolkit_name) : sanitizePlainText(record.name, 80) || "Watch";
    } else {
      const repoLabel =
        (eventRepo && sanitizePlainText(eventRepo, 120)) ||
        (ghTrigger?.repos && ghTrigger.repos.length === 1 ? ghTrigger.repos[0]! : null);
      label = repoLabel || "GitHub";
    }
    const slug = label.toLowerCase().replace(/[^a-z0-9._-]+/g, "_");
    return store.ensureProject({
      name: label,
      root: join(deps.dataDir, "inbox", "super", "_backing", slug),
      hidden: true,
    }).id;
  };

  const formatDigestBody = (
    record: InboxScheduledThread,
    events: Array<{ event: InboxSuperIncomingEvent; count: number }>,
    totalCount: number,
  ): string => {
    const shown = events.slice(0, DIGEST_MAX_LINES);
    const overflow = events.length - shown.length;
    const lines = [
      `**${totalCount} new events** from ${escapeComposioMarkdown(record.name, NAME_MAX)} (collapsed to keep your Inbox calm):`,
      "",
      ...shown.map(({ event, count }) => {
        const suffix = count > 1 ? ` (×${count})` : "";
        const safeTitle = escapeComposioMarkdown(event.title, 160);
        const link = safeEventUrl(event);
        return link ? `- [${safeTitle}](${link})${suffix}` : `- ${safeTitle}${suffix}`;
      }),
    ];
    if (overflow > 0) lines.push(`- _…and ${overflow} more_`);
    return lines.join("\n");
  };

  const formatSingleBody = (event: InboxSuperIncomingEvent, count: number): string =>
    count > 1 ? `${event.body}\n\n_Collapsed ${count} occurrences._` : event.body;

  /** Surface one curated event directly into a real Inbox thread (on `bring`, fail-safe fallback, or "Bring to Inbox"). */
  const surfaceCuratedEvent = (
    record: InboxScheduledThread,
    event: InboxSuperIncomingEvent,
    count: number,
    ctx: SuperCurateSurfaceContext,
  ): { thread_id: string; message_id: string } | null => {
    if (!deps.on()) return null;
    const grouping: InboxSuperGrouping =
      record.grouping ?? (githubTriggerOf(record) || composioTriggerOf(record) ? "per_item" : "rolling");
    const version = event.version ?? event.occurred_at;
    const projectId = projectFor(record, event.repo, event.toolkit_name);
    const safeUrl = event.url ? (event.source === "github" ? safeGitHubUrl(event.url) : safeExternalUrl(event.url)) : undefined;
    const dayKey = `day:${event.occurred_at.slice(0, 10)}`;
    const entityKey = event.entity_key ? `entity:${event.entity_key}` : event.external_key;
    const lookupKey = grouping === "per_day" ? dayKey : grouping === "per_entity" ? entityKey : event.external_key;
    const prevKey = ledger.lookupKey(record.id, lookupKey);
    let targetThreadId: string | null = null;
    if (grouping === "rolling") {
      targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
    } else if (prevKey?.thread_id && store.message(prevKey.thread_id)) {
      targetThreadId = prevKey.thread_id;
    }
    const idempotencyKey = `sup:curated:${record.id}:${ctx.ticketId ?? event.external_key}:${version}`;
    const subject =
      grouping === "per_day"
        ? `${record.name} · ${event.occurred_at.slice(0, 10)}`
        : grouping === "per_entity" && event.entity_label
          ? sanitizePlainText(event.entity_label, 140)
          : sanitizePlainText(event.title, 140);
    const { message, replayed } = store.writeSuperLine({
      project_id: projectId,
      thread_id: targetThreadId,
      name: record.name,
      subject,
      body: formatCuratedBody(event, count, ctx),
      key: idempotencyKey,
      thread_name: grouping === "rolling" ? record.name : null,
      super_event: {
        super_id: record.id,
        source: event.source,
        ...(event.toolkit ? { toolkit: event.toolkit } : {}),
        ...(event.toolkit_name ? { toolkit_name: event.toolkit_name } : {}),
        key: event.external_key,
        ...(safeUrl ? { url: safeUrl } : {}),
        ...(count > 1 ? { count } : {}),
        name: record.name,
        grouping,
        ...(record.icon ? { icon: record.icon } : {}),
        ...(ctx.brought ? { brought: ctx.brought } : {}),
        ...(ctx.reason ? { curated_reason: ctx.reason } : {}),
      },
    });
    if (grouping === "rolling" && record.thread_id !== message.thread_id) {
      store.putScheduledThread({ ...record, thread_id: message.thread_id, updated_at: iso() });
    }
    if (grouping === "per_day") {
      ledger.linkSurfaced(record.id, dayKey, message.thread_id, message.id);
    } else if (grouping === "per_entity") {
      ledger.linkSurfaced(record.id, entityKey, message.thread_id, message.id);
    }
    ledger.linkSurfaced(record.id, event.external_key, message.thread_id, message.id, version);
    if (!replayed) {
      ledger.record({
        ...(ctx.ticketId ? { id: ctx.ticketId } : {}),
        super_thread_id: record.id,
        source: event.source,
        external_key: event.external_key,
        version,
        title: event.title,
        ...(event.author ? { author: event.author } : {}),
        ...(event.repo ? { repo: event.repo } : {}),
        ...(event.url ? { url: event.url } : {}),
        verdict: "surfaced",
        reason: ctx.reason,
        ...(ctx.brought ? { by: ctx.brought.by } : {}),
        count,
        thread_id: message.thread_id,
        message_id: message.id,
        occurred_at: event.occurred_at,
      });
    }
    return { thread_id: message.thread_id, message_id: message.id };
  };

  /** Surface one paced emission into `InboxStore` via `writeSuperLine` and record in the sidecar ledger. */
  const surfaceEmission = (emission: PacedSuperEmission): InboxMessage | null => {
    if (!deps.on()) return null;
    const record = store.scheduledThread(emission.super_thread_id);
    if (!record || record.deleted_at || !hasTriggers(record)) return null;
    const grouping: InboxSuperGrouping =
      record.grouping ?? (githubTriggerOf(record) || composioTriggerOf(record) ? "per_item" : "rolling");

    if (emission.kind === "digest") {
      const lead = emission.events[0]!.event;
      const digestSig = emission.events
        .map(({ event }) => `${event.external_key}@${event.version ?? event.occurred_at}`)
        .sort()
        .join("\n");
      const digestHash = createHash("sha256").update(digestSig).digest("hex").slice(0, 16);
      const digestKey = `sup:digest:${record.id}:${digestHash}`;
      const uniqueRepos = new Set(emission.events.map(({ event }) => event.repo).filter(Boolean));
      const projectId = projectFor(record, uniqueRepos.size === 1 ? [...uniqueRepos][0] : undefined, lead.toolkit_name);
      const targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
      const { message, replayed } = store.writeSuperLine({
        project_id: projectId,
        thread_id: targetThreadId,
        name: record.name,
        subject: `${record.name} · ${emission.total_count} new events`,
        body: formatDigestBody(record, emission.events, emission.total_count),
        key: digestKey,
        thread_name: record.name,
        super_event: {
          super_id: record.id,
          source: lead.source,
          ...(lead.toolkit ? { toolkit: lead.toolkit } : {}),
          ...(lead.toolkit_name ? { toolkit_name: lead.toolkit_name } : {}),
          key: `digest:${record.id}`,
          count: emission.total_count,
          digest: true,
          name: record.name,
          grouping,
          ...(record.icon ? { icon: record.icon } : {}),
        },
      });
      if (record.thread_id !== message.thread_id) {
        store.putScheduledThread({ ...record, thread_id: message.thread_id, updated_at: iso() });
      }
      if (!replayed) {
        for (const item of emission.events) {
          // `verdict: "digest"` preserves any existing per-item thread_id in the ledger so later
          // updates to those PRs/issues still land in their own threads.
          ledger.record({
            super_thread_id: record.id,
            source: item.event.source,
            external_key: item.event.external_key,
            version: item.event.version ?? item.event.occurred_at,
            title: item.event.title,
            url: item.event.url,
            verdict: "digest",
            count: item.count,
            thread_id: message.thread_id,
            message_id: message.id,
            occurred_at: item.event.occurred_at,
          });
        }
      } else {
        // Even on a replayed digest, mark every item's version as seen so the next poll
        // does not re-ingest them.
        for (const item of emission.events) {
          ledger.markSeen(record.id, item.event.external_key, item.event.version ?? item.event.occurred_at, item.event.occurred_at);
        }
      }
      return message;
    }

    const { event, count } = emission;
    const version = event.version ?? event.occurred_at;
    // Belt-and-suspenders guard: never re-surface an unchanged version that was already surfaced
    // (`message_id != null`), while allowing fallback/mode-switched events that were only `markSeen`.
    const existingItem = ledger.lookupKey(record.id, event.external_key);
    if (existingItem?.message_id && (existingItem.version ?? existingItem.last_at) === version) {
      return store.message(existingItem.message_id);
    }

    const projectId = projectFor(record, event.repo, event.toolkit_name);
    const dayKey = `day:${event.occurred_at.slice(0, 10)}`;
    const entityKey = event.entity_key ? `entity:${event.entity_key}` : event.external_key;
    const lookupKey = grouping === "per_day" ? dayKey : grouping === "per_entity" ? entityKey : event.external_key;
    const prevKey = ledger.lookupKey(record.id, lookupKey);
    let targetThreadId: string | null = null;
    if (grouping === "rolling") {
      targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
    } else if (prevKey?.thread_id && store.message(prevKey.thread_id)) {
      targetThreadId = prevKey.thread_id;
    }
    const idempotencyKey = `sup:${record.id}:${event.external_key}:${version}`;
    const safeUrl = safeEventUrl(event);
    const subject =
      grouping === "per_day"
        ? `${record.name} · ${event.occurred_at.slice(0, 10)}`
        : grouping === "per_entity" && event.entity_label
          ? sanitizePlainText(event.entity_label, 140)
          : sanitizePlainText(event.title, 140);
    const { message, replayed } = store.writeSuperLine({
      project_id: projectId,
      thread_id: targetThreadId,
      name: record.name,
      subject,
      body: emission.fallback_reason
        ? `${formatSingleBody(event, count)}\n\n_${escapeComposioMarkdown(emission.fallback_reason, 240)}_`
        : formatSingleBody(event, count),
      key: idempotencyKey,
      thread_name: grouping === "rolling" ? record.name : null,
      super_event: {
        super_id: record.id,
        source: event.source,
        ...(event.toolkit ? { toolkit: event.toolkit } : {}),
        ...(event.toolkit_name ? { toolkit_name: event.toolkit_name } : {}),
        key: event.external_key,
        ...(safeUrl ? { url: safeUrl } : {}),
        ...(count > 1 ? { count } : {}),
        name: record.name,
        grouping,
        ...(record.icon ? { icon: record.icon } : {}),
        ...(emission.fallback_reason ? { curated_reason: emission.fallback_reason } : {}),
      },
    });
    if (grouping === "rolling" && record.thread_id !== message.thread_id) {
      store.putScheduledThread({ ...record, thread_id: message.thread_id, updated_at: iso() });
    }
    if (grouping === "per_day") {
      ledger.linkSurfaced(record.id, dayKey, message.thread_id, message.id);
    } else if (grouping === "per_entity") {
      ledger.linkSurfaced(record.id, entityKey, message.thread_id, message.id);
    }
    ledger.linkSurfaced(record.id, event.external_key, message.thread_id, message.id, version);
    if (!replayed) {
      ledger.record({
        super_thread_id: record.id,
        source: event.source,
        external_key: event.external_key,
        version,
        title: event.title,
        url: event.url,
        verdict: "surfaced",
        count,
        thread_id: message.thread_id,
        message_id: message.id,
        occurred_at: event.occurred_at,
      });
    }
    return message;
  };

  const pacer: InboxSuperPacer = createSuperPacer({
    canEmit: () => deps.on(),
    emit: (emission) => {
      surfaceEmission(emission);
    },
    onPendingChange: (superThreadId, entries) => {
      ledger.setPending(superThreadId, entries);
    },
    minIntervalMs: deps.paceMs,
    perThreadGapMs: deps.perThreadGapMs,
    burstDigestThreshold: deps.burstDigestThreshold,
    now,
    log,
  });

  const curatorEngine = createSuperCurator({
    ledger,
    wakes: curateWakes,
    on: deps.on,
    getRecord: (superThreadId) => {
      const rec = store.scheduledThread(superThreadId);
      return rec && !rec.deleted_at && hasTriggers(rec) ? rec : null;
    },
    listActiveCurated: () =>
      store
        .scheduledThreads("all")
        .filter((r) => hasTriggers(r) && r.enabled && !r.deleted_at && r.reach === "needs_me"),
    deliverToSession: deps.curateSessionDeliver,
    launcher: deps.curateLauncher,
    isSessionLive: (host, session) => (deps.isCurateSessionLive ? deps.isCurateSessionLive(session, host) : true),
    surfaceEvent: surfaceCuratedEvent,
    fallbackSurface: (record, items, reason) => {
      if (!deps.on() || items.length === 0) return;
      pacer.enqueueBatch(
        record.id,
        items.map((item) => ({ event: item.event, count: item.count, fallback_reason: reason })),
      );
    },
    renderPrompt: deps.curateRenderPrompt,
    maxPerHour: deps.curateMaxPerHour,
    sessionBatchMs: deps.curateSessionBatchMs,
    timeoutMs: deps.curateTimeoutMs,
    maxBatchSize: deps.curateMaxBatchSize,
    maxConcurrentLaunches: deps.curateMaxConcurrentLaunches,
    now,
    log,
  });

  /** "Check on a schedule": the agent mode's reader on a clock, posting through the curated-event path. */
  const watch = createSuperWatch({
    rootDir: join(deps.dataDir, "inbox", "super"),
    on: deps.on,
    records: () => store.scheduledThreads("all").filter((r) => hasTriggers(r) && !r.deleted_at),
    launcher: deps.curateLauncher,
    wake: (superThreadId, session, command) => curateWakes.enqueue(superThreadId, session, command),
    post: (record, event, ctx) => surfaceCuratedEvent(record, event, 1, ctx),
    limitMs: deps.watchRunLimitMs,
    now,
    log,
  });

  /** The app tools of a super thread's agent (a check going now, or a curated event with its reader), run by the Inbox on the person's connection; the key never leaves it. */
  const watchTools = createWatchTools({
    working: (run) => {
      const going = watch.live(run);
      if (going) return going.record;
      const ticket = ledger.findInFlightTicket(run);
      const record = ticket ? store.scheduledThread(ticket.super_thread_id) : null;
      return record && !record.deleted_at && record.enabled ? record : null;
    },
    connectedApps: async () => {
      const res = await fetchComposioAccountsCached(false);
      if (!res.ok) return { ok: false, code: res.errorCode ?? "composio_error", error: res.error ?? "Could not reach Composio." };
      const linked = (res.data ?? []).filter((a) => ["connected", "expired"].includes(a.connection_state ?? classifyComposioAccountStatus(a.status)));
      return { ok: true, toolkits: [...new Set(linked.map((a) => a.toolkit.toLowerCase()))] };
    },
    listTools: (toolkit, opts) => composioClient.listTools(toolkit, opts),
    executeTool: (slug, accountId, args) => composioClient.executeTool(slug, accountId, args),
    accountFor: async (toolkit) => {
      const res = await fetchComposioAccountsCached(false);
      if (!res.ok) return { ok: false, code: res.errorCode ?? "composio_error", error: res.error ?? "Could not reach Composio." };
      const mine = (res.data ?? []).filter((a) => a.toolkit.toLowerCase() === toolkit);
      const state = (a: InboxComposioAccount) => a.connection_state ?? classifyComposioAccountStatus(a.status);
      const connected = mine.find((a) => state(a) === "connected");
      return { ok: true, id: connected?.id ?? null, ...(!connected && mine.some((a) => state(a) === "expired") ? { expired: true } : {}) };
    },
    apiKey: () => composioKey.apiKey(),
  });

  /** A super thread's counts as every read and `super-counts` send them: the ledger's, and the events over the hourly cap. */
  const countsOf = (id: string): InboxSuperCountEntry => ({ ...ledger.counts(id), capped: curatorEngine.capped(id) });

  const parseStringList = (raw: unknown, field: string, maxItems: number, maxLen = 80): string[] | undefined => {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || !raw.every((item) => typeof item === "string")) {
      throw new InboxError("validation_error", `${field}: list of strings.`, { field: "triggers" });
    }
    const cleaned = [...new Set(raw.map((s) => sanitizePlainText(s, maxLen)).filter(Boolean))];
    if (cleaned.length > maxItems) {
      throw new InboxError("validation_error", `${field}: at most ${maxItems} entries.`, { field: "triggers" });
    }
    return cleaned.length > 0 ? cleaned : undefined;
  };

  const parseComposioFilters = (raw: unknown): InboxSuperComposioFilters | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new InboxError("validation_error", "triggers[].filters: must be an object.", { field: "triggers" });
    }
    const f = raw as Record<string, unknown>;
    const out: InboxSuperComposioFilters = {};
    if (f.mentions_only !== undefined) out.mentions_only = Boolean(f.mentions_only);
    const channels = parseStringList(f.channels, "triggers[].filters.channels", 50, 80);
    if (channels) out.channels = channels;
    if (f.user_id !== undefined && f.user_id !== null && f.user_id !== "") {
      if (typeof f.user_id !== "string") {
        throw new InboxError("validation_error", "triggers[].filters.user_id: must be a string.", { field: "triggers" });
      }
      const clean = sanitizePlainText(f.user_id, 64);
      if (clean) out.user_id = clean;
    }
    if (f.assigned_to !== undefined && f.assigned_to !== null && f.assigned_to !== "") {
      if (typeof f.assigned_to !== "string") {
        throw new InboxError("validation_error", "triggers[].filters.assigned_to: must be a string.", { field: "triggers" });
      }
      const clean = sanitizePlainText(f.assigned_to, 120);
      if (clean) out.assigned_to = clean;
    }
    const teams = parseStringList(f.teams, "triggers[].filters.teams", 30, 40);
    if (teams) out.teams = teams;
    if (f.from_people_only !== undefined) out.from_people_only = Boolean(f.from_people_only);
    const senders = parseStringList(f.senders, "triggers[].filters.senders", 50, 120);
    if (senders) out.senders = senders;
    const scopeValues = parseStringList(f.scope_values, "triggers[].filters.scope_values", 50, 120);
    if (scopeValues) out.scope_values = scopeValues;
    return Object.keys(out).length > 0 ? out : undefined;
  };

  /** Validate one trigger entry (`github` or `composio`). */
  const parseOneTrigger = (value: unknown): InboxSuperTrigger => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new InboxError("validation_error", "triggers[]: expected { kind: 'github' | 'composio', ... }.", { field: "triggers" });
    }
    const v = value as Record<string, unknown>;
    if (v.kind === "watch") {
      const what = typeof v.what === "string" ? v.what.replace(/\r\n?/g, "\n").trim().slice(0, PROMPT_MAX) : "";
      if (!what) throw new InboxError("validation_error", "triggers[].what: say what to watch.", { field: "triggers" });
      const every = v.every_minutes === undefined ? SUPER_WATCH_DEFAULT_MINUTES : v.every_minutes;
      if (typeof every !== "number" || !Number.isInteger(every) || every < SUPER_WATCH_MIN_MINUTES || every > SUPER_WATCH_MAX_MINUTES) {
        throw new InboxError("validation_error", `triggers[].every_minutes: whole minutes, ${SUPER_WATCH_MIN_MINUTES} to ${SUPER_WATCH_MAX_MINUTES}.`, { field: "triggers" });
      }
      const toolkit = typeof v.toolkit === "string" && v.toolkit.trim() ? v.toolkit.trim().toLowerCase() : undefined;
      if (toolkit && !TOOLKIT_RE.test(toolkit)) throw new InboxError("validation_error", "triggers[].toolkit: lowercase app slug.", { field: "triggers" });
      const toolkit_name = toolkit && typeof v.toolkit_name === "string" && v.toolkit_name.trim() ? sanitizePlainText(v.toolkit_name, 80) : undefined;
      return { kind: "watch", what, every_minutes: every, ...(toolkit ? { toolkit } : {}), ...(toolkit_name ? { toolkit_name } : {}) };
    }
    if (v.kind === "composio") {
      if (typeof v.toolkit !== "string" || !TOOLKIT_RE.test(v.toolkit.trim().toLowerCase())) {
        throw new InboxError("validation_error", "triggers[].toolkit: lowercase app slug (e.g. 'slack', 'linear', 'stripe').", {
          field: "triggers",
        });
      }
      const toolkit = v.toolkit.trim().toLowerCase();
      const toolkit_name =
        typeof v.toolkit_name === "string" && v.toolkit_name.trim() ? sanitizePlainText(v.toolkit_name, 80) : undefined;
      if (!Array.isArray(v.triggers) || v.triggers.length === 0 || !v.triggers.every((t) => typeof t === "string")) {
        throw new InboxError("validation_error", "triggers[].triggers: non-empty list of Composio trigger slugs.", {
          field: "triggers",
        });
      }
      const cleanedTriggers = [...new Set(v.triggers.map((t) => t.trim()).filter(Boolean))];
      if (cleanedTriggers.length === 0 || cleanedTriggers.length > MAX_COMPOSIO_TRIGGERS) {
        throw new InboxError(
          "validation_error",
          `triggers[].triggers: 1 to ${MAX_COMPOSIO_TRIGGERS} trigger slugs.`,
          { field: "triggers" },
        );
      }
      for (const slug of cleanedTriggers) {
        if (!COMPOSIO_TRIGGER_RE.test(slug)) {
          throw new InboxError("validation_error", `triggers[].triggers: invalid trigger slug '${slug}'.`, { field: "triggers" });
        }
      }
      let config: Record<string, unknown> | undefined;
      if (v.config !== undefined && v.config !== null) {
        if (typeof v.config !== "object" || Array.isArray(v.config)) {
          throw new InboxError("validation_error", "triggers[].config: must be an object.", { field: "triggers" });
        }
        const serialized = JSON.stringify(v.config);
        if (serialized.length > MAX_COMPOSIO_CONFIG_BYTES) {
          throw new InboxError("validation_error", "triggers[].config: too large.", { field: "triggers" });
        }
        config = v.config as Record<string, unknown>;
      }
      const filters = parseComposioFilters(v.filters);
      const poll_seconds =
        v.poll_seconds === undefined
          ? undefined
          : typeof v.poll_seconds === "number" && Number.isFinite(v.poll_seconds) && v.poll_seconds >= 60
            ? computeComposioPollSeconds(v.poll_seconds)
            : (() => {
                throw new InboxError("validation_error", "triggers[].poll_seconds: number >= 60.", { field: "triggers" });
              })();
      return {
        kind: "composio",
        toolkit,
        ...(toolkit_name ? { toolkit_name } : {}),
        triggers: cleanedTriggers,
        ...(config && Object.keys(config).length > 0 ? { config } : {}),
        ...(filters ? { filters } : {}),
        ...(poll_seconds !== undefined ? { poll_seconds } : {}),
      };
    }

    if (v.kind !== "github") {
      throw new InboxError("validation_error", "triggers[].kind: currently supports 'github', 'composio' or 'watch'.", { field: "triggers" });
    }
    let repos: string[] | undefined;
    if (v.repos !== undefined) {
      if (!Array.isArray(v.repos) || !v.repos.every((r) => typeof r === "string")) {
        throw new InboxError("validation_error", "triggers[].repos: list of 'owner/repo' strings.", { field: "triggers" });
      }
      const cleaned = [...new Set(v.repos.map((r) => r.trim()).filter(Boolean))];
      if (cleaned.length > MAX_REPOS) {
        throw new InboxError("validation_error", `triggers[].repos: at most ${MAX_REPOS} repositories.`, { field: "triggers" });
      }
      for (const repo of cleaned) {
        if (!REPO_RE.test(repo)) {
          throw new InboxError("validation_error", `triggers[].repos: invalid repository '${repo}' (expected 'owner/repo').`, {
            field: "triggers",
          });
        }
      }
      repos = cleaned;
    }

    let reasons: string[] | undefined;
    if (v.reasons !== undefined) {
      if (!Array.isArray(v.reasons) || !v.reasons.every((r) => typeof r === "string")) {
        throw new InboxError("validation_error", "triggers[].reasons: list of reason strings.", { field: "triggers" });
      }
      const cleaned = [...new Set(v.reasons.map((r) => r.trim().toLowerCase()).filter(Boolean))];
      if (cleaned.length > MAX_REASONS) {
        throw new InboxError("validation_error", `triggers[].reasons: at most ${MAX_REASONS} reasons.`, { field: "triggers" });
      }
      for (const reason of cleaned) {
        if (!REASON_RE.test(reason)) {
          throw new InboxError("validation_error", `triggers[].reasons: invalid reason '${reason}'.`, { field: "triggers" });
        }
      }
      reasons = cleaned;
    }

    const poll_seconds =
      v.poll_seconds === undefined
        ? undefined
        : typeof v.poll_seconds === "number" && Number.isFinite(v.poll_seconds) && v.poll_seconds >= 60
          ? Math.min(3600, Math.floor(v.poll_seconds))
          : (() => {
              throw new InboxError("validation_error", "triggers[].poll_seconds: number >= 60.", { field: "triggers" });
            })();
    return {
      kind: "github",
      ...(repos && repos.length > 0 ? { repos } : {}),
      ...(reasons && reasons.length > 0 ? { reasons } : {}),
      ...(poll_seconds !== undefined ? { poll_seconds } : {}),
    };
  };

  const parseTriggers = (value: unknown): InboxSuperTrigger[] => {
    if (!Array.isArray(value) || value.length === 0) {
      throw new InboxError("validation_error", "triggers: non-empty list of trigger objects.", { field: "triggers" });
    }
    const parsed = value.map(parseOneTrigger);
    // A watch is its own agent: it is the only way that super thread watches.
    if (parsed.some((t) => t.kind === "watch") && parsed.length > 1) {
      throw new InboxError("validation_error", "triggers: a 'watch' trigger is the only trigger of its super thread.", { field: "triggers" });
    }
    return parsed;
  };

  const parseReach = (value: unknown): InboxSuperReach => {
    if (value === undefined || value === "every") return "every";
    if (value === "needs_me") return "needs_me";
    throw new InboxError("validation_error", "reach: must be 'every' or 'needs_me'.", { field: "reach" });
  };

  const parseStartIn = (value: unknown, field = "start_in"): InboxStartIn | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    if (!isInboxStartIn(value)) {
      throw new InboxError("validation_error", `${field}: must be 'inbox', 'orca', 'rex', or 't3'.`, { field });
    }
    return value;
  };

  const parseReader = (value: unknown): InboxSuperReader | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) {
      throw new InboxError("validation_error", "reader: { kind: 'session', host, session } or { kind: 'new' }.", { field: "reader" });
    }
    const v = value as Record<string, unknown>;
    if (v.kind === "new") return { kind: "new" };
    if (v.kind === "session") {
      const host = typeof v.host === "string" ? v.host.trim() : "";
      const session = typeof v.session === "string" ? v.session.trim() : "";
      if (!host || host.length > 60) {
        throw new InboxError("validation_error", "reader.host: required string.", { field: "reader" });
      }
      if (!session || session.length > 160) {
        throw new InboxError("validation_error", "reader.session: required session id.", { field: "reader" });
      }
      if (deps.isCurateSessionLive && !deps.isCurateSessionLive(session, host)) {
        throw new InboxError("validation_error", "That session cannot be woken right now (ended or Inbox tool is off).", {
          field: "reader",
        });
      }
      return { kind: "session", host, session };
    }
    throw new InboxError("validation_error", "reader.kind: must be 'session' or 'new'.", { field: "reader" });
  };

  const parseCurator = async (
    value: unknown,
    reach: InboxSuperReach,
    fallback: { agent: string; model?: string; effort?: string; start_in?: InboxStartIn; folder: InboxScheduledFolder },
  ): Promise<InboxSuperCurator | undefined> => {
    if (value === undefined || value === null) {
      if (reach !== "needs_me") return undefined;
      return {
        kind: "launch",
        agent: fallback.agent,
        ...(fallback.model ? { model: fallback.model } : {}),
        ...(fallback.effort ? { effort: fallback.effort } : {}),
        ...(fallback.start_in ? { start_in: fallback.start_in } : {}),
        folder: fallback.folder,
      };
    }
    if (typeof value !== "object" || Array.isArray(value)) {
      throw new InboxError("validation_error", "curator: { kind: 'session', host, session } or { kind: 'launch', agent, folder }.", {
        field: "curator",
      });
    }
    const v = value as Record<string, unknown>;
    if (v.kind === "session") {
      const host = typeof v.host === "string" ? v.host.trim() : "";
      const session = typeof v.session === "string" ? v.session.trim() : "";
      if (!host || host.length > 60) {
        throw new InboxError("validation_error", "curator.host: required string.", { field: "curator" });
      }
      if (!session || session.length > 160) {
        throw new InboxError("validation_error", "curator.session: required session id.", { field: "curator" });
      }
      if (deps.isCurateSessionLive && !deps.isCurateSessionLive(session, host)) {
        throw new InboxError("validation_error", "That session cannot be woken right now (ended or Inbox tool is off).", {
          field: "reader",
        });
      }
      const name = typeof v.name === "string" && v.name.trim() ? sanitizePlainText(v.name, 80) : undefined;
      return { kind: "session", host, session, ...(name ? { name } : {}) };
    }
    if (v.kind === "launch") {
      const agent = typeof v.agent === "string" && v.agent.trim() ? v.agent.trim() : "";
      if (!agent || agent.length > 60) {
        throw new InboxError("validation_error", "curator.agent: required launch agent id.", { field: "curator" });
      }
      const model = typeof v.model === "string" && v.model.trim() ? v.model.trim().slice(0, 120) : undefined;
      const effort = typeof v.effort === "string" && v.effort.trim() ? v.effort.trim().slice(0, 40) : undefined;
      const start_in = parseStartIn(v.start_in, "curator");
      const folder = v.folder !== undefined ? await parseFolder(v.folder) : fallback.folder;
      return {
        kind: "launch",
        agent,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(start_in ? { start_in } : {}),
        folder,
      };
    }
    throw new InboxError("validation_error", "curator.kind: must be 'session' or 'launch'.", { field: "curator" });
  };

  const parseGrouping = (value: unknown, triggers?: InboxSuperTrigger[]): InboxSuperGrouping => {
    if (value === undefined) return triggers?.some((t) => t.kind === "github" || t.kind === "composio") ? "per_item" : "rolling";
    if (value !== "rolling" && value !== "per_item" && value !== "per_day" && value !== "per_entity") {
      throw new InboxError("validation_error", "grouping: 'rolling', 'per_item', 'per_day', or 'per_entity'.", { field: "grouping" });
    }
    return value;
  };

  const parseIcon = (value: unknown): string | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value !== "string" || value.trim().length > ICON_MAX) {
      throw new InboxError("validation_error", `icon: short string up to ${ICON_MAX} characters.`, { field: "icon" });
    }
    return value.trim();
  };

  /** The apps the person said it is focused on, beside its source's: `[{ toolkit, toolkit_name? }]`; none clears them. */
  const parseApps = (value: unknown): InboxSuperApp[] | undefined => {
    if (value === undefined || value === null) return undefined;
    if (!Array.isArray(value)) throw new InboxError("validation_error", "apps: a list of { toolkit, toolkit_name? }.", { field: "apps" });
    const apps = value.map((raw) => {
      const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const toolkit = typeof v.toolkit === "string" ? v.toolkit.trim().toLowerCase() : "";
      if (!TOOLKIT_RE.test(toolkit)) throw new InboxError("validation_error", "apps[].toolkit: lowercase app slug.", { field: "apps" });
      const toolkit_name = typeof v.toolkit_name === "string" && v.toolkit_name.trim() ? sanitizePlainText(v.toolkit_name, 80) : undefined;
      return { toolkit, ...(toolkit_name ? { toolkit_name } : {}) };
    });
    const unique = apps.filter((app, i) => apps.findIndex((a) => a.toolkit === app.toolkit) === i);
    return unique.length > 0 ? unique : undefined;
  };

  const parseGoal = (value: unknown): InboxSuperGoal | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) {
      throw new InboxError("validation_error", "goal: { label, target?, unit? }.", { field: "goal" });
    }
    const v = value as Record<string, unknown>;
    if (typeof v.label !== "string" || !v.label.trim() || v.label.trim().length > 120) {
      throw new InboxError("validation_error", "goal.label: 1 to 120 characters.", { field: "goal" });
    }
    return {
      label: v.label.trim(),
      ...(typeof v.target === "string" && v.target.trim() ? { target: v.target.trim().slice(0, 60) } : {}),
      ...(typeof v.unit === "string" && v.unit.trim() ? { unit: v.unit.trim().slice(0, 24) } : {}),
    };
  };

  const parseFolder = async (value: unknown): Promise<InboxScheduledFolder> => {
    if (value === undefined || value === null) return { scratch: true };
    const v = value as { project_id?: unknown; path?: unknown; scratch?: unknown };
    if (typeof v === "object" && v.scratch === true) return { scratch: true };
    if (typeof v === "object" && typeof v.project_id === "string" && store.project(v.project_id)) {
      return { project_id: v.project_id };
    }
    if (typeof v === "object" && typeof v.path === "string" && v.path.trim()) {
      // A folder on the computer that runs it, as a routine's: one that is not there never becomes a project.
      const typed = v.path.trim();
      const at = typed === "~" || typed.startsWith("~/") ? join(homedir(), typed.slice(1)) : typed;
      if (!statSync(at, { throwIfNoEntry: false })?.isDirectory()) throw new InboxError("folder_missing", `${typed} isn't there.`, { field: "folder" });
      const project = await deps.resolveProject(typed);
      return { project_id: project.id };
    }
    throw new InboxError("validation_error", "folder: { project_id }, { path } or { scratch: true }.", { field: "folder" });
  };

  const readerOfRecord = (record: InboxScheduledThread): InboxSuperReader | undefined => {
    if (record.reach !== "needs_me") return undefined;
    if (record.reader) return record.reader;
    if (record.curator?.kind === "session") {
      return { kind: "session", host: record.curator.host, session: record.curator.session };
    }
    return { kind: "new" };
  };

  const readerStateSync = (record: InboxScheduledThread): InboxSuperReaderState | undefined => {
    const reader = readerOfRecord(record);
    if (!reader) return undefined;
    if (reader.kind === "session") {
      if (!deps.isCurateSessionLive) return { state: "ok" };
      return deps.isCurateSessionLive(reader.session, reader.host) ? { state: "ok" } : { state: "ended" };
    }
    return { state: "ok" };
  };

  const readerStateAsync = async (record: InboxScheduledThread): Promise<InboxSuperReaderState | undefined> => {
    const reader = readerOfRecord(record);
    if (!reader) return undefined;
    if (reader.kind === "session") {
      if (!deps.isCurateSessionLive) return { state: "ok" };
      return deps.isCurateSessionLive(reader.session, reader.host) ? { state: "ok" } : { state: "ended" };
    }
    if (!deps.checkCurateLaunchReady) return { state: "ok" };
    const ready = await deps.checkCurateLaunchReady(record.agent || "claude-code");
    return ready.ok ? { state: "ok" } : { state: "cant_start", code: ready.code };
  };

  const rowOf = ({ create_key: _key, ...record }: InboxScheduledThread, readerState?: InboxSuperReaderState): InboxSuperRow => {
    const reader = readerOfRecord(record);
    const rs = readerState ?? readerStateSync(record);
    return {
      ...record,
      ...store.inboxes.placeOf(record.id, store.scheduledInbox(record)),
      ...(reader ? { reader } : {}),
      ...(rs ? { reader_state: rs } : {}),
      counts: countsOf(record.id),
    };
  };

  /**
   * Ingest normalized incoming events for one Super Thread:
   * - Unchanged versions (already surfaced OR already waiting in `pending`) increment `state.json`
   *   `deduped` only (ZERO JSONL appends, ZERO double-counting, ZERO `InboxStore` writes).
   * - New/changed events enter the pacer (which persists `pending` to `state.json` before surfacing).
   */
  const ingest = (superThreadId: string, events: readonly InboxSuperIncomingEvent[]): { queued: number; deduped: number } => {
    if (!deps.on()) return { queued: 0, deduped: 0 };
    const record = found(superThreadId);
    if (record.reach === "needs_me") {
      return curatorEngine.enqueue(record, events);
    }
    const fresh: InboxSuperIncomingEvent[] = [];
    const batchSeen = new Set<string>();
    let deduped = 0;
    for (const event of events) {
      const version = event.version ?? event.occurred_at;
      const batchKey = `${event.external_key}\0${version}`;
      if (batchSeen.has(batchKey)) {
        deduped += 1;
        continue;
      }
      batchSeen.add(batchKey);
      const seen = ledger.lookupKey(record.id, event.external_key);
      if (seen && (seen.version ?? seen.last_at) === version) {
        deduped += 1;
        continue;
      }
      if (pacer.hasPending(record.id, event.external_key, version)) {
        deduped += 1;
        continue;
      }
      fresh.push(event);
    }
    if (deduped > 0) ledger.noteDedupe(record.id, deduped);
    if (fresh.length > 0) {
      pacer.enqueueBatch(
        record.id,
        fresh.map((event) => ({ event, count: 1 })),
      );
    }
    return { queued: fresh.length, deduped };
  };

  /**
   * One shared GitHub `/notifications` poll fanned out to every target Super Thread.
   * Persists all targets' pending queues BEFORE advancing the shared `Last-Modified` cursor so
   * a crash or restart mid-drain never drops events behind a 304.
   */
  const pollGitHubShared = (
    targets: readonly InboxScheduledThread[],
  ): Promise<
    Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }>
  > => {
    if (githubPollInflight) return githubPollInflight;
    const run = (async () => {
      const outcomes = new Map<
        string,
        { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }
      >();
      if (!deps.on()) return outcomes;
      const ghTargets = targets.filter((r) => githubTriggerOf(r) !== null);
      if (ghTargets.length === 0) return outcomes;

      const requestedMin = Math.min(...ghTargets.map((r) => githubTriggerOf(r)!.poll_seconds ?? 60));
      const tokenProbe = await tokenCache.probe();
      if (!deps.on()) return outcomes;
      const polledAt = iso();
      if (!tokenProbe.ok) {
        const errorCode = tokenProbe.reason;
        const error =
          errorCode === "gh_missing"
            ? "GitHub CLI (gh) is not installed and GITHUB_TOKEN is not set."
            : "GitHub is not signed in. Run `gh auth login` or set GITHUB_TOKEN.";
        const waitSec = computePollSeconds(requestedMin);
        githubNextPollAt = now() + waitSec * 1000;
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
          poll_interval_s: waitSec,
          last_poll_at: polledAt,
          last_error: error,
          last_error_code: errorCode,
          retry_at: null,
        });
        for (const record of ghTargets) {
          ledger.notePoll(record.id, polledAt, error, errorCode);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: errorCode });
        }
        return outcomes;
      }

      const cur = ledger.sourceCursor(GITHUB_SOURCE_KEY);
      const result = await fetchGitHubNotifications({
        token: tokenProbe.token,
        lastModified: cur.last_modified,
        requestedPollSeconds: requestedMin,
        fetchImpl: deps.githubFetch,
        apiBase: deps.githubApiBase,
      });
      // Switch turned off while fetch was in flight: drop without ingesting or advancing cursor.
      if (!deps.on()) return outcomes;

      if (result.unauthorized) tokenCache.invalidate();
      const nextAt = now() + result.pollIntervalSeconds * 1000;
      githubNextPollAt = nextAt;
      if (result.rateLimited) githubRateLimitedUntil = nextAt;
      const retryAtIso = result.rateLimited ? new Date(nextAt).toISOString() : null;

      if (result.error) {
        const errorCode = result.errorCode ?? "poll_error";
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
          poll_interval_s: result.pollIntervalSeconds,
          last_poll_at: polledAt,
          last_error: result.error,
          last_error_code: errorCode,
          retry_at: retryAtIso,
        });
        for (const record of ghTargets) {
          ledger.notePoll(record.id, polledAt, result.error, errorCode);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error: result.error, error_code: errorCode });
        }
        return outcomes;
      }

      if (result.notModified) {
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
          last_modified: result.lastModified,
          poll_interval_s: result.pollIntervalSeconds,
          last_poll_at: polledAt,
          last_error: null,
          last_error_code: null,
          retry_at: null,
        });
        for (const record of ghTargets) {
          ledger.notePoll(record.id, polledAt, null, null);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: true, error: null, error_code: null });
        }
        return outcomes;
      }

      // Persist every target's pending queue BEFORE advancing the shared Last-Modified cursor.
      for (const record of ghTargets) {
        const trigger = githubTriggerOf(record)!;
        const filtered = filterGitHubEvents(result.items, trigger);
        const { queued, deduped } = ingest(record.id, filtered);
        ledger.notePoll(record.id, polledAt, null, null);
        outcomes.set(record.id, { queued, deduped, not_modified: false, error: null, error_code: null });
      }
      ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
        last_modified: result.lastModified,
        poll_interval_s: result.pollIntervalSeconds,
        last_poll_at: polledAt,
        last_error: null,
        last_error_code: null,
        retry_at: null,
      });
      return outcomes;
    })().finally(() => {
      githubPollInflight = null;
    });
    githubPollInflight = run;
    return run;
  };

  /** Cached connected accounts lookup for Composio (15-min TTL; invalidated on key/connect/disconnect/fresh/401). */
  const fetchComposioAccountsCached = async (fresh = false) => {
    if (!fresh && composioAccountsCache && now() - composioAccountsCache.at < COMPOSIO_ACCOUNTS_CACHE_MS) {
      return { ok: true as const, data: composioAccountsCache.accounts };
    }
    const res = await composioClient.listConnectedAccounts();
    if (res.ok && res.data) {
      composioAccountsCache = { at: now(), accounts: res.data };
      composioAuthBlocked = false;
      return { ok: true as const, data: res.data };
    }
    if (res.unauthorized) {
      composioAccountsCache = null;
      composioAuthBlocked = true;
    }
    return res;
  };

  /** Compute exponential backoff seconds for Composio transient failures (capped at 30 minutes). */
  const composioBackoffSeconds = (baseSec: number): number => {
    composioConsecutiveErrors = Math.min(composioConsecutiveErrors + 1, 6);
    return Math.min(COMPOSIO_MAX_BACKOFF_SECONDS, baseSec * 2 ** (composioConsecutiveErrors - 1));
  };

  /**
   * One shared Composio trigger-logs poll fanned out to every target Composio Super Thread.
   * Skips cleanly when no key is saved, auth is rejected, or no target app is connected;
   * surfaces upsert failures per thread; persists all targets' `pending` queues BEFORE
   * advancing the shared cursor and `seen_log_ids`.
   */
  const pollComposioShared = (
    targets: readonly InboxScheduledThread[],
  ): Promise<
    Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }>
  > => {
    if (composioPollInflight) return composioPollInflight;
    const run = (async () => {
      const outcomes = new Map<
        string,
        { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }
      >();
      if (!deps.on()) return outcomes;
      const compTargets = targets.filter((r) => composioTriggerOf(r) !== null);
      if (compTargets.length === 0) return outcomes;

      const requestedMin = Math.min(...compTargets.map((r) => computeComposioPollSeconds(composioTriggerOf(r)!.poll_seconds)));
      const polledAt = iso();

      if (!composioKey.hasSavedKey()) {
        const error = "Add your Composio API key to connect apps.";
        composioNextPollAt = now() + requestedMin * 1000;
        ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, {
          poll_interval_s: requestedMin,
          last_poll_at: polledAt,
          last_error: error,
          last_error_code: "key_missing",
          retry_at: null,
        });
        for (const record of compTargets) {
          ledger.notePoll(record.id, polledAt, error, "key_missing");
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: "key_missing" });
        }
        return outcomes;
      }

      if (composioAuthBlocked) {
        const error = "Composio API key was rejected (401). Replace your key to resume.";
        composioNextPollAt = now() + COMPOSIO_MAX_BACKOFF_SECONDS * 1000;
        for (const record of compTargets) {
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: "key_rejected" });
        }
        return outcomes;
      }

      // Retry any remote trigger deletes queued while offline before polling.
      await composioClient.flushPendingTriggerDeletes();
      if (!deps.on()) return outcomes;

      const accountsRes = await fetchComposioAccountsCached();
      if (!deps.on()) return outcomes;
      if (!accountsRes.ok || !accountsRes.data) {
        const errorCode = accountsRes.errorCode ?? "poll_error";
        const error = accountsRes.error ?? "Could not reach Composio.";
        const waitSec = accountsRes.unauthorized
          ? COMPOSIO_MAX_BACKOFF_SECONDS
          : accountsRes.rateLimited && accountsRes.retryAfterSeconds
            ? accountsRes.retryAfterSeconds
            : composioBackoffSeconds(requestedMin);
        const nextAt = now() + waitSec * 1000;
        composioNextPollAt = nextAt;
        if (accountsRes.rateLimited) composioRateLimitedUntil = nextAt;
        const retryAtIso = accountsRes.rateLimited ? new Date(nextAt).toISOString() : null;
        ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, {
          poll_interval_s: waitSec,
          last_poll_at: polledAt,
          last_error: error,
          last_error_code: errorCode,
          retry_at: retryAtIso,
        });
        for (const record of compTargets) {
          ledger.notePoll(record.id, polledAt, error, errorCode);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: errorCode });
        }
        return outcomes;
      }

      const activeByToolkit = new Map<string, InboxComposioAccount>();
      const expiredByToolkit = new Map<string, InboxComposioAccount>();
      const activeAccountIds = new Set<string>();
      for (const acc of accountsRes.data) {
        const slug = acc.toolkit.toLowerCase();
        const state = acc.connection_state ?? classifyComposioAccountStatus(acc.status);
        if (state === "connected") {
          activeAccountIds.add(acc.id);
          if (!activeByToolkit.has(slug)) {
            activeByToolkit.set(slug, acc);
          }
        } else if (state === "expired" && !expiredByToolkit.has(slug)) {
          expiredByToolkit.set(slug, acc);
        }
      }

      // Ensure remote trigger instances per target; surface errors cleanly instead of swallowing them.
      // Track only transient upsert failures (5xx, timeout/network, 408, 425, 429) for bounded cursor hold;
      // permanent failures (e.g. 400 bad config / retired trigger) and unconnected/expired apps never stall healthy apps.
      const readyTargets: InboxScheduledThread[] = [];
      const upsertFailedToolkits = new Set<string>();
      const transientUpsertFailedToolkits = new Set<string>();
      for (const record of compTargets) {
        const trigger = composioTriggerOf(record)!;
        const toolkitLower = trigger.toolkit.toLowerCase();
        const acc = activeByToolkit.get(toolkitLower);
        if (!acc) {
          const appLabel = displayNameForToolkit(trigger.toolkit, trigger.toolkit_name);
          const isExpired = expiredByToolkit.has(toolkitLower);
          const errorCode = isExpired ? "connection_expired" : "not_connected";
          const error = isExpired
            ? `Your ${appLabel} connection expired. Reconnect ${appLabel} to resume.`
            : `Connect ${appLabel} to receive events.`;
          ledger.notePoll(record.id, polledAt, error, errorCode);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: errorCode });
          continue;
        }
        const upsertRes = await composioClient.ensureTriggerInstances(record.id, trigger, acc.id, false, () => {
          const latest = store.scheduledThread(record.id);
          if (!latest || !latest.enabled || latest.deleted_at) return "inactive";
          return JSON.stringify(composioTriggerOf(latest)) === JSON.stringify(trigger) ? "current" : "stale";
        });
        if (!deps.on()) return outcomes;
        // Deleted, switched off or edited mid-upsert: skip it this poll (no ingest, no poll note); an edit is set up next poll.
        if (upsertRes.errorCode === "inactive" || upsertRes.errorCode === "stale") {
          if (upsertRes.errorCode === "stale") upsertFailedToolkits.add(toolkitLower);
          continue;
        }
        if (!upsertRes.ok) {
          upsertFailedToolkits.add(toolkitLower);
          const isTransient =
            upsertRes.rateLimited === true ||
            upsertRes.errorCode === "network" ||
            upsertRes.errorCode === "rate_limited" ||
            (typeof upsertRes.httpStatus === "number" && (upsertRes.httpStatus >= 500 || upsertRes.httpStatus === 408 || upsertRes.httpStatus === 425));
          if (isTransient) transientUpsertFailedToolkits.add(toolkitLower);
          const errorCode = upsertRes.errorCode ?? "upsert_failed";
          const error = upsertRes.error ?? `Could not activate triggers for ${trigger.toolkit}.`;
          if (upsertRes.unauthorized) {
            composioAccountsCache = null;
            composioAuthBlocked = true;
          }
          ledger.notePoll(record.id, polledAt, error, errorCode);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: errorCode });
          continue;
        }
        readyTargets.push(record);
      }

      // Nothing connected or ready: skip `/trigger/logs` cleanly to preserve the Composio call budget.
      if (readyTargets.length === 0) {
        composioNextPollAt = now() + requestedMin * 1000;
        return outcomes;
      }

      const cur = ledger.sourceCursor(COMPOSIO_SOURCE_KEY);
      const backlog = composioClient.backlogCursor();
      const savedFromMs = cur.last_modified ? Date.parse(cur.last_modified) : NaN;
      // First poll looks back 5 minutes; subsequent polls overlap by 3 minutes so clock skew never skips events
      // (already-seen logs in that overlap are deduped cleanly by `seen_log_ids` and each thread's EventLedger).
      // When a previous burst exceeded 1,000 events (`backlog`), resume paging from `backlog.cursor` first.
      const fromMs = Number.isFinite(savedFromMs)
        ? Math.max(0, savedFromMs - COMPOSIO_CLOCK_SKEW_LOOKBACK_MS)
        : !cur.last_modified
          ? Math.max(0, now() - COMPOSIO_FIRST_POLL_LOOKBACK_MS)
          : NaN;
      const result = await composioClient.fetchTriggerLogs(
        backlog
          ? { cursor: backlog.cursor, requestedPollSeconds: requestedMin, ...(backlog.floor_ms !== undefined ? { floorMs: backlog.floor_ms } : {}) }
          : {
              ...(Number.isFinite(fromMs) ? { fromMs } : cur.last_modified ? { cursor: cur.last_modified } : {}),
              requestedPollSeconds: requestedMin,
            },
      );
      if (!deps.on()) return outcomes;

      if (!result.ok || result.error) {
        if (result.unauthorized) {
          composioAccountsCache = null;
          composioAuthBlocked = true;
        }
        // Composio rejected the backlog cursor itself (stale, expired, another project's): drop it and resume
        // from the burst's high-water mark, so this one poll shows the error and the next proceeds normally.
        const status = result.httpStatus;
        if (backlog && typeof status === "number" && status >= 400 && status < 500 && ![401, 402, 408, 425, 429].includes(status) && !result.quotaExceeded) {
          composioClient.setBacklogCursor(null);
          if (backlog.high_water_iso > (cur.last_modified ?? "")) {
            ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, { last_modified: backlog.high_water_iso });
          }
        }
        const errorCode = result.errorCode ?? "poll_error";
        const error = result.error ?? "Composio poll failed.";
        const waitSec = result.unauthorized
          ? COMPOSIO_MAX_BACKOFF_SECONDS
          : result.quotaExceeded
            ? Math.max(result.pollIntervalSeconds, COMPOSIO_MAX_BACKOFF_SECONDS)
            : result.rateLimited && result.retryAfterSeconds
              ? result.retryAfterSeconds
              : composioBackoffSeconds(result.pollIntervalSeconds);
        const nextAt = now() + waitSec * 1000;
        composioNextPollAt = nextAt;
        if (result.rateLimited) composioRateLimitedUntil = nextAt;
        const retryAtIso = result.rateLimited ? new Date(nextAt).toISOString() : null;
        ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, {
          poll_interval_s: waitSec,
          last_poll_at: polledAt,
          last_error: error,
          last_error_code: errorCode,
          retry_at: retryAtIso,
        });
        for (const record of readyTargets) {
          ledger.notePoll(record.id, polledAt, error, errorCode);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error, error_code: errorCode });
        }
        return outcomes;
      }

      composioConsecutiveErrors = 0;
      const waitSec = result.pollIntervalSeconds;
      composioNextPollAt = now() + waitSec * 1000;

      const seenIds = composioClient.seenLogIds();
      const freshLogs = result.items.filter((item) => !seenIds.has(item.id));
      const scope = { userId: composioClient.userId(), activeAccountIds };

      // Persist every target's pending queue BEFORE marking log IDs seen and advancing the shared cursor.
      for (const record of readyTargets) {
        const trigger = composioTriggerOf(record)!;
        const filtered = filterComposioEvents(freshLogs, trigger, scope);
        const { queued, deduped } = ingest(record.id, filtered);
        ledger.notePoll(record.id, polledAt, null, null);
        outcomes.set(record.id, {
          queued,
          deduped,
          not_modified: freshLogs.length === 0,
          error: null,
          error_code: null,
        });
      }

      // Only mark log IDs seen for toolkits without a failed upsert.
      composioClient.markLogIdsSeen(
        freshLogs.filter((item) => !upsertFailedToolkits.has(item.toolkit_slug.toLowerCase())).map((item) => item.id),
      );

      let batchMaxIso = "";
      for (const item of result.items) {
        if (item.timestamp > batchMaxIso) batchMaxIso = item.timestamp;
      }

      // Bounded transient-only cursor hold: hold at most 1 hour while a connected app hits 5xx/network/429
      // during trigger setup. Permanent 4xx setup errors never freeze other apps' cursor. The start is saved
      // with the cursor so restarts never reset the hour; a start in the future (clock moved back) counts from now.
      let holdCursorForTransient = false;
      let holdSince: string | null = null;
      if (transientUpsertFailedToolkits.size > 0) {
        const nowMs = now();
        const savedSinceMs = cur.hold_since ? Date.parse(cur.hold_since) : NaN;
        const sinceMs = Number.isFinite(savedSinceMs) && savedSinceMs <= nowMs ? savedSinceMs : nowMs;
        holdCursorForTransient = nowMs - sinceMs < COMPOSIO_CURSOR_HOLD_MAX_MS;
        holdSince = new Date(sinceMs).toISOString();
      }

      let nextCursor = cur.last_modified;
      if (result.truncated && result.nextCursor && result.nextCursor !== backlog?.cursor) {
        // Burst exceeded 10 pages (1,000 events): persist the backlog cursor so the next poll drains
        // the remaining older pages before advancing `last_modified` to the burst's high-water mark.
        const prevHigh = backlog?.high_water_iso ?? cur.last_modified ?? "";
        const highWater = batchMaxIso > prevHigh ? batchMaxIso : prevHigh || polledAt;
        // The drain's floor: the `from` in force when it began, kept while it continues.
        const floorMs = backlog ? backlog.floor_ms : Number.isFinite(fromMs) ? fromMs : undefined;
        composioClient.setBacklogCursor({
          cursor: result.nextCursor,
          high_water_iso: highWater,
          ...(floorMs !== undefined ? { floor_ms: floorMs } : {}),
        });
      } else {
        if (backlog) composioClient.setBacklogCursor(null);
        if (!holdCursorForTransient) {
          let maxIso = cur.last_modified ?? "";
          if (backlog?.high_water_iso && backlog.high_water_iso > maxIso) maxIso = backlog.high_water_iso;
          if (batchMaxIso > maxIso) maxIso = batchMaxIso;
          if (maxIso) nextCursor = maxIso;
          else if (!nextCursor) nextCursor = polledAt;
        } else if (!nextCursor && Number.isFinite(fromMs)) {
          // Anchor the first poll's lookback window so `now() - 5m` doesn't slide past missed events while holding.
          nextCursor = new Date(fromMs).toISOString();
        }
      }

      ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, {
        ...(nextCursor ? { last_modified: nextCursor } : {}),
        poll_interval_s: waitSec,
        last_poll_at: polledAt,
        last_error: null,
        last_error_code: null,
        retry_at: null,
        hold_since: holdSince,
      });
      return outcomes;
    })().finally(() => {
      composioPollInflight = null;
    });
    composioPollInflight = run;
    return run;
  };

  /** Poll on demand for one Super Thread (respecting poll intervals & fanning out to enabled siblings). */
  const pollNow = async (id: string): Promise<InboxSuperPollResult> => {
    const target = found(id);
    if (githubTriggerOf(target)) {
      const currentNow = now();
      if (currentNow < githubNextPollAt) {
        return {
          polled: false,
          queued: 0,
          deduped: 0,
          not_modified: true,
          error: null,
          error_code: null,
          retry_at: new Date(githubNextPollAt).toISOString(),
        };
      }
      const targetsById = new Map<string, InboxScheduledThread>([[target.id, target]]);
      for (const r of store.scheduledThreads("all")) {
        if (hasTriggers(r) && r.enabled && !r.deleted_at && githubTriggerOf(r)) targetsById.set(r.id, r);
      }
      const outcomes = await pollGitHubShared([...targetsById.values()]);
      const mine = outcomes.get(id);
      if (!mine) return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null, error_code: null };
      return {
        polled: true,
        ...mine,
        ...(githubRateLimitedUntil > now() ? { retry_at: new Date(githubRateLimitedUntil).toISOString() } : {}),
      };
    }

    if (composioTriggerOf(target)) {
      const currentNow = now();
      if (currentNow < composioNextPollAt) {
        return {
          polled: false,
          queued: 0,
          deduped: 0,
          not_modified: true,
          error: null,
          error_code: null,
          retry_at: new Date(composioNextPollAt).toISOString(),
        };
      }
      const targetsById = new Map<string, InboxScheduledThread>([[target.id, target]]);
      for (const r of store.scheduledThreads("all")) {
        if (hasTriggers(r) && r.enabled && !r.deleted_at && composioTriggerOf(r)) targetsById.set(r.id, r);
      }
      const outcomes = await pollComposioShared([...targetsById.values()]);
      const mine = outcomes.get(id);
      if (!mine) return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null, error_code: null };
      return {
        polled: true,
        ...mine,
        ...(composioRateLimitedUntil > now() ? { retry_at: new Date(composioRateLimitedUntil).toISOString() } : {}),
      };
    }

    return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null, error_code: null };
  };

  const composioStatus = async (fresh = false, live = true): Promise<InboxSuperComposioStatus> => {
    const keyState = composioKey.state();
    if (!composioKey.hasSavedKey()) {
      return {
        connected: false,
        state: "key_missing",
        key: keyState,
        user_id: null,
        accounts: [],
        retry_at: null,
        error: "Add your Composio API key to connect apps.",
      };
    }
    const userId = composioClient.userId();
    const cur = ledger.sourceCursor(COMPOSIO_SOURCE_KEY);

    // Non-live read (e.g. `GET /api/inbox/super`): never hits Composio over the network.
    if (!live) {
      if (composioAuthBlocked || cur.last_error_code === "key_rejected") {
        return {
          connected: false,
          state: "key_rejected",
          key: keyState,
          user_id: userId,
          accounts: composioAccountsCache?.accounts ?? [],
          retry_at: null,
          error: cur.last_error ?? "Composio API key was rejected (401).",
        };
      }
      if (now() < composioRateLimitedUntil) {
        return {
          connected: true,
          state: "rate_limited",
          key: keyState,
          user_id: userId,
          accounts: composioAccountsCache?.accounts ?? [],
          retry_at: new Date(composioRateLimitedUntil).toISOString(),
          error: cur.last_error ?? "Composio rate limit reached.",
        };
      }
      if (cur.last_error_code === "quota_exceeded") {
        return {
          connected: true,
          state: "quota_exceeded",
          key: keyState,
          user_id: userId,
          accounts: composioAccountsCache?.accounts ?? [],
          retry_at: null,
          error: cur.last_error ?? "Composio usage limit reached.",
        };
      }
      if (cur.last_error_code && cur.last_error_code !== "key_missing" && cur.last_error_code !== "rate_limited" && cur.last_error) {
        return {
          connected: true,
          state: "error",
          key: keyState,
          user_id: userId,
          accounts: composioAccountsCache?.accounts ?? [],
          retry_at: null,
          error: cur.last_error,
        };
      }
      return {
        connected: true,
        state: "ok",
        key: keyState,
        user_id: userId,
        accounts: composioAccountsCache?.accounts ?? [],
        retry_at: null,
        error: null,
      };
    }

    if (fresh) {
      void composioClient.flushPendingTriggerDeletes().catch(() => {});
    }

    if (!fresh && now() < composioRateLimitedUntil) {
      return {
        connected: true,
        state: "rate_limited",
        key: keyState,
        user_id: userId,
        accounts: composioAccountsCache?.accounts ?? [],
        retry_at: new Date(composioRateLimitedUntil).toISOString(),
        error: cur.last_error ?? "Composio rate limit reached.",
      };
    }
    if (!fresh && composioAuthBlocked) {
      return {
        connected: false,
        state: "key_rejected",
        key: keyState,
        user_id: userId,
        accounts: [],
        retry_at: null,
        error: cur.last_error ?? "Composio API key was rejected (401).",
      };
    }
    const accountsRes = await fetchComposioAccountsCached(fresh);
    if (!accountsRes.ok) {
      const retryAtMs = accountsRes.retryAfterSeconds ? now() + accountsRes.retryAfterSeconds * 1000 : 0;
      const retryAt = retryAtMs ? new Date(retryAtMs).toISOString() : null;
      if (accountsRes.rateLimited && retryAtMs > now()) {
        composioRateLimitedUntil = retryAtMs;
        composioNextPollAt = Math.max(composioNextPollAt, retryAtMs);
      }
      const state = accountsRes.unauthorized
        ? "key_rejected"
        : accountsRes.quotaExceeded
          ? "quota_exceeded"
          : accountsRes.rateLimited
            ? "rate_limited"
            : "error";
      return {
        connected: !accountsRes.unauthorized && !accountsRes.quotaExceeded && accountsRes.errorCode !== "key_missing",
        state: accountsRes.errorCode === "key_missing" ? "key_missing" : state,
        key: composioKey.state(),
        user_id: userId,
        accounts: composioAccountsCache?.accounts ?? [],
        retry_at: retryAt,
        error: accountsRes.error ?? "Could not reach Composio.",
      };
    }

    if (cur.last_error_code === "quota_exceeded") {
      return {
        connected: true,
        state: "quota_exceeded",
        key: keyState,
        user_id: userId,
        accounts: accountsRes.data ?? [],
        retry_at: null,
        error: cur.last_error ?? "Composio usage limit reached.",
      };
    }
    if (cur.last_error_code && cur.last_error_code !== "key_missing" && cur.last_error_code !== "rate_limited" && cur.last_error) {
      return {
        connected: true,
        state: "error",
        key: keyState,
        user_id: userId,
        accounts: accountsRes.data ?? [],
        retry_at: null,
        error: cur.last_error,
      };
    }
    return {
      connected: true,
      state: "ok",
      key: keyState,
      user_id: userId,
      accounts: accountsRes.data ?? [],
      retry_at: null,
      error: null,
    };
  };

  const saveComposioKey = async (rawKey: unknown): Promise<{ key: InboxComposioKeyState; composio: InboxSuperComposioStatus }> => {
    const key = await composioKey.save(rawKey);
    composioAccountsCache = null;
    composioClient.invalidateCaches();
    // A backlog cursor belongs to the old key's project: the new key would only have it rejected.
    composioClient.setBacklogCursor(null);
    composioRateLimitedUntil = 0;
    composioNextPollAt = 0;
    composioAuthBlocked = false;
    composioConsecutiveErrors = 0;
    ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, {
      last_error: null,
      last_error_code: null,
      retry_at: null,
    });
    const composio = await composioStatus(true, true);
    return { key, composio };
  };

  const listComposioToolkits = async (opts: { q?: string; limit?: number; fresh?: boolean } = {}): Promise<{
    toolkits: InboxComposioToolkit[];
    error: string | null;
    error_code: string | null;
  }> => {
    const accountsRes = await fetchComposioAccountsCached(Boolean(opts.fresh));
    if (!accountsRes.ok && (accountsRes.unauthorized || accountsRes.errorCode === "key_missing")) {
      return { toolkits: [], error: accountsRes.error ?? "Composio is not connected.", error_code: accountsRes.errorCode ?? "error" };
    }
    const activeToolkits = new Set<string>();
    const expiredToolkits = new Set<string>();
    const accountLabels = new Map<string, string>();
    for (const acc of accountsRes.ok ? accountsRes.data ?? [] : []) {
      const slug = acc.toolkit.toLowerCase();
      const state = acc.connection_state ?? classifyComposioAccountStatus(acc.status);
      if (state === "connected") {
        activeToolkits.add(slug);
        if (acc.account_label) accountLabels.set(slug, acc.account_label);
      } else if (state === "expired") {
        expiredToolkits.add(slug);
        if (acc.account_label && !accountLabels.has(slug)) accountLabels.set(slug, acc.account_label);
      }
    }
    const res = await composioClient.listToolkits({ ...opts, activeToolkits, expiredToolkits, accountLabels });
    if (!res.ok) {
      return { toolkits: [], error: res.error ?? "Could not load Composio apps.", error_code: res.errorCode ?? "error" };
    }
    return { toolkits: res.data ?? [], error: null, error_code: null };
  };

  const listComposioTriggerTypes = async (
    toolkit: string,
    fresh = false,
  ): Promise<{
    toolkit: string;
    triggers: InboxComposioTriggerType[];
    scope_fields: InboxComposioConfigField[];
    error: string | null;
    error_code: string | null;
  }> => {
    const slug = toolkit.trim().toLowerCase();
    const res = await composioClient.listTriggerTypes(slug, fresh);
    if (!res.ok) {
      return {
        toolkit: slug,
        triggers: [],
        scope_fields: [],
        error: res.error ?? "Could not load triggers for this app.",
        error_code: res.errorCode ?? "error",
      };
    }
    const triggers = res.data ?? [];
    return {
      toolkit: slug,
      triggers,
      scope_fields: mergeTriggerConfigFields(triggers),
      error: null,
      error_code: null,
    };
  };

  const listComposioToolkitOptions = async (toolkit: string, fresh = false): Promise<InboxComposioToolkitOptions> => {
    const slug = toolkit.trim().toLowerCase();
    const accountsRes = await fetchComposioAccountsCached(fresh);
    if (!accountsRes.ok) {
      return {
        toolkit: slug,
        label: "Scope",
        options: [],
        supported: false,
        error: accountsRes.error ?? "Could not reach Composio.",
        error_code: accountsRes.errorCode ?? "error",
      };
    }
    const rows = accountsRes.data ?? [];
    const activeAccount =
      rows.find((a) => a.toolkit.toLowerCase() === slug && (a.connection_state ?? classifyComposioAccountStatus(a.status)) === "connected") ??
      null;
    const hasExpired =
      !activeAccount &&
      rows.some((a) => a.toolkit.toLowerCase() === slug && (a.connection_state ?? classifyComposioAccountStatus(a.status)) === "expired");
    const res = await composioClient.listToolkitScopeOptions(slug, activeAccount, { fresh, expired: hasExpired });
    if (!res.ok || !res.data) {
      return {
        toolkit: slug,
        label: "Scope",
        options: [],
        supported: false,
        error: res.error ?? "Could not load app options.",
        error_code: res.errorCode ?? "error",
      };
    }
    return res.data;
  };

  const createComposioConnectLink = async (
    toolkit: string,
    callbackUrl?: string,
  ): Promise<{ ok: true; link: InboxComposioConnectLink } | { ok: false; error: string; error_code: string }> => {
    const res = await composioClient.createConnectLink(toolkit, callbackUrl);
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error ?? "Could not start app sign-in.", error_code: res.errorCode ?? "error" };
    }
    composioAccountsCache = null;
    return { ok: true, link: res.data };
  };

  const disconnectComposioAccount = async (
    accountId: string,
  ): Promise<{ ok: true; disconnected: true } | { ok: false; error: string; error_code: string }> => {
    const res = await composioClient.disconnectAccount(accountId);
    if (!res.ok) {
      return { ok: false, error: res.error ?? "Could not disconnect account.", error_code: res.errorCode ?? "error" };
    }
    composioAccountsCache = null;
    composioClient.invalidateCaches();
    return { ok: true, disconnected: true };
  };

  const githubStatus = async (fresh = false): Promise<InboxSuperGitHubStatus> => {
    if (fresh) tokenCache.invalidate();
    const probe = await tokenCache.probe();
    if (!probe.ok) {
      return {
        connected: false,
        state: probe.reason,
        via: null,
        retry_at: null,
        error:
          probe.reason === "gh_missing"
            ? "GitHub CLI (gh) is not installed and GITHUB_TOKEN is not set."
            : "GitHub CLI is not signed in. Run `gh auth login` or set GITHUB_TOKEN.",
      };
    }
    const cur = ledger.sourceCursor(GITHUB_SOURCE_KEY);
    // Token now resolves: ignore stale signed_out / gh_missing errors from before sign-in completed.
    if (cur.last_error_code === "signed_out" || cur.last_error_code === "gh_missing") {
      return { connected: true, state: "ok", via: probe.via, retry_at: null, error: null };
    }
    if (cur.last_error_code === "token_rejected") {
      return {
        connected: false,
        state: "token_rejected",
        via: probe.via,
        retry_at: null,
        error: cur.last_error ?? "GitHub sign-in expired or token was rejected (401).",
      };
    }
    if (cur.last_error_code === "rate_limited") {
      if (cur.retry_at && Date.parse(cur.retry_at) > now()) {
        return {
          connected: true,
          state: "rate_limited",
          via: probe.via,
          retry_at: cur.retry_at,
          error: cur.last_error ?? "GitHub rate limit reached.",
        };
      }
      // Cooldown has passed: clear the stale rate-limit warning instead of flipping to "error".
      return { connected: true, state: "ok", via: probe.via, retry_at: null, error: null };
    }
    // GitHub's 403 for a token without the notifications scope: asking again never fixes it, signing in again does
    // (inbox-super-signin.ts asks for the scope), so it reads as not signed in, with its Sign in.
    if (cur.last_error_code === "forbidden") {
      return { connected: false, state: "signed_out", via: probe.via, retry_at: null, error: cur.last_error ?? "GitHub token lacks the notifications scope (403)." };
    }
    if (cur.last_error_code && cur.last_error) {
      return {
        connected: true,
        state: "error",
        via: probe.via,
        retry_at: null,
        error: cur.last_error,
      };
    }
    return { connected: true, state: "ok", via: probe.via, retry_at: null, error: null };
  };

  /** Non-writing dry-run check of GitHub or Composio credentials + trigger filters (returns sample matched events). */
  const dryRun = async (id: string): Promise<InboxSuperDryRunResult> => {
    const record = found(id);
    const compTrigger = composioTriggerOf(record);
    return compTrigger ? dryRunComposio(compTrigger) : dryRunTrigger(githubTriggerOf(record));
  };

  /**
   * The new-thread dialog's "Try it": the same dry run for triggers not saved yet (validated as `create` validates
   * them), over every GitHub notification of the last day, read or not, or the Composio app's recent trigger events.
   * Writes nothing.
   */
  const tryTriggers = async (input: { triggers?: unknown }): Promise<InboxSuperDryRunResult> => {
    const triggers = parseTriggers(input.triggers);
    const compTrigger = triggers.find((t): t is InboxSuperComposioTrigger => t.kind === "composio");
    if (compTrigger) return dryRunComposio(compTrigger);
    return dryRunTrigger(triggers.find((t): t is Extract<InboxSuperTrigger, { kind: "github" }> => t.kind === "github") ?? null, new Date(now() - DAY_MS).toISOString());
  };

  const dryRunComposio = async (compTrigger: InboxSuperComposioTrigger): Promise<InboxSuperDryRunResult> => {
    {
      const [gh, comp] = await Promise.all([githubStatus(), composioStatus(true, true)]);
      if (!comp.connected || comp.state !== "ok") {
        return {
          dry_run: true,
          github: gh,
          composio: comp,
          total_fetched: 0,
          matched: 0,
          sample: [],
          error: comp.error ?? "Composio is not connected.",
          error_code: comp.state === "ok" ? null : comp.state,
        };
      }
      const activeAccountIds = new Set(
        comp.accounts
          .filter((acc) => (acc.connection_state ?? classifyComposioAccountStatus(acc.status)) === "connected")
          .map((acc) => acc.id),
      );
      const targetSlug = compTrigger.toolkit.toLowerCase();
      const hasActiveAccount = comp.accounts.some(
        (acc) =>
          (acc.connection_state ?? classifyComposioAccountStatus(acc.status)) === "connected" &&
          acc.toolkit.toLowerCase() === targetSlug,
      );
      if (!hasActiveAccount) {
        const hasExpiredAccount = comp.accounts.some(
          (acc) =>
            (acc.connection_state ?? classifyComposioAccountStatus(acc.status)) === "expired" &&
            acc.toolkit.toLowerCase() === targetSlug,
        );
        const appLabel = displayNameForToolkit(compTrigger.toolkit, compTrigger.toolkit_name);
        return {
          dry_run: true,
          github: gh,
          composio: comp,
          total_fetched: 0,
          matched: 0,
          sample: [],
          error: hasExpiredAccount
            ? `Your ${appLabel} connection expired. Reconnect ${appLabel} to resume.`
            : `Connect ${appLabel} first before trying this Super Thread.`,
          error_code: hasExpiredAccount ? "connection_expired" : "not_connected",
        };
      }
      const res = await composioClient.fetchTriggerLogs({ limit: 50, maxPages: 1, requestedPollSeconds: compTrigger.poll_seconds });
      if (!res.ok || res.error) {
        const retryAtMs = res.retryAfterSeconds ? now() + res.retryAfterSeconds * 1000 : 0;
        const retryAt = retryAtMs ? new Date(retryAtMs).toISOString() : null;
        if (res.rateLimited && retryAtMs > now()) {
          composioRateLimitedUntil = retryAtMs;
          composioNextPollAt = Math.max(composioNextPollAt, retryAtMs);
          ledger.saveSourceCursor(COMPOSIO_SOURCE_KEY, {
            last_error: res.error,
            last_error_code: "rate_limited",
            retry_at: retryAt,
          });
        }
        const state = res.unauthorized
          ? "key_rejected"
          : res.quotaExceeded
            ? "quota_exceeded"
            : res.rateLimited
              ? "rate_limited"
              : "error";
        return {
          dry_run: true,
          github: gh,
          composio: {
            ...comp,
            connected: !res.unauthorized && !res.quotaExceeded,
            state,
            retry_at: retryAt,
            error: res.error ?? "Composio request failed.",
          },
          total_fetched: 0,
          matched: 0,
          sample: [],
          error: res.error ?? "Composio request failed.",
          error_code: res.errorCode ?? state,
        };
      }
      const filtered = filterComposioEvents(res.items, compTrigger, {
        userId: composioClient.userId(),
        activeAccountIds,
      });
      return {
        dry_run: true,
        github: gh,
        composio: comp,
        total_fetched: res.items.length,
        matched: filtered.length,
        sample: filtered.slice(-10).reverse().map((e) => ({
          key: e.external_key,
          title: e.title,
          reason: e.reason ?? compTrigger.triggers[0] ?? "trigger",
          ...(e.url ? { url: e.url } : {}),
          ...(e.toolkit ? { toolkit: e.toolkit } : {}),
          at: e.occurred_at,
        })),
        error: null,
        error_code: null,
      };
    }
  };

  const dryRunTrigger = async (ghTrigger: Extract<InboxSuperTrigger, { kind: "github" }> | null, since?: string): Promise<InboxSuperDryRunResult> => {
    const probe = await tokenCache.probe();
    if (!ghTrigger || !probe.ok) {
      const gh = await githubStatus();
      return {
        dry_run: true,
        github: gh,
        total_fetched: 0,
        matched: 0,
        sample: [],
        error: gh.error ?? null,
        error_code: gh.state === "ok" ? null : gh.state,
      };
    }
    if (now() < githubRateLimitedUntil) {
      const retryAt = new Date(githubRateLimitedUntil).toISOString();
      const error = "GitHub rate limit reached; wait before retrying.";
      return {
        dry_run: true,
        github: { connected: true, state: "rate_limited", via: probe.via, retry_at: retryAt, error },
        total_fetched: 0,
        matched: 0,
        sample: [],
        error,
        error_code: "rate_limited",
      };
    }
    const res = await fetchGitHubNotifications({
      token: probe.token,
      requestedPollSeconds: ghTrigger.poll_seconds,
      fetchImpl: deps.githubFetch,
      apiBase: deps.githubApiBase,
      // The last day can run past one page; the saved one's check reads its newest page.
      maxPages: since ? undefined : 1,
      since,
    });
    if (res.unauthorized) tokenCache.invalidate();
    if (res.error) {
      const state = res.unauthorized ? "token_rejected" : res.rateLimited ? "rate_limited" : res.errorCode === "forbidden" ? "signed_out" : "error";
      const retryAtMs = res.retryAfterSeconds ? now() + res.retryAfterSeconds * 1000 : 0;
      const retryAt = retryAtMs ? new Date(retryAtMs).toISOString() : null;
      if (res.rateLimited && retryAtMs > now()) {
        githubRateLimitedUntil = retryAtMs;
        githubNextPollAt = Math.max(githubNextPollAt, retryAtMs);
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
          last_error: res.error,
          last_error_code: "rate_limited",
          retry_at: retryAt,
        });
      }
      return {
        dry_run: true,
        github: { connected: !res.unauthorized && state !== "signed_out", state, via: probe.via, retry_at: retryAt, error: res.error },
        total_fetched: 0,
        matched: 0,
        sample: [],
        error: res.error,
        error_code: res.errorCode ?? state,
      };
    }
    const filtered = filterGitHubEvents(res.items, ghTrigger);
    return {
      dry_run: true,
      github: { connected: true, state: "ok", via: probe.via, retry_at: null, error: null },
      total_fetched: res.items.length,
      matched: filtered.length,
      sample: filtered.slice(-10).reverse().map((e) => ({
        key: e.external_key,
        title: e.title,
        reason: e.reason ?? "notification",
        ...(e.url ? { url: e.url } : {}),
        ...(e.repo ? { repo: e.repo } : {}),
        at: e.occurred_at,
      })),
      error: null,
      error_code: null,
    };
  };

  /** Turned on (or brought back on): its source is checked soon unless actively rate-limited. */
  const wake = (saved: InboxScheduledThread): void => {
    if (githubTriggerOf(saved) && now() >= githubRateLimitedUntil) githubNextPollAt = 0;
    if (composioTriggerOf(saved) && !composioAuthBlocked && now() >= composioRateLimitedUntil) composioNextPollAt = 0;
    if (saved.reach === "needs_me") void curatorEngine.drainSuper(saved);
  };

  /** Re-enqueue any durable pending events left over from before a restart or pause. */
  const resumePending = (): number => {
    if (pendingResumed || !deps.on()) return 0;
    pendingResumed = true;
    let total = 0;
    for (const record of store.scheduledThreads("all")) {
      if (!hasTriggers(record) || record.deleted_at) continue;
      const entries = ledger.getPending(record.id);
      if (entries.length === 0) continue;
      total += entries.length;
      pacer.enqueueBatch(record.id, entries);
    }
    return total;
  };

  /** Called by Routines' shared 30s clock (`inbox-scheduled.ts`). */
  const tick = (): void => {
    if (!deps.on()) return watch.stopAll();
    watch.tick();
    const currentNow = now();
    if (currentNow - lastPruneAt > PRUNE_EVERY_MS) {
      lastPruneAt = currentNow;
      // A deleted one's ledger goes once its Undo is long gone.
      ledger.prune(undefined, (superId) => {
        const deleted = store.deletedScheduledThread(superId);
        return !!deleted?.deleted_at && currentNow - Date.parse(deleted.deleted_at) > DELETED_LEDGER_KEPT_MS;
      });
    }
    void curatorEngine.tick().catch((error) =>
      log(`Inbox super curate tick failed: ${error instanceof Error ? error.message : String(error)}`),
    );
    const enabledRecords = store.scheduledThreads("all").filter((r) => hasTriggers(r) && r.enabled && !r.deleted_at);
    const enabledGitHub = enabledRecords.filter((r) => githubTriggerOf(r) !== null);
    if (enabledGitHub.length > 0 && currentNow >= githubNextPollAt) {
      void pollGitHubShared(enabledGitHub).catch((error) =>
        log(`Inbox super GitHub poll failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    const enabledComposio = enabledRecords.filter((r) => composioTriggerOf(r) !== null);
    if (enabledComposio.length > 0 && currentNow >= composioNextPollAt) {
      void pollComposioShared(enabledComposio).catch((error) =>
        log(`Inbox super Composio poll failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  };

  return {
    ledger,
    pacer,
    curateWakes,
    curator: curatorEngine,
    modes: ["every", "needs_me"] as readonly InboxSuperReach[],

    list(): InboxSuperRow[] {
      return store.scheduledThreads("all").filter(hasTriggers).map((r) => rowOf(r));
    },

    async listWithReaderState(inbox: InboxScope): Promise<InboxSuperRow[]> {
      const records = store.scheduledThreads(inbox).filter(hasTriggers);
      return Promise.all(records.map(async (r) => rowOf(r, await readerStateAsync(r))));
    },

    get(id: string): InboxSuperRow {
      return rowOf(found(id));
    },

    async getWithReaderState(id: string): Promise<InboxSuperRow> {
      const rec = found(id);
      return rowOf(rec, await readerStateAsync(rec));
    },

    /** The super thread a create with this key made (the window's key, kept on the record), unless it is gone. */
    withCreateKey(key: string): InboxSuperRow | null {
      const record = store.scheduledThreads("all").find((r) => hasTriggers(r) && !r.deleted_at && r.create_key === key);
      return record ? rowOf(record) : null;
    },

    /** `createKey`: the window's key, kept on the record so a second press after a lost answer makes none (inbox-super-routes.ts). */
    async create(input: InboxSuperCreateInput, createKey?: string): Promise<InboxSuperRow> {
      const inbox = store.inboxes.asked(input.inbox);
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new InboxError("validation_error", "name: required.", { field: "name" });
      }
      if (input.name.trim().length > NAME_MAX) {
        throw new InboxError("validation_error", `name: at most ${NAME_MAX} characters.`, { field: "name" });
      }
      const triggers = parseTriggers(input.triggers);
      const watching = triggers.some((t) => t.kind === "watch");
      // A watch's agent decides what to post itself: it never has a reader.
      const reach = watching ? "every" : parseReach(input.reach);
      const grouping = parseGrouping(input.grouping, triggers);
      const icon = parseIcon(input.icon);
      const goal = parseGoal(input.goal);
      const apps = parseApps(input.apps);
      const folder = await parseFolder(input.folder);
      const agent = typeof input.agent === "string" && input.agent.trim() ? input.agent.trim() : "claude-code";
      const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : watching ? SUPER_WATCH_CHEAP_MODEL[agent] : undefined;
      const effort = typeof input.effort === "string" && input.effort.trim() ? input.effort.trim() : undefined;
      const start_in = parseStartIn(input.start_in, "start_in");
      const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, PROMPT_MAX) : "";
      if (reach === "needs_me" && !prompt) {
        throw new InboxError("validation_error", "prompt: tell the reading agent what to bring you.", { field: "prompt" });
      }
      const explicitReader = parseReader(input.reader);
      const explicitCurator =
        input.curator !== undefined
          ? await parseCurator(input.curator, reach, { agent, model, effort, start_in, folder })
          : undefined;

      let reader: InboxSuperReader | undefined;
      let curator: InboxSuperCurator | undefined;
      if (reach === "needs_me") {
        if (explicitReader) {
          reader = explicitReader;
          curator =
            explicitReader.kind === "session"
              ? { kind: "session", host: explicitReader.host, session: explicitReader.session }
              : {
                  kind: "launch",
                  agent,
                  ...(model ? { model } : {}),
                  ...(effort ? { effort } : {}),
                  ...(start_in ? { start_in } : {}),
                  folder,
                };
        } else if (explicitCurator) {
          curator = explicitCurator;
          reader =
            explicitCurator.kind === "session"
              ? { kind: "session", host: explicitCurator.host, session: explicitCurator.session }
              : { kind: "new" };
        } else {
          reader = { kind: "new" };
          curator = {
            kind: "launch",
            agent,
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
            ...(start_in ? { start_in } : {}),
            folder,
          };
        }
      }

      const finalFolder = curator?.kind === "launch" ? curator.folder : folder;
      const finalAgent = curator?.kind === "launch" ? curator.agent : agent;
      const finalModel = curator?.kind === "launch" ? curator.model : model;
      const finalEffort = curator?.kind === "launch" ? curator.effort : effort;
      const finalStartIn = curator?.kind === "launch" ? (curator.start_in ?? start_in) : start_in;

      const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
      const at = iso();
      const record: InboxScheduledThread = {
        id: inboxId("sch"),
        name: input.name.trim().replace(/\s+/g, " "),
        enabled,
        approved_at: enabled ? at : null,
        prompt,
        schedule: null,
        if_missed: "skip",
        runs_on: "this_computer",
        folder: finalFolder,
        agent: finalAgent,
        ...(finalModel ? { model: finalModel } : {}),
        ...(finalEffort ? { effort: finalEffort } : {}),
        ...(finalStartIn ? { start_in: finalStartIn } : {}),
        attachments: [],
        thread_id: null,
        handled_through: null,
        triggers,
        reach,
        ...(reader ? { reader } : {}),
        ...(curator ? { curator } : {}),
        grouping,
        ...(icon ? { icon } : {}),
        ...(goal ? { goal } : {}),
        ...(apps ? { apps } : {}),
        ...(createKey ? { create_key: createKey } : {}),
        created_at: at,
        updated_at: at,
      };
      const saved = store.putScheduledThread(record, inbox);
      return rowOf(saved, await readerStateAsync(saved));
    },

    async update(id: string, input: InboxSuperCreateInput): Promise<InboxSuperRow> {
      const prev = found(id);
      const patch: Partial<InboxScheduledThread> = { updated_at: iso() };
      if (input.name !== undefined) {
        if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > NAME_MAX) {
          throw new InboxError("validation_error", `name: 1 to ${NAME_MAX} characters.`, { field: "name" });
        }
        patch.name = input.name.trim().replace(/\s+/g, " ");
      }
      if (input.triggers !== undefined) patch.triggers = parseTriggers(input.triggers);
      if (input.reach !== undefined) patch.reach = parseReach(input.reach);
      if (input.grouping !== undefined) patch.grouping = parseGrouping(input.grouping, patch.triggers ?? prev.triggers);
      if (input.icon !== undefined) patch.icon = parseIcon(input.icon);
      if (input.goal !== undefined) patch.goal = parseGoal(input.goal);
      if (input.apps !== undefined) patch.apps = parseApps(input.apps);
      if (input.folder !== undefined) patch.folder = await parseFolder(input.folder);
      if (input.agent !== undefined && typeof input.agent === "string" && input.agent.trim()) patch.agent = input.agent.trim();
      if (input.model !== undefined) patch.model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : undefined;
      if (input.effort !== undefined) patch.effort = typeof input.effort === "string" && input.effort.trim() ? input.effort.trim() : undefined;
      if (input.start_in !== undefined) patch.start_in = parseStartIn(input.start_in, "start_in");
      if (input.prompt !== undefined) patch.prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, PROMPT_MAX) : "";
      if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);
      if ((patch.triggers ?? prev.triggers ?? []).some((t) => t.kind === "watch")) patch.reach = "every";

      const nextReach = patch.reach ?? prev.reach ?? "every";
      const nextPrompt = patch.prompt ?? prev.prompt;
      if (nextReach === "needs_me" && !nextPrompt.trim()) {
        throw new InboxError("validation_error", "prompt: tell the reading agent what to bring you.", { field: "prompt" });
      }

      if (nextReach === "every") {
        patch.reader = undefined;
        patch.curator = undefined;
      } else {
        const nextFolder = patch.folder ?? prev.folder;
        const nextAgent = patch.agent ?? prev.agent;
        // A sent "" clears the model or effort (back to the agent's default): the launch then drops it too.
        const nextModel = input.model !== undefined ? patch.model : prev.model;
        const nextEffort = input.effort !== undefined ? patch.effort : prev.effort;
        const nextStartIn = input.start_in !== undefined ? patch.start_in : prev.start_in;

        if (input.reader !== undefined) {
          const parsedReader = parseReader(input.reader);
          patch.reader = parsedReader ?? { kind: "new" };
          patch.curator =
            patch.reader.kind === "session"
              ? { kind: "session", host: patch.reader.host, session: patch.reader.session }
              : {
                  kind: "launch",
                  agent: nextAgent,
                  ...(nextModel ? { model: nextModel } : {}),
                  ...(nextEffort ? { effort: nextEffort } : {}),
                  ...(nextStartIn ? { start_in: nextStartIn } : {}),
                  folder: nextFolder,
                };
        } else if (input.curator !== undefined) {
          const parsedCurator = await parseCurator(input.curator, nextReach, {
            agent: nextAgent,
            model: nextModel,
            effort: nextEffort,
            start_in: nextStartIn,
            folder: nextFolder,
          });
          patch.curator = parsedCurator;
          patch.reader =
            parsedCurator?.kind === "session"
              ? { kind: "session", host: parsedCurator.host, session: parsedCurator.session }
              : { kind: "new" };
          if (parsedCurator?.kind === "launch") {
            patch.agent = parsedCurator.agent;
            patch.model = parsedCurator.model;
            patch.effort = parsedCurator.effort;
            patch.start_in = parsedCurator.start_in;
            patch.folder = parsedCurator.folder;
          }
        } else {
          const keepReader = prev.reader ?? (prev.curator?.kind === "session" ? { kind: "session" as const, host: prev.curator.host, session: prev.curator.session } : { kind: "new" as const });
          patch.reader = keepReader;
          if (keepReader.kind === "new") {
            patch.curator = {
              kind: "launch",
              agent: nextAgent,
              ...(nextModel ? { model: nextModel } : {}),
              ...(nextEffort ? { effort: nextEffort } : {}),
              ...(nextStartIn ? { start_in: nextStartIn } : {}),
              folder: nextFolder,
            };
          }
        }
      }

      const saved = store.putScheduledThread({ ...prev, ...patch });
      if (!saved.enabled) curatorEngine.clearSuper(saved.id);
      // A check under way ran with the old settings: it stops, and the next one runs with these.
      const ranWith = (r: InboxScheduledThread) => JSON.stringify([r.triggers, r.agent, r.model ?? null, r.effort ?? null, r.folder]);
      if (watchTriggerOf(prev) && (!saved.enabled || ranWith(prev) !== ranWith(saved))) watch.stop(saved.id);
      if (prev.reach === "needs_me" && saved.reach === "every") {
        // Never strand queued or in-flight curated events when switching back to "Every event":
        // move both queues through the "Every event" pacer and stop any active ephemeral launches.
        const strandedWaiting = ledger.getWaitingCurate(saved.id);
        const strandedInFlight = ledger.getInFlightCurate(saved.id);
        const stranded = [
          ...strandedWaiting.map((w) => ({ event: w.event, count: w.count })),
          ...strandedInFlight.map((t) => ({ event: t.event, count: t.count })),
        ];
        // Re-queued first, paused or not, and only then cleared. Switched off, the pacer is paused: they wait on disk
        // with its other pending events and go when the switch is on again (`resumePending`).
        if (stranded.length > 0) {
          if (deps.on()) {
            pacer.enqueueBatch(saved.id, stranded);
          } else {
            const pending = ledger.getPending(saved.id);
            const held = new Set(pending.map((p) => p.event.external_key));
            ledger.setPending(saved.id, [...pending, ...stranded.filter((s) => !held.has(s.event.external_key))]);
          }
        }
        curatorEngine.clearSuper(saved.id);
        ledger.setWaitingCurate(saved.id, []);
        ledger.setInFlightCurate(saved.id, []);
      }
      if (input.triggers !== undefined && composioTriggerOf(prev)) {
        void composioClient.removeTriggerInstances(id).catch(() => {});
      }
      return rowOf(saved, await readerStateAsync(saved));
    },

    setOn(id: string, on: boolean): InboxSuperRow {
      const prev = found(id);
      const at = iso();
      const saved = store.putScheduledThread({
        ...prev,
        enabled: on,
        approved_at: on ? (prev.approved_at ?? at) : prev.approved_at,
        updated_at: at,
      });
      if (!on) {
        curatorEngine.clearSuper(id);
        watch.stop(id);
        if (composioTriggerOf(saved)) {
          void composioClient.removeTriggerInstances(id).catch(() => {});
        }
      } else {
        wake(saved);
      }
      return rowOf(saved);
    },

    /**
     * Delete. The record keeps its switch and its ledger (what it has seen, its quiet entries and counts), so the
     * window's Undo (`restore`) brings it back as it was; the ledger goes with a prune an hour on (`tick`).
     */
    remove(id: string): void {
      const prev = found(id);
      const at = iso();
      store.putScheduledThread({ ...prev, deleted_at: at, updated_at: at });
      curatorEngine.clearSuper(id);
      watch.stop(id);
      pacer.drop(id);
      if (composioTriggerOf(prev)) {
        void composioClient.removeTriggerInstances(id).catch(() => {});
      }
    },

    /** The window's Undo of a delete: the record back as it was (its threads never went); an on one picks up where it was. */
    restore(id: string): InboxSuperRow {
      const deleted = store.deletedScheduledThread(id);
      if (!deleted || !hasTriggers(deleted)) return rowOf(found(id));
      const { deleted_at: _deleted, ...record } = deleted;
      const saved = store.putScheduledThread({ ...record, updated_at: iso() });
      if (saved.enabled && deps.on()) {
        const pending = ledger.getPending(id);
        if (pending.length > 0) pacer.enqueueBatch(id, pending);
        wake(saved);
      }
      return rowOf(saved);
    },

    ingest,
    pollNow,
    dryRun,
    tryTriggers,
    tick,
    resumePending,
    applyVerdict: (raw: Record<string, unknown>): InboxSuperVerdictResult => (watch.owns(raw.event_id) ? watch.applyVerdict(raw) : curatorEngine.applyVerdict(raw)),
    watch,
    /** `plannotator inbox composio <run> list|run`: a check's app tools (inbox-super-watch-tools.ts). */
    watchComposio: (raw: Record<string, unknown>) => watchTools.handle(raw),
    promoteQuiet: (superThreadId: string, eventId: string): InboxSuperPromoteResult => curatorEngine.promoteQuiet(superThreadId, eventId),
    readNow: (superThreadId: string): Promise<{ ok: true }> => curatorEngine.readNow(superThreadId),

    /**
     * Inject a safe synthetic test event through the real ledger + pacer + store pipeline.
     * Never accepts raw unescaped `body` so caller input can never plant question/run blocks.
     */
    sendTestEvent(
      id: string,
      overrides: {
        title?: string;
        external_key?: string;
        url?: string;
        version?: string;
        occurred_at?: string;
        reason?: string;
        entity_key?: string;
        entity_label?: string;
      } = {},
    ): { queued: number; deduped: number } {
      const record = found(id);
      const at = iso();
      const compTrigger = composioTriggerOf(record);
      const safeName = escapeMarkdownText(record.name, NAME_MAX);
      const titlePlain = overrides.title ? sanitizePlainText(overrides.title, 160) : `${record.name}: Test notification`;
      const titleEscaped = escapeMarkdownText(titlePlain, 160);
      if (compTrigger) {
        const toolkitName = displayNameForToolkit(compTrigger.toolkit, compTrigger.toolkit_name);
        const url = overrides.url ? safeExternalUrl(overrides.url) : undefined;
        const safeCompName = escapeComposioMarkdown(record.name, NAME_MAX);
        const safeCompTitle = escapeComposioMarkdown(titlePlain, 160);
        const event: InboxSuperIncomingEvent = {
          source: sourceForToolkit(compTrigger.toolkit),
          toolkit: compTrigger.toolkit,
          toolkit_name: toolkitName,
          external_key: overrides.external_key
            ? sanitizePlainText(overrides.external_key, 120)
            : `composio:${compTrigger.toolkit}:test:${record.id}:${Math.floor(now() / 1000)}`,
          version: overrides.version ?? at,
          title: titlePlain,
          body: url
            ? `**Test event** for **${safeCompName}** (${escapeComposioMarkdown(toolkitName, 40)})\n\n[${safeCompTitle}](${url})`
            : `**Test event** for **${safeCompName}** (${escapeComposioMarkdown(toolkitName, 40)})\n\n**${safeCompTitle}**`,
          ...(url ? { url } : {}),
          occurred_at: overrides.occurred_at ?? at,
          reason: overrides.reason ? sanitizePlainText(overrides.reason, 40) : (compTrigger.triggers[0]?.toLowerCase() ?? "test"),
          ...(overrides.entity_key ? { entity_key: sanitizePlainText(overrides.entity_key, 120) } : {}),
          ...(overrides.entity_label ? { entity_label: sanitizePlainText(overrides.entity_label, 80) } : {}),
        };
        return ingest(id, [event]);
      }

      const kind = record.triggers?.[0]?.kind ?? "github";
      const source = kind === "watch" ? "schedule" : kind;
      const url = overrides.url ? safeGitHubUrl(overrides.url) : "https://github.com/backnotprop/plannotator";
      const event: InboxSuperIncomingEvent = {
        source,
        external_key: overrides.external_key ? sanitizePlainText(overrides.external_key, 120) : `gh:test/${record.id}#${Math.floor(now() / 1000)}`,
        version: overrides.version ?? at,
        title: titlePlain,
        body: `**Test event** for **${safeName}**\n\n[${titleEscaped}](${url})`,
        url,
        occurred_at: overrides.occurred_at ?? at,
        reason: overrides.reason ? sanitizePlainText(overrides.reason, 40) : "mention",
      };
      return ingest(id, [event]);
    },

    quiet(id: string, opts?: { limit?: number; before?: string | null; verdicts?: readonly InboxSuperVerdict[] }): InboxSuperQuietPage {
      found(id);
      return ledger.listQuiet(id, opts);
    },

    counts(): Record<string, InboxSuperCountEntry> {
      const out: Record<string, InboxSuperCountEntry> = {};
      for (const r of store.scheduledThreads("all")) {
        if (hasTriggers(r)) out[r.id] = countsOf(r.id);
      }
      return out;
    },

    githubStatus,
    composioStatus,
    saveComposioKey,
    listComposioToolkits,
    listComposioTriggerTypes,
    listComposioToolkitOptions,
    createComposioConnectLink,
    disconnectComposioAccount,
    fetchComposioToolkitLogo: (slug: string) => composioClient.fetchToolkitLogo(slug),

    /** Throttled count subscription (at most once every 10s across all Super Threads). */
    subscribeCounts(listener: (counts: Record<string, InboxSuperCountEntry>) => void): () => void {
      countListeners.add(listener);
      return () => {
        countListeners.delete(listener);
      };
    },

    flushCountsNow: flushCounts,

    changed(): void {
      if (deps.on()) {
        resumePending();
        void curatorEngine.tick();
      } else {
        // Pause draining immediately without erasing durable pending items on disk.
        pacer.pause();
        curatorEngine.stop();
        watch.stopAll();
        pendingResumed = false;
      }
    },

    stop(): void {
      unsubLedger();
      if (countTimer) {
        clearTimeout(countTimer);
        countTimer = null;
      }
      countListeners.clear();
      curatorEngine.stop();
      watch.stopAll();
      pacer.stop();
    },
  };
}

export type InboxSuperThreads = ReturnType<typeof createInboxSuperThreads>;
