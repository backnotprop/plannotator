/**
 * Super Threads engine (Step 1: GitHub · Every event · No AI, growing out of `scheduled.jsonl`).
 *
 * Contract aligned with the window UI:
 * - Grows `InboxScheduledThread` with `triggers[]`, `reach: "every"` (`"needs_me"` refused in Step 1),
 *   `grouping: "rolling" | "per_item" | "per_day"`, `icon?`, `goal?`.
 * - Strictly isolated from Routines: only records with `triggers.length > 0` belong here.
 * - Shares Routines' single 30s clock (`tick()` invoked by `inbox-scheduled.ts` — no duplicate timer).
 * - One shared GitHub `/notifications` fetch per tick fanned out across all enabled GitHub Super Threads,
 *   using async cached token resolution with 401 invalidation.
 * - Per-thread sidecar ledger (`<dataDir>/inbox/super/<id>/`) with zero disk spam on dedupes and
 *   durable `pending` queue persisted BEFORE advancing GitHub's `Last-Modified` cursor.
 * - Global write budget (`InboxSuperPacer`): max 1 `InboxStore` write / 2s globally + 10s gap per Super Thread,
 *   collapsing bursts of >= 5 into a single escaped digest line.
 * - Quiet/surfaced/`today` count updates coalesce to at most once every 10s on `event: super-counts`.
 */
import { basename, join } from "node:path";
import type { InboxScheduledFolder, InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import type {
  InboxSuperCountEntry,
  InboxSuperGoal,
  InboxSuperGrouping,
  InboxSuperIncomingEvent,
  InboxSuperQuietPage,
  InboxSuperReach,
  InboxSuperTrigger,
  InboxSuperVerdict,
} from "@plannotator/core/inbox-super-types";
import { inboxId, type InboxMessage, type InboxProject } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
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
const COUNT_EMIT_MIN_MS = 10_000;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
const GITHUB_SOURCE_KEY = "github:notifications";

export function createInboxSuperThreads(deps: {
  dataDir: string;
  store: InboxStore;
  /** Hidden experimental switch (`experimental.super` / `PLANNOTATOR_EXPERIMENTAL=super`): nothing polls while off. */
  on: () => boolean;
  resolveProject: (path: string) => Promise<InboxProject>;
  ledger?: InboxSuperEventLedger;
  githubToken?: GitHubTokenResolver;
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
  const tokenCache = createCachedGitHubTokenResolver({ resolveRaw: deps.githubToken, now });
  const countThrottleMs = Math.max(0, deps.countThrottleMs ?? COUNT_EMIT_MIN_MS);

  let githubPollInflight: Promise<Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null }>> | null = null;
  let githubNextPollAt = 0;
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

  const projectFor = (record: InboxScheduledThread): string => {
    if ("project_id" in record.folder && store.project(record.folder.project_id)) return record.folder.project_id;
    if ("path" in record.folder) {
      const root = (record.folder as { path: string }).path;
      const existing = store.allProjects().find((p) => p.root === root);
      if (existing) return existing.id;
      return store.ensureProject({ name: basename(root) || root, root }).id;
    }
    const existingThread = record.thread_id ? store.message(record.thread_id) : null;
    if (existingThread && store.project(existingThread.project_id)) return existingThread.project_id;
    // Hidden backing project so unbound Super Threads never create a `"scratch"` entry under sidebar Projects.
    return store.ensureProject({ name: "Super threads", root: join(deps.dataDir, "inbox", "super"), hidden: true }).id;
  };

  const formatDigestBody = (
    record: InboxScheduledThread,
    events: Array<{ event: InboxSuperIncomingEvent; count: number }>,
    totalCount: number,
  ): string => {
    const lines = [
      `**${totalCount} new events** from ${escapeMarkdownText(record.name, NAME_MAX)} (collapsed to keep your Inbox calm):`,
      "",
      ...events.map(({ event, count }) => {
        const suffix = count > 1 ? ` (×${count})` : "";
        const safeTitle = escapeMarkdownText(event.title, 160);
        return event.url ? `- [${safeTitle}](${safeGitHubUrl(event.url)})${suffix}` : `- ${safeTitle}${suffix}`;
      }),
    ];
    return lines.join("\n");
  };

  const formatSingleBody = (event: InboxSuperIncomingEvent, count: number): string =>
    count > 1 ? `${event.body}\n\n_Collapsed ${count} occurrences._` : event.body;

  /** Surface one paced emission into `InboxStore` via `writeSuperLine` and record in the sidecar ledger. */
  const surfaceEmission = (emission: PacedSuperEmission): InboxMessage | null => {
    const record = store.scheduledThread(emission.super_thread_id);
    if (!record || record.deleted_at || !hasTriggers(record)) return null;
    const projectId = projectFor(record);
    const grouping: InboxSuperGrouping = record.grouping ?? (githubTriggerOf(record) ? "per_item" : "rolling");

    if (emission.kind === "digest") {
      const lead = emission.events[0]!.event;
      const digestKey = `sup:digest:${record.id}:${now()}:${emission.events.length}`;
      const targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
      const { message } = store.writeSuperLine({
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
      for (const item of emission.events) {
        ledger.record({
          super_thread_id: record.id,
          source: item.event.source,
          external_key: item.event.external_key,
          version: item.event.version,
          title: item.event.title,
          url: item.event.url,
          verdict: "digest",
          count: item.count,
          thread_id: message.thread_id,
          message_id: message.id,
          occurred_at: item.event.occurred_at,
        });
      }
      return message;
    }

    const { event, count } = emission;
    const dayKey = `day:${event.occurred_at.slice(0, 10)}`;
    const lookupKey = grouping === "per_day" ? dayKey : event.external_key;
    const prevKey = ledger.lookupKey(record.id, lookupKey);
    let targetThreadId: string | null = null;
    if (grouping === "rolling") {
      targetThreadId = record.thread_id && store.message(record.thread_id) ? record.thread_id : null;
    } else if (prevKey?.thread_id && store.message(prevKey.thread_id)) {
      targetThreadId = prevKey.thread_id;
    }
    const idempotencyKey = `sup:${record.id}:${event.external_key}:${event.version ?? event.occurred_at}`;
    const { message } = store.writeSuperLine({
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
    ledger.linkSurfaced(record.id, event.external_key, message.thread_id, message.id, event.version);
    ledger.record({
      super_thread_id: record.id,
      source: event.source,
      external_key: event.external_key,
      version: event.version,
      title: event.title,
      url: event.url,
      verdict: "surfaced",
      count,
      thread_id: message.thread_id,
      message_id: message.id,
      occurred_at: event.occurred_at,
    });
    return message;
  };

  const pacer: InboxSuperPacer = createSuperPacer({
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

  /** Validate one trigger entry (Step 1: `github`). */
  const parseOneTrigger = (value: unknown): InboxSuperTrigger => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new InboxError("validation_error", "triggers[]: { kind: 'github', repos?, reasons?, poll_seconds? }.", { field: "triggers" });
    }
    const v = value as Record<string, unknown>;
    if (v.kind !== "github") {
      throw new InboxError("validation_error", "triggers[].kind: currently supports 'github'.", { field: "triggers" });
    }
    const repos =
      v.repos === undefined
        ? undefined
        : Array.isArray(v.repos) && v.repos.every((r) => typeof r === "string")
          ? v.repos.map((r) => r.trim()).filter(Boolean)
          : (() => {
              throw new InboxError("validation_error", "triggers[].repos: list of 'owner/repo' strings.", { field: "triggers" });
            })();
    const reasons =
      v.reasons === undefined
        ? undefined
        : Array.isArray(v.reasons) && v.reasons.every((r) => typeof r === "string")
          ? v.reasons.map((r) => r.trim()).filter(Boolean)
          : (() => {
              throw new InboxError("validation_error", "triggers[].reasons: list of reason strings.", { field: "triggers" });
            })();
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

  /** Step 1 ships `"every"` only; refuse `"needs_me"` explicitly rather than silently surfacing everything. */
  const parseReach = (value: unknown): InboxSuperReach => {
    if (value === undefined || value === "every") return "every";
    if (value === "needs_me") {
      throw new InboxError("validation_error", "reach: 'needs_me' is not available yet; use 'every'.", { field: "reach" });
    }
    throw new InboxError("validation_error", "reach: must be 'every'.", { field: "reach" });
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
   * - Unchanged versions increment `state.json` `deduped` only (ZERO JSONL appends, ZERO `InboxStore` writes).
   * - New/changed events enter the pacer (which persists `pending` to `state.json` before surfacing).
   */
  const ingest = (superThreadId: string, events: readonly InboxSuperIncomingEvent[]): { queued: number; deduped: number } => {
    const record = found(superThreadId);
    const fresh: InboxSuperIncomingEvent[] = [];
    let deduped = 0;
    for (const event of events) {
      const seen = ledger.lookupKey(record.id, event.external_key);
      if (seen && event.version && seen.version === event.version) {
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
  ): Promise<Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null }>> => {
    if (githubPollInflight) return githubPollInflight;
    const run = (async () => {
      const outcomes = new Map<string, { queued: number; deduped: number; not_modified: boolean; error: string | null }>();
      const ghTargets = targets.filter((r) => githubTriggerOf(r) !== null);
      if (ghTargets.length === 0) return outcomes;

      const requestedMin = Math.min(...ghTargets.map((r) => githubTriggerOf(r)!.poll_seconds ?? 60));
      const tokenResult = await tokenCache.resolve();
      const polledAt = iso();
      if (!tokenResult) {
        const error = "GitHub is not signed in. Run `gh auth login` or set GITHUB_TOKEN.";
        const waitSec = computePollSeconds(requestedMin);
        githubNextPollAt = now() + waitSec * 1000;
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, { poll_interval_s: waitSec, last_poll_at: polledAt, last_error: error });
        for (const record of ghTargets) {
          ledger.notePoll(record.id, polledAt, error);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error });
        }
        return outcomes;
      }

      const cur = ledger.sourceCursor(GITHUB_SOURCE_KEY);
      const result = await fetchGitHubNotifications({
        token: tokenResult.token,
        lastModified: cur.last_modified,
        requestedPollSeconds: requestedMin,
        fetchImpl: deps.githubFetch,
        apiBase: deps.githubApiBase,
      });
      if (result.unauthorized) tokenCache.invalidate();
      githubNextPollAt = now() + result.pollIntervalSeconds * 1000;

      if (result.error) {
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
          poll_interval_s: result.pollIntervalSeconds,
          last_poll_at: polledAt,
          last_error: result.error,
        });
        for (const record of ghTargets) {
          ledger.notePoll(record.id, polledAt, result.error);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: false, error: result.error });
        }
        return outcomes;
      }

      if (result.notModified) {
        ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
          last_modified: result.lastModified,
          poll_interval_s: result.pollIntervalSeconds,
          last_poll_at: polledAt,
          last_error: null,
        });
        for (const record of ghTargets) {
          ledger.notePoll(record.id, polledAt, null);
          outcomes.set(record.id, { queued: 0, deduped: 0, not_modified: true, error: null });
        }
        return outcomes;
      }

      // Persist every target's pending queue BEFORE advancing the shared Last-Modified cursor.
      for (const record of ghTargets) {
        const trigger = githubTriggerOf(record)!;
        const filtered = filterGitHubEvents(result.items, trigger);
        const { queued, deduped } = ingest(record.id, filtered);
        ledger.notePoll(record.id, polledAt, null);
        outcomes.set(record.id, { queued, deduped, not_modified: false, error: null });
      }
      ledger.saveSourceCursor(GITHUB_SOURCE_KEY, {
        last_modified: result.lastModified,
        poll_interval_s: result.pollIntervalSeconds,
        last_poll_at: polledAt,
        last_error: null,
      });
      return outcomes;
    })().finally(() => {
      githubPollInflight = null;
    });
    githubPollInflight = run;
    return run;
  };

  /** Poll on demand for one Super Thread (fans out to enabled siblings too so shared Last-Modified stays safe). */
  const pollNow = async (
    id: string,
  ): Promise<{ polled: boolean; queued: number; deduped: number; not_modified: boolean; error: string | null }> => {
    const target = found(id);
    if (!githubTriggerOf(target)) return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null };
    const targetsById = new Map<string, InboxScheduledThread>([[target.id, target]]);
    for (const r of store.scheduledThreads()) {
      if (hasTriggers(r) && r.enabled && !r.deleted_at && githubTriggerOf(r)) targetsById.set(r.id, r);
    }
    const outcomes = await pollGitHubShared([...targetsById.values()]);
    const mine = outcomes.get(id);
    if (!mine) return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null };
    return { polled: true, ...mine };
  };

  /** Re-enqueue any durable pending events left over from before a restart. */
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
      const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
      const at = iso();
      const record: InboxScheduledThread = {
        id: inboxId("sch"),
        name: input.name.trim().replace(/\s+/g, " "),
        enabled,
        approved_at: enabled ? at : null,
        prompt: typeof input.prompt === "string" ? input.prompt.trim() : "",
        schedule: null,
        if_missed: "skip",
        runs_on: "this_computer",
        folder,
        agent: typeof input.agent === "string" && input.agent.trim() ? input.agent.trim() : "claude-code",
        ...(typeof input.model === "string" && input.model.trim() ? { model: input.model.trim() } : {}),
        ...(typeof input.effort === "string" && input.effort.trim() ? { effort: input.effort.trim() } : {}),
        attachments: [],
        thread_id: null,
        handled_through: null,
        triggers,
        reach,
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
      if (input.prompt !== undefined) patch.prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);
      const saved = store.putScheduledThread({ ...prev, ...patch });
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
      if (on) githubNextPollAt = 0;
      return rowOf(saved);
    },

    remove(id: string): void {
      const prev = found(id);
      const at = iso();
      store.putScheduledThread({ ...prev, enabled: false, deleted_at: at, updated_at: at });
      ledger.setPending(id, []);
    },

    ingest,
    pollNow,
    tick,
    resumePending,

    /** Inject a synthetic test event through the real ledger + pacer + store pipeline (for UI/QA). */
    sendTestEvent(id: string, overrides: Partial<InboxSuperIncomingEvent> = {}): { queued: number; deduped: number } {
      const record = found(id);
      const at = iso();
      const source = record.triggers?.[0]?.kind ?? "github";
      const safeName = escapeMarkdownText(record.name, NAME_MAX);
      const event: InboxSuperIncomingEvent = {
        source,
        external_key: overrides.external_key ?? `gh:test/${record.id}#${Math.floor(now() / 1000)}`,
        version: overrides.version ?? at,
        title: overrides.title ? sanitizePlainText(overrides.title, 160) : `${record.name}: Test notification`,
        body: overrides.body ?? `**Test event** for **${safeName}**\n\nSent to verify Super Thread delivery, icons, and pacing.`,
        url: overrides.url ? safeGitHubUrl(overrides.url) : "https://github.com/backnotprop/plannotator",
        occurred_at: overrides.occurred_at ?? at,
        reason: overrides.reason ?? "mention",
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

    async githubStatus(): Promise<{ connected: boolean; via: "keychain" | "env" | "gh" | null }> {
      const resolved = await tokenCache.resolve();
      return resolved ? { connected: true, via: resolved.via } : { connected: false, via: null };
    },

    /** Throttled count subscription (at most once every 10s across all Super Threads). */
    subscribeCounts(listener: (counts: Record<string, InboxSuperCountEntry>) => void): () => void {
      countListeners.add(listener);
      return () => {
        countListeners.delete(listener);
      };
    },

    flushCountsNow: flushCounts,

    changed(): void {
      if (deps.on()) resumePending();
    },

    stop(): void {
      unsubLedger();
      if (countTimer) {
        clearTimeout(countTimer);
        countTimer = null;
      }
      countListeners.clear();
      pacer.stop();
    },
  };
}

export type InboxSuperThreads = ReturnType<typeof createInboxSuperThreads>;
