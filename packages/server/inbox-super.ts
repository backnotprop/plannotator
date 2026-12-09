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
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import type { InboxScheduledFolder, InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import {
  inboxId,
  isInboxStartIn,
  type InboxMessage,
  type InboxProject,
  type InboxStartIn,
  type InboxSuperCountEntry,
  type InboxSuperCurator,
  type InboxSuperDryRunResult,
  type InboxSuperGitHubStatus,
  type InboxSuperGoal,
  type InboxSuperGrouping,
  type InboxSuperIncomingEvent,
  type InboxSuperPollResult,
  type InboxSuperPromoteResult,
  type InboxSuperQuietPage,
  type InboxSuperReach,
  type InboxSuperTrigger,
  type InboxSuperVerdict,
  type InboxSuperVerdictResult,
} from "@plannotator/core/inbox-types";
export type { InboxSuperDryRunResult, InboxSuperPollResult, InboxSuperPromoteResult, InboxSuperVerdictResult };
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import {
  createSuperCurateWakes,
  createSuperCurator,
  type SuperCurateLauncher,
  type SuperCurateSessionDeliverResult,
  type SuperCurateSurfaceContext,
  type SuperCurateWakes,
} from "./inbox-super-curate";
import type { CuratePromptRenderer } from "./inbox-super-curate-prompt";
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
  name?: unknown;
  triggers?: unknown;
  reach?: unknown;
  curator?: unknown;
  grouping?: unknown;
  icon?: unknown;
  goal?: unknown;
  folder?: unknown;
  prompt?: unknown;
  agent?: unknown;
  model?: unknown;
  effort?: unknown;
  enabled?: unknown;
}

export interface InboxSuperRow extends InboxScheduledThread {
  counts: InboxSuperCountEntry;
}

const NAME_MAX = 80;
const ICON_MAX = 40;
const PROMPT_MAX = 4_000;
const MAX_REPOS = 50;
const MAX_REASONS = 20;
const DIGEST_MAX_LINES = 30;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REASON_RE = /^[a-z][a-z0-9_]{0,39}$/;
const COUNT_EMIT_MIN_MS = 10_000;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
const GITHUB_SOURCE_KEY = "github:notifications";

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
  curateRenderPrompt?: CuratePromptRenderer;
  curateMaxPerHour?: number;
  curateSessionBatchMs?: number;
  curateTimeoutMs?: number;
  curateMaxBatchSize?: number;
  curateMaxConcurrentLaunches?: number;
  githubToken?: GitHubTokenResolver;
  ghInstalled?: () => boolean;
  githubFetch?: GitHubFetch;
  githubApiBase?: string;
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
  const countThrottleMs = Math.max(0, deps.countThrottleMs ?? COUNT_EMIT_MIN_MS);

  let githubPollInflight: Promise<
    Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null; error_code: string | null }>
  > | null = null;
  const savedCursor = ledger.sourceCursor(GITHUB_SOURCE_KEY);
  const savedRetryMs = savedCursor.retry_at ? Date.parse(savedCursor.retry_at) : NaN;
  let githubRateLimitedUntil = Number.isFinite(savedRetryMs) && savedRetryMs > now() ? savedRetryMs : 0;
  let githubNextPollAt = githubRateLimitedUntil;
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
    for (const id of dirtyCounts) patch[id] = ledger.counts(id);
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
  const githubTriggerOf = (record: InboxScheduledThread) => record.triggers?.find((t) => t.kind === "github") ?? null;

  const found = (id: string): InboxScheduledThread => {
    const record = store.scheduledThread(id);
    if (!record || !hasTriggers(record)) throw new InboxError("super_thread_not_found", `No super thread ${id}.`);
    return record;
  };

  /**
   * Resolve the project for a surfaced message:
   * - Explicit project or folder bound on the Super Thread -> that real project.
   * - Unbound Super Thread -> hidden backing project named for the real repo (or source),
   *   so it never appears under sidebar Projects and never leaks `"in super"`.
   */
  const projectFor = (record: InboxScheduledThread, eventRepo?: string): string => {
    if ("project_id" in record.folder && store.project(record.folder.project_id)) return record.folder.project_id;
    if ("path" in record.folder) {
      const root = (record.folder as { path: string }).path;
      const existing = store.allProjects().find((p) => p.root === root);
      if (existing) return existing.id;
      return store.ensureProject({ name: basename(root) || root, root }).id;
    }
    const ghTrigger = githubTriggerOf(record);
    const repoLabel =
      (eventRepo && sanitizePlainText(eventRepo, 120)) ||
      (ghTrigger?.repos && ghTrigger.repos.length === 1 ? ghTrigger.repos[0]! : null);
    const label = repoLabel || "GitHub";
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
      `**${totalCount} new events** from ${escapeMarkdownText(record.name, NAME_MAX)} (collapsed to keep your Inbox calm):`,
      "",
      ...shown.map(({ event, count }) => {
        const suffix = count > 1 ? ` (×${count})` : "";
        const safeTitle = escapeMarkdownText(event.title, 160);
        return event.url ? `- [${safeTitle}](${safeGitHubUrl(event.url)})${suffix}` : `- ${safeTitle}${suffix}`;
      }),
    ];
    if (overflow > 0) lines.push(`- _…and ${overflow} more_`);
    return lines.join("\n");
  };

  const formatSingleBody = (event: InboxSuperIncomingEvent, count: number): string =>
    count > 1 ? `${event.body}\n\n_Collapsed ${count} occurrences._` : event.body;

  const formatCuratedBody = (
    event: InboxSuperIncomingEvent,
    count: number,
    ctx: SuperCurateSurfaceContext,
  ): string => {
    const parts: string[] = [];
    if (ctx.summary) parts.push(ctx.summary);
    if (event.body) parts.push(event.body);
    if (ctx.draft) {
      const quoted = ctx.draft
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      parts.push(`**Draft reply (not sent):**\n${quoted}`);
    }
    if (count > 1) parts.push(`_Collapsed ${count} occurrences._`);
    if (ctx.reason) parts.push(`_${escapeMarkdownText(ctx.reason, 240)}_`);
    return parts.join("\n\n") || escapeMarkdownText(event.title, 240);
  };

  /** Surface one curated event directly into a real Inbox thread (on `bring`, fail-safe fallback, or "Bring to Inbox"). */
  const surfaceCuratedEvent = (
    record: InboxScheduledThread,
    event: InboxSuperIncomingEvent,
    count: number,
    ctx: SuperCurateSurfaceContext,
  ): { thread_id: string; message_id: string } | null => {
    if (!deps.on()) return null;
    const grouping: InboxSuperGrouping = record.grouping ?? (githubTriggerOf(record) ? "per_item" : "rolling");
    const version = event.version ?? event.occurred_at;
    const projectId = projectFor(record, event.repo);
    const dayKey = `day:${event.occurred_at.slice(0, 10)}`;
    const lookupKey = grouping === "per_day" ? dayKey : event.external_key;
    const prevKey = ledger.lookupKey(record.id, lookupKey);
    let targetThreadId: string | null = null;
    if (grouping === "rolling") {
      targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
    } else if (prevKey?.thread_id && store.message(prevKey.thread_id)) {
      targetThreadId = prevKey.thread_id;
    }
    const idempotencyKey = `sup:curated:${record.id}:${ctx.ticketId ?? event.external_key}:${version}`;
    const { message, replayed } = store.writeSuperLine({
      project_id: projectId,
      thread_id: targetThreadId,
      name: record.name,
      subject: grouping === "per_day" ? `${record.name} · ${event.occurred_at.slice(0, 10)}` : sanitizePlainText(event.title, 140),
      body: formatCuratedBody(event, count, ctx),
      key: idempotencyKey,
      thread_name: grouping === "rolling" ? record.name : null,
      super_event: {
        super_id: record.id,
        source: event.source,
        key: event.external_key,
        ...(event.url ? { url: safeGitHubUrl(event.url) } : {}),
        ...(count > 1 ? { count } : {}),
        name: record.name,
        grouping,
        ...(record.icon ? { icon: record.icon } : {}),
        ...(ctx.reason ? { curated_reason: ctx.reason } : {}),
      },
    });
    if (grouping === "rolling" && record.thread_id !== message.thread_id) {
      store.putScheduledThread({ ...record, thread_id: message.thread_id, updated_at: iso() });
    }
    if (grouping === "per_day") {
      ledger.linkSurfaced(record.id, dayKey, message.thread_id, message.id);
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
    const grouping: InboxSuperGrouping = record.grouping ?? (githubTriggerOf(record) ? "per_item" : "rolling");

    if (emission.kind === "digest") {
      const lead = emission.events[0]!.event;
      const digestSig = emission.events
        .map(({ event }) => `${event.external_key}@${event.version ?? event.occurred_at}`)
        .sort()
        .join("\n");
      const digestHash = createHash("sha256").update(digestSig).digest("hex").slice(0, 16);
      const digestKey = `sup:digest:${record.id}:${digestHash}`;
      const uniqueRepos = new Set(emission.events.map(({ event }) => event.repo).filter(Boolean));
      const projectId = projectFor(record, uniqueRepos.size === 1 ? [...uniqueRepos][0] : undefined);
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
        // Even on a replayed digest, mark every item's version as seen so GitHub's next poll
        // does not re-ingest them.
        for (const item of emission.events) {
          ledger.markSeen(record.id, item.event.external_key, item.event.version ?? item.event.occurred_at, item.event.occurred_at);
        }
      }
      return message;
    }

    const { event, count } = emission;
    const version = event.version ?? event.occurred_at;
    // Belt-and-suspenders guard: never re-surface an unchanged version if a race or restart re-enqueued it.
    const existingItem = ledger.lookupKey(record.id, event.external_key);
    if (existingItem && (existingItem.version ?? existingItem.last_at) === version) {
      return existingItem.message_id ? store.message(existingItem.message_id) : null;
    }

    const projectId = projectFor(record, event.repo);
    const dayKey = `day:${event.occurred_at.slice(0, 10)}`;
    const lookupKey = grouping === "per_day" ? dayKey : event.external_key;
    const prevKey = ledger.lookupKey(record.id, lookupKey);
    let targetThreadId: string | null = null;
    if (grouping === "rolling") {
      targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
    } else if (prevKey?.thread_id && store.message(prevKey.thread_id)) {
      targetThreadId = prevKey.thread_id;
    }
    const idempotencyKey = `sup:${record.id}:${event.external_key}:${version}`;
    const { message, replayed } = store.writeSuperLine({
      project_id: projectId,
      thread_id: targetThreadId,
      name: record.name,
      subject: grouping === "per_day" ? `${record.name} · ${event.occurred_at.slice(0, 10)}` : sanitizePlainText(event.title, 140),
      body: formatSingleBody(event, count),
      key: idempotencyKey,
      thread_name: grouping === "rolling" ? record.name : null,
      super_event: {
        super_id: record.id,
        source: event.source,
        key: event.external_key,
        ...(event.url ? { url: safeGitHubUrl(event.url) } : {}),
        ...(count > 1 ? { count } : {}),
        name: record.name,
        grouping,
        ...(record.icon ? { icon: record.icon } : {}),
      },
    });
    if (grouping === "rolling" && record.thread_id !== message.thread_id) {
      store.putScheduledThread({ ...record, thread_id: message.thread_id, updated_at: iso() });
    }
    if (grouping === "per_day") {
      ledger.linkSurfaced(record.id, dayKey, message.thread_id, message.id);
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
        .scheduledThreads()
        .filter((r) => hasTriggers(r) && r.enabled && !r.deleted_at && r.reach === "needs_me"),
    deliverToSession: deps.curateSessionDeliver,
    launcher: deps.curateLauncher,
    surfaceEvent: surfaceCuratedEvent,
    renderPrompt: deps.curateRenderPrompt,
    maxPerHour: deps.curateMaxPerHour,
    sessionBatchMs: deps.curateSessionBatchMs,
    timeoutMs: deps.curateTimeoutMs,
    maxBatchSize: deps.curateMaxBatchSize,
    maxConcurrentLaunches: deps.curateMaxConcurrentLaunches,
    now,
    log,
  });

  /** Validate one trigger entry (Step 1: `github`). */
  const parseOneTrigger = (value: unknown): InboxSuperTrigger => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new InboxError("validation_error", "triggers[]: { kind: 'github', repos?, reasons?, poll_seconds? }.", { field: "triggers" });
    }
    const v = value as Record<string, unknown>;
    if (v.kind !== "github") {
      throw new InboxError("validation_error", "triggers[].kind: currently supports 'github'.", { field: "triggers" });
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
    return value.map(parseOneTrigger);
  };

  const parseReach = (value: unknown): InboxSuperReach => {
    if (value === undefined || value === "every") return "every";
    if (value === "needs_me") return "needs_me";
    throw new InboxError("validation_error", "reach: must be 'every' or 'needs_me'.", { field: "reach" });
  };

  const parseCurator = async (
    value: unknown,
    reach: InboxSuperReach,
    fallback: { agent: string; model?: string; effort?: string; folder: InboxScheduledFolder },
  ): Promise<InboxSuperCurator | undefined> => {
    if (value === undefined || value === null) {
      if (reach !== "needs_me") return undefined;
      return {
        kind: "launch",
        agent: fallback.agent,
        ...(fallback.model ? { model: fallback.model } : {}),
        ...(fallback.effort ? { effort: fallback.effort } : {}),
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
      let start_in: InboxStartIn | undefined;
      if (v.start_in !== undefined && v.start_in !== null && v.start_in !== "") {
        if (!isInboxStartIn(v.start_in)) {
          throw new InboxError("validation_error", "curator.start_in: must be 'inbox', 'orca', 'rex', or 't3'.", {
            field: "curator",
          });
        }
        start_in = v.start_in;
      }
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
    if (value === undefined) return triggers?.some((t) => t.kind === "github") ? "per_item" : "rolling";
    if (value !== "rolling" && value !== "per_item" && value !== "per_day") {
      throw new InboxError("validation_error", "grouping: 'rolling', 'per_item', or 'per_day'.", { field: "grouping" });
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
      const project = await deps.resolveProject(v.path.trim());
      return { project_id: project.id };
    }
    throw new InboxError("validation_error", "folder: { project_id }, { path } or { scratch: true }.", { field: "folder" });
  };

  const rowOf = (record: InboxScheduledThread): InboxSuperRow => ({
    ...record,
    counts: ledger.counts(record.id),
  });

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

  /** Poll on demand for one Super Thread (respecting GitHub's poll interval & fanning out to enabled siblings). */
  const pollNow = async (id: string): Promise<InboxSuperPollResult> => {
    const target = found(id);
    if (!githubTriggerOf(target)) {
      return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null, error_code: null };
    }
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
    for (const r of store.scheduledThreads()) {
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

  /** Non-writing dry-run check of GitHub credentials + trigger filters (returns sample matched events). */
  const dryRun = async (id: string): Promise<InboxSuperDryRunResult> => {
    const record = found(id);
    const ghTrigger = githubTriggerOf(record);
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
      maxPages: 1,
    });
    if (res.unauthorized) tokenCache.invalidate();
    if (res.error) {
      const state = res.unauthorized ? "token_rejected" : res.rateLimited ? "rate_limited" : "error";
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
        github: { connected: !res.unauthorized, state, via: probe.via, retry_at: retryAt, error: res.error },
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

  /** Re-enqueue any durable pending events left over from before a restart or pause. */
  const resumePending = (): number => {
    if (pendingResumed || !deps.on()) return 0;
    pendingResumed = true;
    let total = 0;
    for (const record of store.scheduledThreads()) {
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
    if (!deps.on()) return;
    const currentNow = now();
    if (currentNow - lastPruneAt > PRUNE_EVERY_MS) {
      lastPruneAt = currentNow;
      ledger.prune();
    }
    void curatorEngine.tick().catch((error) =>
      log(`Inbox super curate tick failed: ${error instanceof Error ? error.message : String(error)}`),
    );
    const enabledGitHub = store
      .scheduledThreads()
      .filter((r) => hasTriggers(r) && r.enabled && !r.deleted_at && githubTriggerOf(r) !== null);
    if (enabledGitHub.length === 0) return;
    if (currentNow >= githubNextPollAt) {
      void pollGitHubShared(enabledGitHub).catch((error) =>
        log(`Inbox super GitHub poll failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  };

  return {
    ledger,
    pacer,
    curateWakes,
    curator: curatorEngine,

    list(): InboxSuperRow[] {
      return store.scheduledThreads().filter(hasTriggers).map(rowOf);
    },

    get(id: string): InboxSuperRow {
      return rowOf(found(id));
    },

    async create(input: InboxSuperCreateInput): Promise<InboxSuperRow> {
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new InboxError("validation_error", "name: required.", { field: "name" });
      }
      if (input.name.trim().length > NAME_MAX) {
        throw new InboxError("validation_error", `name: at most ${NAME_MAX} characters.`, { field: "name" });
      }
      const triggers = parseTriggers(input.triggers);
      const reach = parseReach(input.reach);
      const grouping = parseGrouping(input.grouping, triggers);
      const icon = parseIcon(input.icon);
      const goal = parseGoal(input.goal);
      const folder = await parseFolder(input.folder);
      const agent = typeof input.agent === "string" && input.agent.trim() ? input.agent.trim() : "claude-code";
      const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : undefined;
      const effort = typeof input.effort === "string" && input.effort.trim() ? input.effort.trim() : undefined;
      const curator = await parseCurator(input.curator, reach, { agent, model, effort, folder });
      const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, PROMPT_MAX) : "";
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
        folder: curator?.kind === "launch" ? curator.folder : folder,
        agent: curator?.kind === "launch" ? curator.agent : agent,
        ...(curator?.kind === "launch"
          ? { ...(curator.model ? { model: curator.model } : {}), ...(curator.effort ? { effort: curator.effort } : {}) }
          : { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }),
        attachments: [],
        thread_id: null,
        handled_through: null,
        triggers,
        reach,
        ...(curator ? { curator } : {}),
        grouping,
        ...(icon ? { icon } : {}),
        ...(goal ? { goal } : {}),
        created_at: at,
        updated_at: at,
      };
      const saved = store.putScheduledThread(record);
      return rowOf(saved);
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
      if (input.folder !== undefined) patch.folder = await parseFolder(input.folder);
      if (input.agent !== undefined && typeof input.agent === "string" && input.agent.trim()) patch.agent = input.agent.trim();
      if (input.model !== undefined) patch.model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : undefined;
      if (input.effort !== undefined) patch.effort = typeof input.effort === "string" && input.effort.trim() ? input.effort.trim() : undefined;
      if (input.prompt !== undefined) patch.prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, PROMPT_MAX) : "";
      if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);
      const nextReach = patch.reach ?? prev.reach ?? "every";
      if (input.curator !== undefined || (input.reach === "needs_me" && !prev.curator)) {
        const fallbackFolder = patch.folder ?? prev.folder;
        const fallbackAgent = patch.agent ?? prev.agent;
        const fallbackModel = patch.model ?? prev.model;
        const fallbackEffort = patch.effort ?? prev.effort;
        const parsedCurator = await parseCurator(input.curator, nextReach, {
          agent: fallbackAgent,
          model: fallbackModel,
          effort: fallbackEffort,
          folder: fallbackFolder,
        });
        patch.curator = parsedCurator;
        if (parsedCurator?.kind === "launch") {
          patch.agent = parsedCurator.agent;
          patch.model = parsedCurator.model;
          patch.effort = parsedCurator.effort;
          patch.folder = parsedCurator.folder;
        }
      }
      const saved = store.putScheduledThread({ ...prev, ...patch });
      if (!saved.enabled) curatorEngine.clearSuper(saved.id);
      return rowOf(saved);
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
      } else {
        // Turning a Super Thread on should check GitHub soon unless GitHub is actively rate-limiting us.
        if (now() >= githubRateLimitedUntil) githubNextPollAt = 0;
        if (saved.reach === "needs_me") void curatorEngine.drainSuper(saved);
      }
      return rowOf(saved);
    },

    remove(id: string): void {
      const prev = found(id);
      const at = iso();
      store.putScheduledThread({ ...prev, enabled: false, deleted_at: at, updated_at: at });
      curatorEngine.clearSuper(id);
      pacer.drop(id);
      ledger.purge(id);
    },

    ingest,
    pollNow,
    dryRun,
    tick,
    resumePending,
    applyVerdict: (raw: Record<string, unknown>): InboxSuperVerdictResult => curatorEngine.applyVerdict(raw),
    promoteQuiet: (superThreadId: string, eventId: string): InboxSuperPromoteResult => curatorEngine.promoteQuiet(superThreadId, eventId),

    /**
     * Inject a safe synthetic test event through the real ledger + pacer + store pipeline.
     * Never accepts raw unescaped `body` so caller input can never plant question/run blocks.
     */
    sendTestEvent(
      id: string,
      overrides: { title?: string; external_key?: string; url?: string; version?: string; occurred_at?: string; reason?: string } = {},
    ): { queued: number; deduped: number } {
      const record = found(id);
      const at = iso();
      const source = record.triggers?.[0]?.kind ?? "github";
      const safeName = escapeMarkdownText(record.name, NAME_MAX);
      const titlePlain = overrides.title ? sanitizePlainText(overrides.title, 160) : `${record.name}: Test notification`;
      const titleEscaped = escapeMarkdownText(titlePlain, 160);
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
      for (const r of store.scheduledThreads()) {
        if (hasTriggers(r)) out[r.id] = ledger.counts(r.id);
      }
      return out;
    },

    githubStatus,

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
      pacer.stop();
    },
  };
}

export type InboxSuperThreads = ReturnType<typeof createInboxSuperThreads>;
