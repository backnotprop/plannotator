/**
 * Super Threads "An agent curates" (`reach: "needs_me"`) orchestration engine.
 *
 * Settled model:
 * - Incoming events are NOT threads yet. They enter a durable per-Super-Thread curation queue
 *   (`counts.waiting`) only until their reader has them: nothing of this engine holds them back.
 * - Two handoff paths:
 *   1. Existing connected session (`curator.kind === "session"`): wakes that session with what is
 *      waiting (up to `SUPER_CURATE_MAX_BATCH_SIZE` per wake, the rest at once after), via bridge poll
 *      wakes (`createSuperCurateWakes`) or direct host delivery (`launch.deliver`), without writing a
 *      fake thread into the human's Inbox list.
 *   2. New agent per event (`curator.kind === "launch"`): an ordinary launch with the saved launch
 *      settings (`agent`, `model`, `effort`, `start_in`, `folder`), `launch.startEphemeral`.
 * - Verdicts: ONLY `"bring"` and `"quiet"` (each with `--why "<one short line>"`). No outward send.
 *   - `bring`: creates/surfaces the Inbox thread with the agent's why (+ optional summary/draft).
 *   - `quiet`: writes the full event + why to the sidecar day-file ledger (`GET /:id/quiet`), zero
 *     writes to `InboxStore`.
 * - Window "Bring to Inbox": `promoteQuiet(superThreadId, eventId)` promotes any quiet ledger entry
 *   into a real Inbox thread idempotently.
 * - Fail-safe guarantee (nothing is ever dropped or silently hidden):
 *   - Session not live/disconnected, launch off/missing/signed-out/untrusted, or start failure ->
 *     surfaces the event into the Inbox immediately as-is.
 *   - Undecided for 10 minutes (`CURATE_TIMEOUT_MS = 10 * 60 * 1000`, persisted across restarts) ->
 *     surfaces the event into the Inbox automatically as-is.
 */
import type { InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import {
  inboxId,
  type InboxSuperBroughtMeta,
  type InboxSuperCurator,
  type InboxSuperIncomingEvent,
  type InboxSuperPromoteResult,
  type InboxSuperReaderBy,
  type InboxSuperVerdictAction,
  type InboxSuperVerdictInput,
  type InboxSuperVerdictResult,
} from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import {
  renderDefaultCuratePrompt,
  sanitizeCurateDraft,
  sanitizeCurateReason,
  sanitizeCurateSummary,
  superFocusNames,
  type CuratePromptRenderer,
} from "./inbox-super-curate-prompt";
import type {
  InboxSuperCurateTicket,
  InboxSuperEventLedger,
  InboxSuperWaitingCurateEntry,
} from "./inbox-super-ledger";

export const SUPER_CURATE_HOUR_MS = 60 * 60 * 1000;
export const SUPER_CURATE_TIMEOUT_MS = 10 * 60 * 1000;
export const SUPER_CURATE_MAX_BATCH_SIZE = 20;

export interface SuperCurateWakeEntry {
  id: string;
  super_thread_id: string;
  session: string;
  command: InboxReplyCommand;
  created_at_ms: number;
}

/**
 * In-memory wake queue for Super Thread curation turns handed to bridge-polling sessions,
 * mirroring `farWakes` so curation turns reach agents without creating fake Inbox threads.
 */
export interface SuperCurateWakes {
  enqueue(superThreadId: string, session: string, command: InboxReplyCommand): void;
  pendingFor(session: string): InboxReplyCommand[];
  delivered(session: string, commandId: string): boolean;
  onWake(listener: (session: string) => void): () => void;
  clearForSuper(superThreadId: string): void;
}

export function createSuperCurateWakes(): SuperCurateWakes {
  const bySession = new Map<string, SuperCurateWakeEntry[]>();
  const listeners = new Set<(session: string) => void>();

  return {
    enqueue(superThreadId, session, command) {
      const list = bySession.get(session) ?? [];
      if (list.some((e) => e.id === command.id)) return;
      list.push({ id: command.id, super_thread_id: superThreadId, session, command, created_at_ms: Date.now() });
      bySession.set(session, list);
      for (const listener of listeners) listener(session);
    },

    pendingFor(session) {
      return (bySession.get(session) ?? []).map((e) => e.command);
    },

    delivered(session, commandId) {
      const list = bySession.get(session);
      if (!list) return false;
      const idx = list.findIndex((e) => e.id === commandId);
      if (idx === -1) return false;
      list.splice(idx, 1);
      if (list.length === 0) bySession.delete(session);
      return true;
    },

    onWake(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    clearForSuper(superThreadId) {
      for (const [session, list] of bySession) {
        const keep = list.filter((e) => e.super_thread_id !== superThreadId);
        if (keep.length === 0) bySession.delete(session);
        else bySession.set(session, keep);
      }
    },
  };
}

/** Result of delivering a curation batch to an existing connected session. */
export type SuperCurateSessionDeliverResult =
  | { ok: true }
  | { ok: false; code: string; error: string };

/** Result of starting an ephemeral fresh agent launch for one event. */
export type SuperCurateLaunchStartResult =
  | { ok: true; launchId: string; session: string; host: string; deliveredFirstTurn: boolean }
  | { ok: false; code: string; error: string };

export interface SuperCurateLauncher {
  startEphemeral(input: {
    superThreadId: string;
    name: string;
    curator: Extract<InboxSuperCurator, { kind: "launch" }>;
    promptText: string;
    command: InboxReplyCommand;
    /**
     * A scheduled watch's check (inbox-super-watch.ts), with its notes folder: its host may also pre-allow
     * `plannotator inbox composio` and reading and editing that folder.
     */
    watch?: string;
  }): Promise<SuperCurateLaunchStartResult>;
  stopEphemeral?(launchId: string): Promise<void> | void;
}

export interface SuperCurateSurfaceContext {
  reason: string;
  /** Reading-agent attribution when brought by an agent (`bring` verdict). Omitted on manual "Bring to Inbox" and fail-safe fallback. */
  brought?: InboxSuperBroughtMeta;
  summary?: string;
  draft?: string;
  ticketId?: string;
  /** True when surfaced via fail-safe (offline, launch error, or 10-min timeout). */
  fallback?: boolean;
}

const AGENT_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  pi: "Pi",
  "oh-my-pi": "Oh My Pi",
  opencode: "OpenCode",
  "mistral-vibe": "Mistral Vibe",
  antigravity: "Antigravity",
  t3: "T3 Code",
};

export function readerDisplayName(agentId: string, override?: string | null): string {
  const cleanOverride = typeof override === "string" ? override.trim() : "";
  if (cleanOverride) return cleanOverride.slice(0, 80);
  const key = agentId.trim().toLowerCase();
  if (AGENT_DISPLAY_NAMES[key]) return AGENT_DISPLAY_NAMES[key]!;
  if (!key) return "Agent";
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Resolve the effective curator target from `record.reader` (CONTRACT.md) or legacy `record.curator`. */
export function resolveRecordCurator(record: InboxScheduledThread): InboxSuperCurator | null {
  if (record.reader?.kind === "session") {
    return { kind: "session", host: record.reader.host, session: record.reader.session };
  }
  if (record.reader?.kind === "new") {
    return {
      kind: "launch",
      agent: record.agent || "claude-code",
      ...(record.model ? { model: record.model } : {}),
      ...(record.effort ? { effort: record.effort } : {}),
      ...(record.start_in ? { start_in: record.start_in } : {}),
      folder: record.folder,
    };
  }
  return record.curator ?? null;
}

export interface SuperCurateDeps {
  ledger: InboxSuperEventLedger;
  wakes: SuperCurateWakes;
  /** Whether Super Threads are currently enabled (`experimental.super`). */
  on: () => boolean;
  /** Look up a Super Thread record by id (null if deleted or disabled). */
  getRecord: (superThreadId: string) => InboxScheduledThread | null;
  /** List all active Super Thread records (`enabled && reach === "needs_me"`). */
  listActiveCurated: () => InboxScheduledThread[];
  /** Deliver a curation batch to an existing connected session (`kind: "session"`). */
  deliverToSession?: (input: {
    superThreadId: string;
    host: string;
    session: string;
    promptText: string;
    command: InboxReplyCommand;
  }) => Promise<SuperCurateSessionDeliverResult> | SuperCurateSessionDeliverResult;
  /** Launch a fresh ephemeral agent per event (`kind: "launch"`). */
  launcher?: SuperCurateLauncher;
  /** Optional live check for a connected session reader (down readers fall back cleanly). */
  isSessionLive?: (host: string, session: string) => boolean;
  /** Surface an event into a real Inbox thread (returns the created/updated thread_id and message_id). */
  surfaceEvent: (
    record: InboxScheduledThread,
    event: InboxSuperIncomingEvent,
    count: number,
    ctx: SuperCurateSurfaceContext,
  ) => { thread_id: string; message_id: string } | null;
  /**
   * Route fail-safe fallback events (reader missing/down/launch error/10-min timeout) through
   * the "Every event" pacer so bursts collapse into a paced digest instead of flooding the Inbox.
   */
  fallbackSurface?: (
    record: InboxScheduledThread,
    items: Array<{ event: InboxSuperIncomingEvent; count: number; ticketId?: string }>,
    reason: string,
  ) => void;
  /** Prompt renderer seam (defaults to owner-approved wording). */
  renderPrompt?: CuratePromptRenderer;
  maxPerHour?: number;
  sessionBatchMs?: number;
  timeoutMs?: number;
  maxBatchSize?: number;
  maxConcurrentLaunches?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * The waiting queue after `sent` went to a reader. A sent entry leaves only as it was sent (same version, same count);
 * one updated meanwhile (a newer version, or more arrivals coalesced into it) stays, under a new id so its own verdict
 * never meets the sent one's, counting only the arrivals the reader has not seen.
 */
export function keepNewerWaiting(
  latest: readonly InboxSuperWaitingCurateEntry[],
  sent: readonly InboxSuperWaitingCurateEntry[],
): InboxSuperWaitingCurateEntry[] {
  const sentById = new Map(sent.map((entry) => [entry.id, entry]));
  const out: InboxSuperWaitingCurateEntry[] = [];
  for (const entry of latest) {
    const was = sentById.get(entry.id);
    if (!was) {
      out.push(entry);
      continue;
    }
    const sameVersion = (entry.event.version ?? entry.event.occurred_at) === (was.event.version ?? was.event.occurred_at);
    if (sameVersion && entry.count === was.count) continue;
    out.push({ ...entry, id: inboxId("sev"), count: Math.max(1, entry.count - was.count) });
  }
  return out;
}

function curateCommandOf(superName: string, batchId: string, promptText: string, eventCount: number): InboxReplyCommand {
  const notice = `Super Thread "${superName}": ${eventCount} ${eventCount === 1 ? "event" : "events"} to curate`;
  return {
    type: "message",
    id: batchId,
    // Empty thread_id: `inboxWakeText` omits `[thread ...]` so the agent never sees a fake thread id.
    thread_id: "",
    reply_to: null,
    subject: superName,
    body: promptText,
    url: "",
    moved: true,
    notice,
  };
}

export function createSuperCurator(deps: SuperCurateDeps) {
  const { ledger, wakes } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const renderPrompt = deps.renderPrompt ?? renderDefaultCuratePrompt;
  // No cap, wait or limit of its own holds an event back from its reader: each goes to it as it comes (`maxPerHour`,
  // `sessionBatchMs` and `maxConcurrentLaunches` are only set by tests).
  const maxPerHour = Math.max(1, deps.maxPerHour ?? Infinity);
  const sessionBatchMs = Math.max(0, deps.sessionBatchMs ?? 0);
  const timeoutMs = Math.max(1, deps.timeoutMs ?? SUPER_CURATE_TIMEOUT_MS);
  const maxBatchSize = Math.max(1, deps.maxBatchSize ?? SUPER_CURATE_MAX_BATCH_SIZE);
  const maxConcurrentLaunches = Math.max(1, deps.maxConcurrentLaunches ?? Infinity);

  const lastSessionDispatchAt = new Map<string, number>();
  const capBypassUntilMs = new Map<string, number>();
  const briefedSessions = new Set<string>();
  const batchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const draining = new Set<string>();
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

  const unrefTimer = (t: ReturnType<typeof setTimeout>): void => {
    if (typeof t === "object" && "unref" in t && typeof t.unref === "function") t.unref();
  };

  const pruneHourWindow = (superThreadId: string): number[] => {
    const cutoff = now() - SUPER_CURATE_HOUR_MS;
    const prev = ledger.getCuratedHourMs(superThreadId);
    const next = prev.filter((ts) => ts > cutoff);
    if (next.length !== prev.length) ledger.setCuratedHourMs(superThreadId, next);
    return next;
  };

  const recordDispatches = (superThreadId: string, count: number): void => {
    if (count <= 0) return;
    const stamps = pruneHourWindow(superThreadId);
    const t = now();
    for (let i = 0; i < count; i++) stamps.push(t);
    ledger.setCuratedHourMs(superThreadId, stamps);
  };

  const scheduleNextTimeoutCheck = (): void => {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    if (!deps.on()) return;
    let earliest = Infinity;
    for (const record of deps.listActiveCurated()) {
      for (const ticket of ledger.getInFlightCurate(record.id)) {
        const due = ticket.dispatched_at_ms + timeoutMs;
        if (due < earliest) earliest = due;
      }
    }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.max(0, earliest - now());
    timeoutTimer = setTimeout(() => {
      timeoutTimer = null;
      void sweepTimeouts();
    }, delay);
    unrefTimer(timeoutTimer);
  };

  const scheduleSessionBatch = (superThreadId: string, delayMs: number): void => {
    if (batchTimers.has(superThreadId)) return;
    const timer = setTimeout(() => {
      batchTimers.delete(superThreadId);
      const record = deps.getRecord(superThreadId);
      if (record && record.enabled && deps.on()) void drainSuper(record);
    }, Math.max(0, delayMs));
    unrefTimer(timer);
    batchTimers.set(superThreadId, timer);
  };

  const clearBatchTimer = (superThreadId: string): void => {
    const existing = batchTimers.get(superThreadId);
    if (existing) {
      clearTimeout(existing);
      batchTimers.delete(superThreadId);
    }
  };

  /** Route fallback events through the "Every event" pacer (2s/10s cap + >=5 burst digest) so fallbacks never flood or drop. */
  const failSafeSurfaceBatch = (
    record: InboxScheduledThread,
    items: Array<{ event: InboxSuperIncomingEvent; count: number; ticketId?: string }>,
    reason: string,
  ): void => {
    if (items.length === 0) return;
    if (deps.fallbackSurface) {
      deps.fallbackSurface(record, items, reason);
      const settledAt = new Date(now()).toISOString();
      for (const item of items) {
        if (item.ticketId) {
          ledger.recordSettledCurate(record.id, item.ticketId, {
            super_thread_id: record.id,
            action: "bring",
            thread_id: null,
            message_id: null,
            at: settledAt,
          });
        }
      }
      return;
    }
    for (const item of items) {
      const surfaced = deps.surfaceEvent(record, item.event, item.count, {
        reason,
        ticketId: item.ticketId,
        fallback: true,
      });
      if (surfaced && item.ticketId) {
        ledger.recordSettledCurate(record.id, item.ticketId, {
          super_thread_id: record.id,
          action: "bring",
          thread_id: surfaced.thread_id,
          message_id: surfaced.message_id,
          at: new Date(now()).toISOString(),
        });
      }
    }
  };

  /** Fail-safe sweep: bring any in-flight event undecided for >= 10 minutes into the Inbox via the pacer. */
  const sweepTimeouts = async (): Promise<number> => {
    if (!deps.on()) return 0;
    let expiredCount = 0;
    const currentMs = now();
    for (const record of deps.listActiveCurated()) {
      const tickets = ledger.getInFlightCurate(record.id);
      if (tickets.length === 0) continue;
      const keep: InboxSuperCurateTicket[] = [];
      const expired: InboxSuperCurateTicket[] = [];
      for (const ticket of tickets) {
        if (currentMs - ticket.dispatched_at_ms >= timeoutMs) expired.push(ticket);
        else keep.push(ticket);
      }
      if (expired.length === 0) continue;
      ledger.setInFlightCurate(record.id, keep);
      // Brought first, readers stopped after and never waited on: a stop takes seconds (the host's stop, then its
      // remove), and an Inbox that quit during that wait had taken these events out of flight without bringing them.
      failSafeSurfaceBatch(
        record,
        expired.map((t) => ({ event: t.event, count: t.count, ticketId: t.id })),
        "Reading agent did not decide within 10 minutes — brought as-is.",
      );
      for (const ticket of expired) {
        expiredCount += 1;
        if (ticket.launch_id && deps.launcher?.stopEphemeral) {
          void Promise.resolve(deps.launcher.stopEphemeral(ticket.launch_id)).catch(() => {});
        }
      }
    }
    scheduleNextTimeoutCheck();
    return expiredCount;
  };

  /** Drain queued events for one `needs_me` Super Thread to its reader. */
  const drainSuper = async (record: InboxScheduledThread): Promise<void> => {
    if (!deps.on() || !record.enabled || record.reach !== "needs_me") return;
    if (draining.has(record.id)) return;
    draining.add(record.id);
    let startedAny = false;
    try {
      const waiting = ledger.getWaitingCurate(record.id);
      if (waiting.length === 0) return;

      const curator = resolveRecordCurator(record);
      if (!curator) {
        // Misconfigured record without a curator target: route through the pacer immediately (never blocked by cap).
        ledger.setWaitingCurate(record.id, []);
        failSafeSurfaceBatch(
          record,
          waiting.map((item) => ({ event: item.event, count: item.count, ticketId: item.id })),
          "No reading agent configured — brought as-is.",
        );
        return;
      }

      // Check reader health first (before any cap a test sets): when the session reader is ended/down,
      // route waiting events through the "Every event" pacer instead of holding them.
      if (curator.kind === "session" && deps.isSessionLive && !deps.isSessionLive(curator.host, curator.session)) {
        ledger.setWaitingCurate(record.id, []);
        failSafeSurfaceBatch(
          record,
          waiting.map((item) => ({ event: item.event, count: item.count, ticketId: item.id })),
          "Reading agent unavailable (session ended) — brought as-is.",
        );
        return;
      }

      const hourStamps = pruneHourWindow(record.id);
      const bypassUntil = capBypassUntilMs.get(record.id) ?? 0;
      const capLifted = bypassUntil > now();
      const slots = capLifted ? waiting.length : Math.max(0, maxPerHour - hourStamps.length);
      if (slots <= 0) return;

      if (curator.kind === "session") {
        const lastAt = lastSessionDispatchAt.get(record.id) ?? -Infinity;
        const waitMs = lastAt + sessionBatchMs - now();
        if (waitMs > 0) {
          scheduleSessionBatch(record.id, waitMs);
          return;
        }
        const batchCount = Math.min(slots, maxBatchSize, waiting.length);
        const batch = waiting.slice(0, batchCount);

        const batchId = inboxId("sev");
        const briefKey = `${record.id}\0${curator.session}\0${record.prompt}`;
        const repeatSession = briefedSessions.has(briefKey);
        const promptText = renderPrompt({
          superName: record.name,
          bringMe: record.prompt,
          focus: superFocusNames(record),
          events: batch.map((b) => ({ id: b.id, event: b.event, count: b.count })),
          repeatSession,
        });
        const command = curateCommandOf(record.name, batchId, promptText, batch.length);

        const deliverResult: SuperCurateSessionDeliverResult = deps.deliverToSession
          ? await deps.deliverToSession({
              superThreadId: record.id,
              host: curator.host,
              session: curator.session,
              promptText,
              command,
            })
          : { ok: false, code: "session_not_live", error: "Reading agent session delivery is not available." };

        // Switch turned off, disabled, or mode left `needs_me` mid-await: leave waiting intact.
        const freshRec = deps.getRecord(record.id);
        if (!deps.on() || !freshRec || !freshRec.enabled || freshRec.reach !== "needs_me") return;

        // Re-read waiting in case more events arrived during the async delivery call: a newer version stays waiting.
        const latestWaiting = keepNewerWaiting(ledger.getWaitingCurate(record.id), batch);
        ledger.setWaitingCurate(record.id, latestWaiting);

        if (!deliverResult.ok) {
          log(`Super curate ${record.id}: session ${curator.session} unavailable (${deliverResult.code}) — routing ${batch.length} event(s) through pacer`);
          failSafeSurfaceBatch(
            freshRec,
            batch.map((item) => ({ event: item.event, count: item.count, ticketId: item.id })),
            `Reading agent unavailable (${deliverResult.error}) — brought as-is.`,
          );
          return;
        }

        const dispatchedMs = now();
        const dispatchedIso = new Date(dispatchedMs).toISOString();
        briefedSessions.add(briefKey);
        lastSessionDispatchAt.set(record.id, dispatchedMs);
        recordDispatches(record.id, batch.length);
        const existingInFlight = ledger.getInFlightCurate(record.id);
        const newTickets: InboxSuperCurateTicket[] = batch.map((item) => ({
          id: item.id,
          super_thread_id: record.id,
          event: item.event,
          count: item.count,
          curator_kind: "session",
          session: curator.session,
          dispatched_at_ms: dispatchedMs,
          dispatched_at: dispatchedIso,
        }));
        ledger.setInFlightCurate(record.id, [...existingInFlight, ...newTickets]);
        scheduleNextTimeoutCheck();
        // What came meanwhile, or did not fit in this wake, goes next (at once, unless a test set a wait).
        if (latestWaiting.length > 0) {
          scheduleSessionBatch(record.id, sessionBatchMs);
        }
        return;
      }

      // Path B: fresh agent launched per event (`curator.kind === "launch"`).
      const inFlightLaunches = ledger
        .getInFlightCurate(record.id)
        .filter((t) => t.curator_kind === "launch").length;
      const launchCapacity = Math.min(slots, Math.max(0, maxConcurrentLaunches - inFlightLaunches), waiting.length);
      if (launchCapacity <= 0) return;

      const toStart = waiting.slice(0, launchCapacity);
      for (const item of toStart) {
        const freshRec = deps.getRecord(record.id);
        if (!deps.on() || !freshRec || !freshRec.enabled || freshRec.reach !== "needs_me") return;

        // Keep `item` durably in `waiting_curate` while `startEphemeral` runs (`draining.has(record.id)`
        // prevents double-starts); if the Inbox crashes or the thread is paused/switched mid-await,
        // `item` stays safely in `waiting_curate` and is never lost.
        const promptText = renderPrompt({
          superName: freshRec.name,
          bringMe: freshRec.prompt,
          focus: superFocusNames(freshRec),
          events: [{ id: item.id, event: item.event, count: item.count }],
        });
        const command = curateCommandOf(freshRec.name, inboxId("sev"), promptText, 1);

        const startRes: SuperCurateLaunchStartResult = deps.launcher
          ? await deps.launcher.startEphemeral({
              superThreadId: freshRec.id,
              name: freshRec.name,
              curator,
              promptText,
              command,
            })
          : { ok: false, code: "launch_unavailable", error: "Agent launching is not configured on this Inbox." };

        const afterRec = deps.getRecord(record.id);
        if (!deps.on() || !afterRec || !afterRec.enabled || afterRec.reach !== "needs_me") {
          if (startRes.ok && deps.launcher?.stopEphemeral) {
            void Promise.resolve(deps.launcher.stopEphemeral(startRes.launchId)).catch(() => {});
          }
          return;
        }

        // Remove `item` from waiting only after `startEphemeral` settled and the thread is still active, and only as it
        // was sent: an update that arrived while the reader started stays waiting for a reader of its own.
        const remaining = keepNewerWaiting(ledger.getWaitingCurate(record.id), [item]);
        ledger.setWaitingCurate(record.id, remaining);
        startedAny = true;

        if (!startRes.ok) {
          log(`Super curate ${record.id}: launch failed (${startRes.code}: ${startRes.error}) — routing event through pacer`);
          failSafeSurfaceBatch(
            afterRec,
            [{ event: item.event, count: item.count, ticketId: item.id }],
            `Reading agent could not start (${startRes.error}) — brought as-is.`,
          );
          continue;
        }

        if (!startRes.deliveredFirstTurn) {
          wakes.enqueue(afterRec.id, startRes.session, command);
        }

        const dispatchedMs = now();
        const dispatchedIso = new Date(dispatchedMs).toISOString();
        recordDispatches(afterRec.id, 1);
        const curInFlight = ledger.getInFlightCurate(afterRec.id);
        ledger.setInFlightCurate(afterRec.id, [
          ...curInFlight,
          {
            id: item.id,
            super_thread_id: afterRec.id,
            event: item.event,
            count: item.count,
            curator_kind: "launch",
            session: startRes.session,
            launch_id: startRes.launchId,
            dispatched_at_ms: dispatchedMs,
            dispatched_at: dispatchedIso,
          },
        ]);
      }
      scheduleNextTimeoutCheck();
    } finally {
      draining.delete(record.id);
    }
    // Events that came while readers started get theirs now, not at the next poll.
    if (startedAny && ledger.getWaitingCurate(record.id).length > 0) {
      const again = deps.getRecord(record.id);
      if (again) void drainSuper(again);
    }
  };

  /** Queue newly ingested events for a `needs_me` Super Thread, coalescing duplicates while waiting. */
  const enqueue = (
    record: InboxScheduledThread,
    events: readonly InboxSuperIncomingEvent[],
  ): { queued: number; deduped: number } => {
    let queued = 0;
    let deduped = 0;
    const waiting = ledger.getWaitingCurate(record.id);
    const inFlight = ledger.getInFlightCurate(record.id);
    const inFlightKeys = new Set(inFlight.map((t) => `${t.event.external_key}\0${t.event.version ?? ""}`));
    let changed = false;

    for (const event of events) {
      const existing = ledger.lookupKey(record.id, event.external_key);
      if (existing && event.version && existing.version === event.version) {
        ledger.noteDedupe(record.id, 1);
        deduped += 1;
        continue;
      }
      if (inFlightKeys.has(`${event.external_key}\0${event.version ?? ""}`)) {
        ledger.noteDedupe(record.id, 1);
        deduped += 1;
        continue;
      }
      // Coalesce if the same external_key is already waiting in the curation queue.
      const hit = waiting.find((w) => w.event.external_key === event.external_key);
      if (hit) {
        hit.count += 1;
        hit.event = event;
      } else {
        const t = now();
        waiting.push({
          id: inboxId("sev"),
          event,
          count: 1,
          queued_at: new Date(t).toISOString(),
          enqueued_ms: t,
        });
      }
      if (event.version) ledger.markSeen(record.id, event.external_key, event.version, event.occurred_at);
      queued += 1;
      changed = true;
    }

    if (changed) {
      ledger.setWaitingCurate(record.id, waiting);
      if (deps.on() && record.enabled) void drainSuper(record);
    }
    return { queued, deduped };
  };

  /** Handle an agent's verdict (`bring` or `quiet`, never outward send). Idempotent on retry. */
  const applyVerdict = (raw: Record<string, unknown>): InboxSuperVerdictResult => {
    const rawAction = typeof raw.action === "string" ? raw.action.trim().toLowerCase() : "";
    if (rawAction !== "bring" && rawAction !== "quiet") {
      throw new InboxError(
        "validation_error",
        'action: must be "bring" or "quiet". Reading agents cannot send messages outside the Inbox.',
        { field: "action" },
      );
    }
    const action: InboxSuperVerdictAction = rawAction;

    const eventId = typeof raw.event_id === "string" ? raw.event_id.trim() : "";
    if (!eventId) {
      throw new InboxError("validation_error", "event_id: required.", { field: "event_id" });
    }

    const why = typeof raw.why === "string" ? sanitizeCurateReason(raw.why) : "";
    if (!why) {
      throw new InboxError("validation_error", "why: give one short line explaining the decision.", { field: "why" });
    }

    const summary = typeof raw.summary === "string" && raw.summary.trim() ? sanitizeCurateSummary(raw.summary) : undefined;
    const draft = typeof raw.draft === "string" && raw.draft.trim() ? sanitizeCurateDraft(raw.draft) : undefined;

    const ticket = ledger.findInFlightTicket(eventId);
    if (!ticket) {
      const settled = ledger.findSettledCurate(eventId);
      if (settled) {
        return {
          ok: true,
          action: settled.action,
          event_id: eventId,
          super_thread_id: settled.super_thread_id,
          already_settled: true,
          ...(settled.thread_id !== undefined ? { thread_id: settled.thread_id } : {}),
          ...(settled.message_id !== undefined ? { message_id: settled.message_id } : {}),
          text:
            settled.action === "bring"
              ? `Event ${eventId} was already brought to the Inbox${settled.thread_id ? ` (${settled.thread_id})` : ""}.`
              : `Event ${eventId} was already filed as quiet.`,
        };
      }
      throw new InboxError("super_event_not_found", `No pending curated event ${eventId}.`);
    }

    // Any reader may answer: a session started again under a new id (or a T3 Code thread whose agent has its own id)
    // is still the event's reader.
    const rawBy = raw.by && typeof raw.by === "object" && !Array.isArray(raw.by) ? (raw.by as Record<string, unknown>) : null;
    const record = deps.getRecord(ticket.super_thread_id);
    const resolvedCurator = record ? resolveRecordCurator(record) : null;
    const byAgent =
      (typeof rawBy?.host === "string" && rawBy.host.trim()) ||
      (resolvedCurator?.kind === "session" ? resolvedCurator.host : resolvedCurator?.agent) ||
      record?.agent ||
      "agent";
    const by: InboxSuperReaderBy = {
      agent: byAgent,
      ...(ticket.session ? { session: ticket.session } : {}),
      name: readerDisplayName(byAgent, typeof rawBy?.name === "string" ? rawBy.name : null),
    };

    // Remove ticket from in-flight list before writing verdict so concurrent retries see settled state.
    const nextInFlight = ledger.getInFlightCurate(ticket.super_thread_id).filter((t) => t.id !== ticket.id);
    ledger.setInFlightCurate(ticket.super_thread_id, nextInFlight);

    // Stop the ephemeral reader launch right after its verdict lands so no idle agent process lingers.
    if (
      ticket.launch_id &&
      deps.launcher?.stopEphemeral &&
      !nextInFlight.some((t) => t.launch_id === ticket.launch_id)
    ) {
      void Promise.resolve(deps.launcher.stopEphemeral(ticket.launch_id)).catch(() => {});
    }

    const settledAt = new Date(now()).toISOString();

    if (action === "quiet") {
      ledger.record({
        id: ticket.id,
        super_thread_id: ticket.super_thread_id,
        source: ticket.event.source,
        ...(ticket.event.toolkit ? { toolkit: ticket.event.toolkit } : {}),
        ...(ticket.event.toolkit_name ? { toolkit_name: ticket.event.toolkit_name } : {}),
        external_key: ticket.event.external_key,
        version: ticket.event.version,
        title: ticket.event.title,
        body: ticket.event.body,
        ...(ticket.event.author ? { author: ticket.event.author } : {}),
        ...(ticket.event.repo ? { repo: ticket.event.repo } : {}),
        ...(ticket.event.url ? { url: ticket.event.url } : {}),
        verdict: "quiet",
        reason: why,
        by,
        count: ticket.count,
        thread_id: null,
        message_id: null,
        occurred_at: ticket.event.occurred_at,
      });
      ledger.recordSettledCurate(ticket.super_thread_id, ticket.id, {
        super_thread_id: ticket.super_thread_id,
        action: "quiet",
        thread_id: null,
        message_id: null,
        at: settledAt,
      });
      scheduleNextTimeoutCheck();
      if (record && record.enabled && deps.on()) void drainSuper(record);
      return {
        ok: true,
        action: "quiet",
        event_id: ticket.id,
        super_thread_id: ticket.super_thread_id,
        text: `Filed ${ticket.id} as quiet: ${why}`,
      };
    }

    if (!record) {
      throw new InboxError("super_thread_not_found", `No super thread ${ticket.super_thread_id}.`);
    }

    const surfaced = deps.surfaceEvent(record, ticket.event, ticket.count, {
      reason: why,
      brought: { by, why, at: settledAt },
      summary,
      draft,
      ticketId: ticket.id,
    });
    if (!surfaced) {
      throw new InboxError("super_threads_off", "Super threads are off on this computer.");
    }

    ledger.recordSettledCurate(ticket.super_thread_id, ticket.id, {
      super_thread_id: ticket.super_thread_id,
      action: "bring",
      thread_id: surfaced.thread_id,
      message_id: surfaced.message_id,
      at: settledAt,
    });
    scheduleNextTimeoutCheck();
    if (record.enabled && deps.on()) void drainSuper(record);
    return {
      ok: true,
      action: "bring",
      event_id: ticket.id,
      super_thread_id: ticket.super_thread_id,
      thread_id: surfaced.thread_id,
      message_id: surfaced.message_id,
      text: `Brought ${ticket.id} to Inbox thread ${surfaced.thread_id}: ${why}`,
    };
  };

  /** Window "Bring to Inbox": promote a quiet ledger entry into a real Inbox thread (idempotent). */
  const promoteQuiet = (superThreadId: string, eventId: string): InboxSuperPromoteResult => {
    const record = deps.getRecord(superThreadId);
    if (!record) throw new InboxError("super_thread_not_found", `No super thread ${superThreadId}.`);

    const cleanId = eventId.trim();
    if (!cleanId) throw new InboxError("validation_error", "event_id: required.", { field: "event_id" });

    const existing = ledger.getPromotedQuiet(superThreadId, cleanId);
    if (existing) {
      return { thread_id: existing.thread_id, message_id: existing.message_id, already_brought: true };
    }

    const quietRec = ledger.findQuietById(superThreadId, cleanId);
    if (!quietRec) {
      throw new InboxError("super_quiet_not_found", `No quiet event ${cleanId} in ${superThreadId}.`);
    }

    const event: InboxSuperIncomingEvent = {
      source: quietRec.source,
      ...(quietRec.toolkit ? { toolkit: quietRec.toolkit } : {}),
      ...(quietRec.toolkit_name ? { toolkit_name: quietRec.toolkit_name } : {}),
      external_key: quietRec.external_key,
      title: quietRec.title,
      body: quietRec.body ?? "",
      ...(quietRec.author ? { author: quietRec.author } : {}),
      ...(quietRec.repo ? { repo: quietRec.repo } : {}),
      ...(quietRec.url ? { url: quietRec.url } : {}),
      occurred_at: quietRec.occurred_at,
    };

    // CONTRACT.md: a thread brought manually via "Bring to Inbox" has no `brought` field.
    const surfaced = deps.surfaceEvent(record, event, quietRec.count, {
      reason: "",
    });
    if (!surfaced) {
      throw new InboxError("super_threads_off", "Super threads are off on this computer.");
    }

    ledger.markPromotedQuiet(
      superThreadId,
      cleanId,
      {
        thread_id: surfaced.thread_id,
        message_id: surfaced.message_id,
        at: new Date(now()).toISOString(),
      },
      { count: quietRec.count, recorded_at: quietRec.recorded_at },
    );

    return {
      thread_id: surfaced.thread_id,
      message_id: surfaced.message_id,
      already_brought: false,
    };
  };

  /** Window "Read them now": lifts the hourly cap for this hour and drains waiting events immediately. */
  const readNow = async (superThreadId: string): Promise<{ ok: true }> => {
    const record = deps.getRecord(superThreadId);
    if (!record) throw new InboxError("super_thread_not_found", `No super thread ${superThreadId}.`);
    capBypassUntilMs.set(superThreadId, now() + SUPER_CURATE_HOUR_MS);
    lastSessionDispatchAt.delete(superThreadId);
    clearBatchTimer(superThreadId);
    if (record.enabled && record.reach === "needs_me" && deps.on()) {
      await drainSuper(record);
    }
    return { ok: true };
  };

  /**
   * The waiting events held back by the hourly cap alone (`counts.capped`, the window's "N events wait for …"): not
   * the ones about to go with the next batch. 0 while "Read them now" lifted the cap, or with no cap (production).
   */
  const capped = (superThreadId: string): number => {
    const waiting = ledger.getWaitingCurate(superThreadId).length;
    if (waiting === 0 || (capBypassUntilMs.get(superThreadId) ?? 0) > now()) return 0;
    const cutoff = now() - SUPER_CURATE_HOUR_MS;
    const used = ledger.getCuratedHourMs(superThreadId).filter((ts) => ts > cutoff).length;
    return Math.max(0, waiting - Math.max(0, maxPerHour - used));
  };

  /** Periodic tick: sweep 10-min fail-safe timeouts and drain any waiting queues as hourly slots free up. */
  const tick = async (): Promise<void> => {
    if (!deps.on()) return;
    await sweepTimeouts();
    for (const record of deps.listActiveCurated()) {
      await drainSuper(record);
    }
    scheduleNextTimeoutCheck();
  };

  /** Stop timers, cancel undelivered wakes, and stop ephemeral launches for one Super Thread (on off/delete). */
  const clearSuper = (superThreadId: string): void => {
    clearBatchTimer(superThreadId);
    wakes.clearForSuper(superThreadId);
    for (const key of briefedSessions) {
      if (key.startsWith(`${superThreadId}\0`)) briefedSessions.delete(key);
    }
    if (deps.launcher?.stopEphemeral) {
      for (const ticket of ledger.getInFlightCurate(superThreadId)) {
        if (ticket.launch_id) {
          void Promise.resolve(deps.launcher.stopEphemeral(ticket.launch_id)).catch(() => {});
        }
      }
    }
    scheduleNextTimeoutCheck();
  };

  const stop = (): void => {
    for (const timer of batchTimers.values()) clearTimeout(timer);
    batchTimers.clear();
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  return {
    enqueue,
    drainSuper,
    sweepTimeouts,
    applyVerdict,
    promoteQuiet,
    readNow,
    capped,
    tick,
    clearSuper,
    stop,
  };
}

export type InboxSuperCuratorEngine = ReturnType<typeof createSuperCurator>;
