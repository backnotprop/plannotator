/**
 * Super Threads engine (Step 1: GitHub · Every event · No AI, growing out of `scheduled.jsonl`).
 *
 * Contract aligned with the window UI:
 * - Grows `InboxScheduledThread` with `triggers[]`, `reach: "every" | "needs_me"`,
 *   `grouping: "rolling" | "per_item" | "per_day"`, `icon?`, `goal?`.
 * - Raw & deduped events stay strictly in `InboxSuperEventLedger` (day JSONL files).
 * - Global write budget (`InboxSuperPacer`): max ~1 `InboxStore` write / 2s across ALL Super Threads,
 *   collapsing bursts into a single digest line.
 * - Quiet/surfaced count updates emit at most once every 10 seconds on a separate SSE frame,
 *   never touching `InboxStore` or `rowsMemo`.
 */
import { basename } from "node:path";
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
  clampPollSeconds,
  defaultGitHubTokenResolver,
  pollGitHubNotifications,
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
const TICK_CHECK_MS = 10_000;
const COUNT_EMIT_MIN_MS = 10_000;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;

export function createInboxSuperThreads(deps: {
  dataDir: string;
  store: InboxStore;
  /** Hidden experimental switch (`experimental.super` / `PLANNOTATOR_EXPERIMENTAL=super`): nothing polls while off. */
  on: () => boolean;
  resolveProject: (path: string) => Promise<InboxProject>;
  defaultScratchDir: () => string;
  ledger?: InboxSuperEventLedger;
  githubToken?: GitHubTokenResolver;
  githubFetch?: GitHubFetch;
  githubApiBase?: string;
  paceMs?: number;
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
  const resolveGitHubToken = deps.githubToken ?? defaultGitHubTokenResolver();
  const countThrottleMs = Math.max(0, deps.countThrottleMs ?? COUNT_EMIT_MIN_MS);

  const polling = new Set<string>();
  const nextPollAt = new Map<string, number>();
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let lastPruneAt = 0;

  // Coalesce quiet/surfaced count broadcasts to at most once every 10 seconds across all Super Threads.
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
    if (!record) throw new InboxError("super_thread_not_found", `No super thread ${id}.`);
    return record;
  };

  const projectFor = (record: InboxScheduledThread): string => {
    if ("project_id" in record.folder && store.project(record.folder.project_id)) return record.folder.project_id;
    if ("path" in record.folder) {
      const existing = store.listProjects().find((p) => p.root === (record.folder as { path: string }).path);
      if (existing) return existing.id;
      const root = (record.folder as { path: string }).path;
      return store.ensureProject({ name: basename(root) || root, root }).id;
    }
    const existingThread = record.thread_id ? store.message(record.thread_id) : null;
    if (existingThread && store.project(existingThread.project_id)) return existingThread.project_id;
    const scratch = deps.defaultScratchDir();
    return store.ensureProject({ name: basename(scratch) || scratch, root: scratch }).id;
  };

  const formatDigestBody = (record: InboxScheduledThread, events: Array<{ event: InboxSuperIncomingEvent; count: number }>, totalCount: number): string => {
    const lines = [
      `**${totalCount} new events** from ${record.name} (collapsed to keep your Inbox calm):`,
      "",
      ...events.map(({ event, count }) => {
        const suffix = count > 1 ? ` (×${count})` : "";
        return event.url ? `- [${event.title}](${event.url})${suffix}` : `- ${event.title}${suffix}`;
      }),
    ];
    return lines.join("\n");
  };

  const formatSingleBody = (event: InboxSuperIncomingEvent, count: number): string =>
    count > 1 ? `${event.body}\n\n_Collapsed ${count} occurrences._` : event.body;

  /** Surface one paced emission into `InboxStore` via `writeSuperLine` and record in the sidecar ledger. */
  const surfaceEmission = (emission: PacedSuperEmission): InboxMessage | null => {
    const record = store.scheduledThread(emission.super_thread_id);
    if (!record || record.deleted_at) return null;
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
      subject: grouping === "per_day" ? `${record.name} · ${event.occurred_at.slice(0, 10)}` : event.title,
      body: formatSingleBody(event, count),
      key: idempotencyKey,
      thread_name: grouping === "rolling" ? record.name : null,
      super_event: {
        super_id: record.id,
        source: event.source,
        key: event.external_key,
        ...(event.url ? { url: event.url } : {}),
        ...(count > 1 ? { count } : {}),
        name: record.name,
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
    minIntervalMs: deps.paceMs,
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

  const parseReach = (value: unknown): InboxSuperReach => {
    if (value === undefined) return "every";
    if (value !== "every" && value !== "needs_me") {
      throw new InboxError("validation_error", "reach: 'every' or 'needs_me'.", { field: "reach" });
    }
    return value;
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
   * - Unchanged versions are recorded as `deduped` in the sidecar ledger with ZERO `InboxStore` writes.
   * - New/changed events enter the global 2s pacer (and burst-to-digest coalescer).
   */
  const ingest = (superThreadId: string, events: readonly InboxSuperIncomingEvent[]): { queued: number; deduped: number } => {
    const record = found(superThreadId);
    const fresh: InboxSuperIncomingEvent[] = [];
    let deduped = 0;
    for (const event of events) {
      const seen = ledger.lookupKey(record.id, event.external_key);
      if (seen && event.version && seen.version === event.version) {
        deduped += 1;
        ledger.record({
          super_thread_id: record.id,
          source: event.source,
          external_key: event.external_key,
          version: event.version,
          title: event.title,
          url: event.url,
          verdict: "deduped",
          reason: "Unchanged since last poll",
          count: 1,
          thread_id: seen.thread_id,
          message_id: seen.message_id,
          occurred_at: event.occurred_at,
        });
        continue;
      }
      fresh.push(event);
    }
    if (fresh.length > 0) pacer.enqueueBatch(record.id, fresh);
    return { queued: fresh.length, deduped };
  };

  const pollOne = async (id: string): Promise<{ polled: boolean; queued: number; deduped: number; not_modified: boolean; error: string | null }> => {
    const record = found(id);
    const ghTrigger = githubTriggerOf(record);
    if (!ghTrigger) return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null };
    if (polling.has(id)) return { polled: false, queued: 0, deduped: 0, not_modified: false, error: null };
    polling.add(id);
    try {
      const tokenResult = await resolveGitHubToken();
      if (!tokenResult) {
        const error = "GitHub is not signed in. Run `gh auth login` or set GITHUB_TOKEN.";
        ledger.saveCursor(id, { last_poll_at: iso(), last_error: error });
        nextPollAt.set(id, now() + clampPollSeconds(ghTrigger.poll_seconds) * 1000);
        return { polled: true, queued: 0, deduped: 0, not_modified: false, error };
      }
      const cur = ledger.cursor(id);
      const result = await pollGitHubNotifications({
        trigger: ghTrigger,
        token: tokenResult.token,
        lastModified: cur.last_modified,
        fetchImpl: deps.githubFetch,
        apiBase: deps.githubApiBase,
      });
      nextPollAt.set(id, now() + result.pollIntervalSeconds * 1000);
      ledger.saveCursor(id, {
        last_modified: result.lastModified,
        poll_interval_s: result.pollIntervalSeconds,
        last_poll_at: iso(),
        last_error: result.error ?? null,
      });
      if (result.error || result.notModified) {
        return { polled: true, queued: 0, deduped: 0, not_modified: result.notModified, error: result.error ?? null };
      }
      const { queued, deduped } = ingest(id, result.events);
      return { polled: true, queued, deduped, not_modified: false, error: null };
    } finally {
      polling.delete(id);
    }
  };

  const stopTimer = () => {
    if (!tickTimer) return;
    clearInterval(tickTimer);
    tickTimer = null;
  };

  const tick = () => {
    if (!deps.on()) {
      stopTimer();
      return;
    }
    const currentNow = now();
    if (currentNow - lastPruneAt > PRUNE_EVERY_MS) {
      lastPruneAt = currentNow;
      ledger.prune();
    }
    const enabled = store.scheduledThreads().filter((r) => hasTriggers(r) && r.enabled && !r.deleted_at);
    if (enabled.length === 0) {
      stopTimer();
      return;
    }
    for (const record of enabled) {
      const due = nextPollAt.get(record.id) ?? 0;
      if (currentNow >= due) {
        void pollOne(record.id).catch((error) => log(`Inbox super poll ${record.id} failed: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
  };

  const syncTimer = () => {
    if (!deps.on()) {
      stopTimer();
      return;
    }
    const hasActive = store.scheduledThreads().some((r) => hasTriggers(r) && r.enabled && !r.deleted_at);
    if (!hasActive) {
      stopTimer();
      return;
    }
    if (!tickTimer) {
      tickTimer = setInterval(tick, TICK_CHECK_MS);
      if (typeof tickTimer === "object" && "unref" in tickTimer && typeof tickTimer.unref === "function") tickTimer.unref();
    }
  };

  return {
    ledger,
    pacer,

    list(): InboxSuperRow[] {
      return store.scheduledThreads().map(rowOf);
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
      syncTimer();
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
      syncTimer();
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
      if (on) nextPollAt.delete(id);
      syncTimer();
      return rowOf(saved);
    },

    remove(id: string): void {
      const prev = found(id);
      const at = iso();
      store.putScheduledThread({ ...prev, enabled: false, deleted_at: at, updated_at: at });
      nextPollAt.delete(id);
      syncTimer();
    },

    ingest,
    pollNow: pollOne,

    /** Inject a synthetic test event through the real ledger + pacer + store pipeline (for UI/QA). */
    sendTestEvent(id: string, overrides: Partial<InboxSuperIncomingEvent> = {}): { queued: number; deduped: number } {
      const record = found(id);
      const at = iso();
      const source = record.triggers?.[0]?.kind ?? "github";
      const event: InboxSuperIncomingEvent = {
        source,
        external_key: overrides.external_key ?? `gh:test/${record.id}#${Math.floor(now() / 1000)}`,
        version: overrides.version ?? at,
        title: overrides.title ?? `${record.name}: Test notification`,
        body: overrides.body ?? `**Test event** for **${record.name}**\n\nSent to verify Super Thread delivery, icons, and pacing.`,
        url: overrides.url ?? "https://github.com/backnotprop/plannotator",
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
      return ledger.allCounts();
    },

    async githubStatus(): Promise<{ connected: boolean; via: "keychain" | "env" | "gh" | null }> {
      const resolved = await resolveGitHubToken();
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
      syncTimer();
    },

    stop(): void {
      stopTimer();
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
