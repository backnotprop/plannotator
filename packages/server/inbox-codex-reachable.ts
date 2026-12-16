/**
 * A Codex thread a reply reaches through its own queue is there, however long since it last called the Inbox, as a
 * stopped agent the Inbox launched is idle because a reply starts it again (inbox-agents-list.ts). Codex never polls,
 * so without this a Codex thread was listed only for an hour after an MCP call (`INBOX_WAKE_ONLY_LIVE_MS`) and not at
 * all after an Inbox restart, while its replies still went in.
 *
 * Reached: the Codex wake knows the thread (it wrote with a wake, or the person addressed it) and Codex has not said
 * it is gone (`status` alive), a Codex CLI that queues was found, and one of the threads it wrote in is open (not
 * archived), so a thread from long ago is not listed for ever.
 */

import { INBOX_CODEX_HOST } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxCodexWake } from "./inbox-codex-wake";

export interface CodexReachable {
  /** Whether a reply reaches `session` now (the live sessions' `wakeOnlyHeld`). */
  holds(session: string): boolean;
  /**
   * The sessions a reply reaches once a Codex CLI that queues is found (the caller asks the wake for one only when there
   * are some), each with the root of the project of its newest open thread and when it last wrote there (ms).
   */
  sessions(): Map<string, { root: string; at: number }>;
}

export function codexReachable(store: InboxStore, wake: Pick<InboxCodexWake, "knownCli" | "status">): CodexReachable {
  let cached: { cursor: number; open: Map<string, { root: string; at: number }> } | null = null;
  /** The Codex sessions that wrote in an open thread, read again only when the store moved. */
  const openOf = (): Map<string, { root: string; at: number }> => {
    if (cached?.cursor === store.cursor()) return cached.open;
    const open = new Map<string, { root: string; at: number }>();
    for (const message of store.everyMessage()) {
      const session = message.author.kind === "agent" && message.author.host === INBOX_CODEX_HOST ? message.author.session : null;
      if (!session || store.archiveSeq(message.thread_id) !== null) continue;
      const at = Date.parse(message.created_at);
      const project = store.project(message.project_id);
      if (!project || !Number.isFinite(at) || (open.get(session)?.at ?? -1) > at) continue;
      open.set(session, { root: project.root, at });
    }
    cached = { cursor: store.cursor(), open };
    return open;
  };
  const known = (session: string) => wake.status(session) === "alive" && openOf().has(session);
  return {
    holds: (session) => wake.knownCli() !== null && known(session),
    sessions: () => new Map([...openOf()].filter(([session]) => known(session))),
  };
}
