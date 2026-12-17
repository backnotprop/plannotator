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
  /** The Codex sessions that wrote in a thread here, read again only when the store moved. */
  const wroteIn = (): Map<string, WroteIn> => {
    if (cached?.cursor === store.cursor()) return cached.bySession;
    const threadMoved = new Map<string, number>();
    const wrote = new Map<string, { root: string; at: number; threads: Set<string> }>();
    for (const message of store.everyMessage()) {
      if (message.taken_back_at) continue;
      const at = Date.parse(message.created_at);
      if (!Number.isFinite(at)) continue;
      threadMoved.set(message.thread_id, Math.max(threadMoved.get(message.thread_id) ?? at, at));
      const session = message.author.kind === "agent" && message.author.host === INBOX_CODEX_HOST ? message.author.session : null;
      const project = session ? store.project(message.project_id) : null;
      if (!session || !project) continue;
      const known = wrote.get(session) ?? { root: project.root, at, threads: new Set<string>() };
      known.threads.add(message.thread_id);
      if (at >= known.at) Object.assign(known, { root: project.root, at });
      wrote.set(session, known);
    }
    const bySession = new Map<string, WroteIn>();
    for (const [session, { root, at, threads }] of wrote) {
      bySession.set(session, { root, at, moved: Math.max(...[...threads].map((thread) => threadMoved.get(thread) ?? at)) });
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
