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

import { INBOX_CODEX_HOST } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAgentsEndedSince } from "./inbox-agents-list";
import type { InboxCodexWake } from "./inbox-codex-wake";

interface WroteIn {
  /** The root of the project it last wrote in, and when (ms). */
  root: string;
  at: number;
  /** The newest message in any thread it wrote in, from anyone (ms). */
  moved: number;
}

interface ThreadRead {
  version: string;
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

export function codexReachable(store: InboxStore, wake: Pick<InboxCodexWake, "knownCli" | "status">, now: () => number = Date.now): CodexReachable {
  let cached: { cursor: number; bySession: Map<string, WroteIn> } | null = null;
  /** Per thread a Codex session wrote in, as of its version: when it last moved, and each Codex session's newest message there. */
  let threadsRead = new Map<string, ThreadRead>();
  const readThread = (threadId: string): ThreadRead => {
    const version = store.threadVersion(threadId);
    const known = threadsRead.get(threadId);
    if (known?.version === version) return known;
    const read: ThreadRead = { version, moved: null, sessions: new Map() };
    for (const id of store.threadMessageIds(threadId)) {
      const message = store.message(id);
      if (!message || message.taken_back_at) continue;
      const at = Date.parse(message.created_at);
      if (!Number.isFinite(at)) continue;
      read.moved = Math.max(read.moved ?? at, at);
      const session = message.author.kind === "agent" && message.author.host === INBOX_CODEX_HOST ? message.author.session : null;
      const project = session ? store.project(message.project_id) : null;
      if (!session || !project) continue;
      const seq = store.messageCursor(id) ?? 0;
      const newest = read.sessions.get(session);
      if (!newest) read.sessions.set(session, { project: project.id, at, seq, first: seq });
      else if (at >= newest.at) Object.assign(newest, { project: project.id, at, seq });
    }
    return read;
  };
  /** The Codex sessions that wrote in a thread here, read again only when the store moved, each thread only when it moved. */
  const wroteIn = (): Map<string, WroteIn> => {
    if (cached?.cursor === store.cursor()) return cached.bySession;
    const read = new Map<string, ThreadRead>();
    const wrote: { session: string; first: number; project: string; at: number; seq: number; moved: number }[] = [];
    for (const session of store.agentSessionsOfHost(INBOX_CODEX_HOST)) {
      let known: (typeof wrote)[number] | null = null;
      for (const threadId of store.threadsWrittenBy(INBOX_CODEX_HOST, session)) {
        const thread = read.get(threadId) ?? readThread(threadId);
        read.set(threadId, thread);
        const newest = thread.sessions.get(session);
        if (!newest) continue;
        // The newest message wins; of two at one time, the later written, as a walk of every message in log order finds it.
        if (!known) known = { session, ...newest, moved: thread.moved! };
        else {
          known.first = Math.min(known.first, newest.first);
          known.moved = Math.max(known.moved, thread.moved!);
          if (newest.at > known.at || (newest.at === known.at && newest.seq > known.seq)) Object.assign(known, { project: newest.project, at: newest.at, seq: newest.seq });
        }
      }
      if (known) wrote.push(known);
    }
    threadsRead = read;
    const bySession = new Map<string, WroteIn>();
    for (const { session, project, at, moved } of wrote.sort((a, b) => a.first - b.first)) {
      const root = store.project(project)?.root;
      if (root !== undefined) bySession.set(session, { root, at, moved });
    }
    cached = { cursor: store.cursor(), bySession };
    return bySession;
  };
  const known = (session: string) => wake.status(session) === "alive" && wroteIn().has(session);
  return {
    holds: (session) => known(session) && wake.knownCli() !== null && wroteIn().get(session)!.moved >= inboxAgentsEndedSince(now()),
    sessions: () => new Map([...wroteIn()].filter(([session]) => known(session)).map(([session, { root, at }]) => [session, { root, at }])),
  };
}
