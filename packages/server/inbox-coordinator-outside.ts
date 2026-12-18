/**
 * What the agents a coordinator looks after write to it past their threads (docs/agent-guides/inbox-coordinator.md,
 * "Words from outside a thread"): words in a ghost thread, and Claude Code's own messages between sessions, which the
 * Claude Code mod asks about before one enters its session. Each becomes an item (`message`) and wakes it with the next
 * batch in place of a turn of its own.
 *
 * Only from an agent it coordinates, and only once the item is in the file. Anything else, and anything not certain,
 * goes the way it always did, at once.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_ITEM_WORDS_MAX } from "@plannotator/shared/inbox/coordinator-items";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";

/** A message another Claude Code session sent, as Claude Code frames it. Null for any other shape. */
export function claudeSessionMessageOf(text: string): { socket: string; words: string } | null {
  const found = /^\s*<cross-session-message from="uds:([^"\n]+)"[^>\n]*>\n([\s\S]*)\n<\/cross-session-message>\s*$/.exec(text);
  return found && found[2]!.trim() && !found[2]!.includes("<cross-session-message") ? { socket: found[1]!, words: found[2]!.trim() } : null;
}

/** The session that listens on a Claude Code socket, by the file Claude Code keeps for each running session. */
export function claudeSessionOfSocket(socket: string, claudeDirs: readonly string[]): string | null {
  const pid = /\/(\d{1,10})\.sock$/.exec(socket)?.[1];
  if (!pid) return null;
  for (const dir of claudeDirs) {
    const path = join(dir, "sessions", `${pid}.json`);
    try {
      if (!existsSync(path)) continue;
      const told = JSON.parse(readFileSync(path, "utf8")) as { sessionId?: unknown; messagingSocketPath?: unknown };
      // A number is given to a new process once the old one ended: only the file that names this very socket counts.
      if (told.messagingSocketPath === socket && typeof told.sessionId === "string" && told.sessionId) return told.sessionId;
    } catch {
      // Unread: not known, so the message goes in as it always did.
    }
  }
  return null;
}

export interface CoordinatorOutsideDeps {
  on: () => boolean;
  coordinators: { list: () => readonly InboxCoordinator[] };
  items: CoordinatorItemStore;
  /** The session a coordinator's chat is with. */
  chatSession: (threadId: string) => string | null;
  /** The session of the agent a held thread has now, whoever wrote there last (inbox-thread-agent.ts). */
  agentSession: (threadId: string) => string | null;
  /** How its other items name the thread. */
  describe: (threadId: string) => { name: string; project: string | null; agent: string | null };
  claudeDirs: () => readonly string[];
  /** Something came in: the watch looks. */
  changed: () => void;
  log: (line: string) => void;
  now: () => number;
}

export function createCoordinatorOutside(deps: CoordinatorOutsideDeps) {
  const liveOf = (c: InboxCoordinator) => c.managed.filter((m) => isLiveEntry(m) && !m.machine);
  /** The coordinator whose chat this session is the agent of. */
  const coordinatorOf = (session: string): InboxCoordinator | null => (deps.on() ? (deps.coordinators.list().find((c) => !c.ended_at && deps.chatSession(c.thread_id) === session) ?? null) : null);
  /** The thread this agent works in for `c`: the one it was given last. */
  const threadOf = (c: InboxCoordinator, session: string): string | null => liveOf(c).findLast((m) => deps.agentSession(m.thread_id) === session)?.thread_id ?? null;

  /** True once the words are in the coordinator's inbox for good. */
  const keep = (c: InboxCoordinator, thread: string, key: string, words: string): boolean => {
    if (!words.trim() || words.length > COORDINATOR_ITEM_WORDS_MAX) return false;
    try {
      if (!deps.items.has(c.id, thread, "message", key)) deps.items.add(c.id, [{ kind: "message", at: deps.now(), thread, key, ...deps.describe(thread), detail: words, words }]);
      if (!deps.items.has(c.id, thread, "message", key) || !deps.items.saved(c.id)) return false;
    } catch (error) {
      deps.log(`[coordinator] words for ${c.id} were not kept and go in at once: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    deps.changed();
    return true;
  };

  return {
    /** Whether `session` is a coordinator's, so its connection asks before it lets another session's message in. */
    wanted: (session: string): boolean => coordinatorOf(session) !== null,
    /** A message from another Claude Code session, about to enter `session`. True: kept, and it need not go in. */
    claudeMessage(session: string, text: unknown): boolean {
      const c = coordinatorOf(session);
      const said = c && typeof text === "string" ? claudeSessionMessageOf(text) : null;
      const from = said && claudeSessionOfSocket(said.socket, deps.claudeDirs());
      const thread = from && from !== session ? threadOf(c!, from) : null;
      return !!thread && keep(c!, thread, `claude:${crypto.randomUUID()}`, said!.words);
    },
    /** An agent's words in the ghost thread of `parent`, for `session`. True: kept, and no wake need hand them. */
    ghostWords(message: { id: string; body: string; author: string | null }, parent: string, session: string): boolean {
      const c = coordinatorOf(session);
      if (!c || !message.author || message.author === session) return false;
      const thread = liveOf(c).some((m) => m.thread_id === parent) ? parent : threadOf(c, message.author);
      return !!thread && keep(c, thread, message.id, message.body);
    },
  };
}
