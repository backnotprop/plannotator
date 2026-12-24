/**
 * A Codex thread a reply reaches through its own queue is there, however long since it last called the Inbox, as a
 * stopped agent the Inbox launched is idle because a reply starts it again (inbox-agents-list.ts). Codex never polls,
 * so without this a Codex thread was listed only for an hour after an MCP call (`INBOX_WAKE_ONLY_LIVE_MS`) and not at
 * all after an Inbox restart, while its replies still went in.
 *
 * Reached: the Codex wake knows the thread (it wrote with a wake, or the person addressed it) and Codex has not said
 * it is gone (`status` alive), a Codex CLI that queues was found, and it wrote in a thread here. An archived thread
 * counts: archiving ends a conversation, not the Codex thread (Tidy and Done archive most of them, and a Codex whose
 * threads were all archived read as ended an hour after its last call until it wrote again). Listed only while one of
 * those threads moved within the days the Agents list keeps (`inboxAgentsEndedSince`), so daily threads do not pile up
 * in New message's To; a word there from either side lists it again. Not listed is not ended: its thread still says it
 * takes replies, and a reply still goes in.
 */

import { INBOX_CODEX_HOST, INBOX_T3_HOST, isT3ThreadId } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAgentsEndedSince } from "./inbox-agents-list";
import type { InboxCodexWake } from "./inbox-codex-wake";
import type { T3ThreadState } from "./inbox-t3-turns";

interface WroteIn {
  /** The root of the project it last wrote in, and when (ms). */
  root: string;
  at: number;
  /** The newest message in any thread it wrote in, from anyone (ms). */
  moved: number;
}

interface ThreadRead {
  /** Its newest message, from anyone (ms). */
  moved: number | null;
  /** Each Codex session's newest message in it: its project, when (ms), its seq; and its first message's seq. */
  sessions: Map<string, { project: string; at: number; seq: number; first: number }>;
}

export interface CodexReachable {
  /** Whether a reply reaches `session` and it is listed now (the live sessions' `wakeOnlyHeld`). */
  holds(session: string): boolean;
  /**
   * The sessions a reply reaches once a Codex CLI that queues is found (the caller asks the wake for one only when there
   * are some), each with the root of the project of its newest thread and when it last wrote there (ms). Aged
   * ones too, so a word in their thread later lists them.
   */
  sessions(): Map<string, { root: string; at: number }>;
}

export function hostReachable(
  store: InboxStore,
  host: string,
  eligible: (session: string) => boolean,
  listed: (session: string, moved: number) => boolean,
): CodexReachable {
  let cached: { cursor: number; reloads: number; bySession: Map<string, WroteIn> } | null = null;
  /** Each thread a `host` session wrote in, as read last: when it last moved, and each session's newest message there. */
  const threadsRead = new Map<string, ThreadRead>();
  /** Each session's newest message and its threads' last move, merged from `threadsRead`. */
  const perSession = new Map<string, { first: number; project: string; at: number; seq: number; moved: number }>();
  /** Threads with a message line since the last read: only these are read again, and only their sessions merged again. */
  const dirty = new Set<string>();
  let reloads = -1;
  store.subscribe((line) => {
    if (line.kind === "message") dirty.add(line.record.thread_id);
  });
  const readThread = (threadId: string): ThreadRead => {
    const read = store.threadHostWrites(threadId, host);
    if (read.sessions.size > 0) threadsRead.set(threadId, read);
    else threadsRead.delete(threadId);
    return read;
  };
  const merge = (session: string): void => {
    let known: { first: number; project: string; at: number; seq: number; moved: number } | null = null;
    for (const threadId of store.threadsWrittenBy(host, session)) {
      const thread = threadsRead.get(threadId) ?? readThread(threadId);
      const newest = thread.sessions.get(session);
      if (!newest) continue;
      // The newest message wins; of two at one time, the later written, as a walk of every message in log order finds it.
      if (!known) known = { ...newest, moved: thread.moved! };
      else {
        known.first = Math.min(known.first, newest.first);
        known.moved = Math.max(known.moved, thread.moved!);
        if (newest.at > known.at || (newest.at === known.at && newest.seq > known.seq)) Object.assign(known, { project: newest.project, at: newest.at, seq: newest.seq });
      }
    }
    if (known) perSession.set(session, known);
    else perSession.delete(session);
  };
  /** The `host` sessions that wrote in a thread here, read again only when the store moved, each thread only when it moved. */
  const wroteIn = (): Map<string, WroteIn> => {
    if (cached?.cursor === store.cursor() && cached.reloads === store.reloadCount()) return cached.bySession;
    let sessions: Iterable<string>;
    if (reloads !== store.reloadCount()) {
      reloads = store.reloadCount();
      threadsRead.clear();
      perSession.clear();
      dirty.clear();
      sessions = store.agentSessionsOfHost(host);
    } else {
      const touched = new Set<string>();
      for (const threadId of dirty) {
        for (const session of threadsRead.get(threadId)?.sessions.keys() ?? []) touched.add(session);
        for (const session of readThread(threadId).sessions.keys()) touched.add(session);
      }
      dirty.clear();
      sessions = touched;
    }
    for (const session of sessions) merge(session);
    const bySession = new Map<string, WroteIn>();
    for (const [session, { project, at, moved }] of [...perSession].sort((a, b) => a[1].first - b[1].first)) {
      const root = store.project(project)?.root;
      if (root !== undefined) bySession.set(session, { root, at, moved });
    }
    cached = { cursor: store.cursor(), reloads, bySession };
    return bySession;
  };
  const known = (session: string) => eligible(session) && wroteIn().has(session);
  return {
    holds: (session) => known(session) && listed(session, wroteIn().get(session)!.moved),
    sessions: () => new Map([...wroteIn()].filter(([session]) => known(session)).map(([session, { root, at }]) => [session, { root, at }])),
  };
}

export function codexReachable(
  store: InboxStore,
  wake: Pick<InboxCodexWake, "knownCli" | "status">,
  now: () => number = Date.now,
): CodexReachable {
  return hostReachable(
    store,
    INBOX_CODEX_HOST,
    (session) => wake.status(session) === "alive",
    (_session, moved) => wake.knownCli() !== null && moved >= inboxAgentsEndedSince(now()),
  );
}

/**
 * T3 Code threads that wrote here and remain open in T3's state stay listed within the same 7-day window as Codex
 * threads, even after T3 releases an idle Claude process; settled T3 threads drop out immediately.
 */
export function t3Reachable(
  store: InboxStore,
  options: { status: (session: string) => "alive" | "dead" | null; stateOf: (session: string) => T3ThreadState | null },
  now: () => number = Date.now,
): CodexReachable {
  return hostReachable(
    store,
    INBOX_T3_HOST,
    (session) => isT3ThreadId(session) && options.status(session) === "alive",
    (session, moved) => options.stateOf(session) === "open" && moved >= inboxAgentsEndedSince(now()),
  );
}
