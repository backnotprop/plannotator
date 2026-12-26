import {
  INBOX_T3_HOST,
  inboxLaunchInT3,
  isAgentAuthor,
  isT3ThreadId,
  type InboxLine,
  type InboxMessage,
} from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAgentsEndedSince } from "./inbox-agents-list";
import type { InboxT3Wake } from "./inbox-t3-wake";

export interface T3ReachableEntry {
  root: string;
  at: number;
}

export type T3ReachableStore = Pick<
  InboxStore,
  | "sessionMachine"
  | "subscribe"
  | "agentSessionsOfHost"
  | "lastThreadsBySession"
  | "launchedRoots"
  | "scheduledRunLaunches"
  | "threadMessageIds"
  | "message"
  | "project"
  | "cursor"
  | "reloadCount"
  | "launchesVersion"
>;

export interface T3ReachableOptions {
  /** Called when an active T3-launched thread gets an agent reply or a T3 session writes. */
  onEligible?: (session: string, root: string) => void;
}

const t3ThreadOfLaunch = (root: InboxMessage): string | null => {
  if (!root.launch || root.launch.deleted_at || !inboxLaunchInT3(root.launch)) return null;
  const candidate = root.to?.host === INBOX_T3_HOST ? root.to.session : root.launch.session_ref;
  return isT3ThreadId(candidate) ? candidate : null;
};

/**
 * T3 Code threads that an agent reply or active launch in this Inbox reaches:
 * - Any T3 thread that wrote directly as `t3` (`agentSessionsOfHost("t3")`), or
 * - Any active T3 Code launch (`inboxLaunchInT3`) once an agent has written in its thread
 *   (for example when Codex wrote under its own Codex session id and T3 later switched to Claude).
 *
 * Launches with no agent message yet are excluded so `heardFrom` keeps reporting
 * "hasn't connected" until an agent actually connects or writes. Once eligible,
 * activity is measured by the newest message in the thread (person or agent) so
 * ongoing Inbox replies to a Claude-run T3 thread keep it live across the 7-day window.
 */
export function t3Reachable(
  store: T3ReachableStore,
  wake: Pick<InboxT3Wake, "status">,
  now: () => number = Date.now,
  options: T3ReachableOptions = {},
) {
  let syncedReloads = -1;
  let syncedLaunches = -1;
  let syncedCursor = -1;
  let subscribedLaunches = -1;
  const dirtyThreads = new Set<string>();

  const entries = new Map<string, T3ReachableEntry>();
  const launchByThread = new Map<string, { session: string; root: string }>();
  const directThreadsBySession = new Map<string, { threadId: string; root: string }>();
  const launchSummaryByThread = new Map<string, { session: string; root: string; at: number }>();

  const recordMax = (out: Map<string, T3ReachableEntry>, session: string, root: string, at: number) => {
    if (!Number.isFinite(at)) return;
    const prev = out.get(session);
    if (!prev || at > prev.at) out.set(session, { root, at });
  };

  /** Kept until a line of its thread or a reload: a launch that moves reads no other thread's messages again. */
  const statsByThread = new Map<string, { hasAgent: boolean; latestAt: number }>();
  const threadStats = (threadId: string): { hasAgent: boolean; latestAt: number } => {
    const known = statsByThread.get(threadId);
    if (known) return known;
    let hasAgent = false;
    let latestAt = Number.NEGATIVE_INFINITY;
    for (const id of store.threadMessageIds(threadId)) {
      const message = store.message(id);
      if (!message) continue;
      if (isAgentAuthor(message.author)) hasAgent = true;
      const parsed = Date.parse(message.created_at);
      if (Number.isFinite(parsed) && parsed > latestAt) latestAt = parsed;
    }
    const stats = { hasAgent, latestAt };
    statsByThread.set(threadId, stats);
    return stats;
  };

  const rebuildLaunches = () => {
    launchByThread.clear();
    for (const launchRoot of [...store.launchedRoots(), ...store.scheduledRunLaunches()]) {
      const session = t3ThreadOfLaunch(launchRoot);
      if (!session) continue;
      const root = store.project(launchRoot.project_id)?.root;
      if (!root) continue;
      launchByThread.set(launchRoot.thread_id, { session, root });
    }
    subscribedLaunches = store.launchesVersion();
  };

  const recomputeEntries = () => {
    entries.clear();
    for (const [session, { threadId, root }] of directThreadsBySession) {
      const { latestAt } = threadStats(threadId);
      if (latestAt !== Number.NEGATIVE_INFINITY) recordMax(entries, session, root, latestAt);
    }
    for (const summary of launchSummaryByThread.values()) {
      recordMax(entries, summary.session, summary.root, summary.at);
    }
  };

  const rebuildAll = () => {
    if (store.reloadCount() !== syncedReloads) statsByThread.clear();
    directThreadsBySession.clear();
    const lastThreads = store.lastThreadsBySession();
    for (const session of store.agentSessionsOfHost(INBOX_T3_HOST)) {
      if (!isT3ThreadId(session)) continue;
      const last = lastThreads.get(session);
      if (!last) continue;
      const root = store.project(last.project_id)?.root;
      if (!root) continue;
      directThreadsBySession.set(session, { threadId: last.id, root });
    }

    rebuildLaunches();
    launchSummaryByThread.clear();
    for (const [threadId, { session, root }] of launchByThread) {
      const { hasAgent, latestAt } = threadStats(threadId);
      if (hasAgent && latestAt !== Number.NEGATIVE_INFINITY) {
        launchSummaryByThread.set(threadId, { session, root, at: latestAt });
      }
    }

    recomputeEntries();
    dirtyThreads.clear();
    syncedReloads = store.reloadCount();
    syncedLaunches = store.launchesVersion();
    syncedCursor = store.cursor();
  };

  const sync = (): Map<string, T3ReachableEntry> => {
    const reloads = store.reloadCount();
    const launches = store.launchesVersion();
    const cursor = store.cursor();
    if (reloads !== syncedReloads || launches !== syncedLaunches) {
      rebuildAll();
      return entries;
    }
    if (cursor === syncedCursor && dirtyThreads.size === 0) return entries;

    let changed = false;
    for (const threadId of dirtyThreads) {
      const launched = launchByThread.get(threadId);
      if (launched) {
        const { hasAgent, latestAt } = threadStats(threadId);
        if (hasAgent && latestAt !== Number.NEGATIVE_INFINITY) {
          launchSummaryByThread.set(threadId, { session: launched.session, root: launched.root, at: latestAt });
        } else {
          launchSummaryByThread.delete(threadId);
        }
        changed = true;
      }
      for (const direct of directThreadsBySession.values()) {
        if (direct.threadId === threadId) changed = true;
      }
    }
    dirtyThreads.clear();
    if (changed) recomputeEntries();
    syncedCursor = cursor;
    return entries;
  };

  // A linked computer's T3 thread is that computer's: listed here as our own, what it writes back is refused.
  const livesHere = (session: string) => (store.sessionMachine(session) ?? "here") === "here";

  const unsubscribe = store.subscribe((line: InboxLine) => {
    if (line.kind !== "message") return;
    const { author, thread_id, project_id } = line.record;
    dirtyThreads.add(thread_id);
    statsByThread.delete(thread_id);
    if (subscribedLaunches !== store.launchesVersion()) rebuildLaunches();

    if (isAgentAuthor(author)) {
      if (author.host === INBOX_T3_HOST && isT3ThreadId(author.session) && livesHere(author.session)) {
        const root = store.project(project_id)?.root;
        if (root) {
          if (syncedReloads !== -1) directThreadsBySession.set(author.session, { threadId: thread_id, root });
          options.onEligible?.(author.session, root);
        }
      }
      const launched = launchByThread.get(thread_id);
      if (launched && launched.session !== author.session) {
        options.onEligible?.(launched.session, launched.root);
      }
      return;
    }

    const settled = t3ThreadOfLaunch(line.record);
    if (settled) {
      const root = store.project(project_id)?.root;
      if (root && threadStats(thread_id).hasAgent) {
        options.onEligible?.(settled, root);
      }
    }
  });

  const sessions = (): Map<string, T3ReachableEntry> => {
    const cutoff = inboxAgentsEndedSince(now());
    const active = new Map<string, T3ReachableEntry>();
    for (const [session, entry] of sync()) {
      if (entry.at >= cutoff && livesHere(session)) active.set(session, entry);
    }
    return active;
  };

  const holds = (session: string): boolean => {
    if (!isT3ThreadId(session) || !livesHere(session)) return false;
    const entry = sync().get(session);
    if (!entry || entry.at < inboxAgentsEndedSince(now())) return false;
    return wake.status(session) === "alive";
  };

  return {
    sessions,
    holds,
    stop: unsubscribe,
  };
}
