/**
 * The agent a thread belongs to, as its coordinator means it (docs/agent-guides/inbox-coordinator.md, "Whose agent"):
 * the one the thread was started for or that started it, or the one the person gave it to since, whoever wrote last.
 *
 * Not `InboxStore.threadOwner`, which is the person's rule: their plain reply goes to the latest agent that wrote. A
 * reviewer, another author or the coordinator itself may write in a thread without taking it; a coordinator's words
 * went to them (2026-12-15).
 */
import { INBOX_HOST_NAMES, type InboxMessage, isAgentAuthor } from "@plannotator/core/inbox-types";
import { threadAgents } from "@plannotator/shared/inbox/thread-agents";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export interface ThreadAgent {
  host: string | null;
  session: string;
}

/** An agent in a thread by the name the thread shows it under ("Codex", "Codex 2"). */
export interface NamedThreadAgent extends ThreadAgent {
  name: string;
  /** What else it was called there. */
  also?: readonly string[];
}

export interface ThreadAgentDeps {
  store: InboxStore;
  /** The agent a T3 Code or Orca start put in, by the session it writes as, once it wrote (inbox-launch.ts `appWriter`). */
  appWriter: (messageId: string) => ThreadAgent | null;
  /** The ids a session's conversation had before this one (`/clear`, a resume). */
  continues: (session: string) => readonly string[];
  /** Whether a session is there, or a message starts it again (inbox-sessions.ts `thereInThread`). */
  there: (threadId: string, session: string) => boolean;
  /** This computer's Inbox id: a session named with it is not on another one. */
  selfId: () => string | null;
}

export type InboxThreadAgents = ReturnType<typeof createInboxThreadAgents>;

export function createInboxThreadAgents({ store, appWriter, continues, there, selfId }: ThreadAgentDeps) {
  const agentOf = (holder: { message_id: string } & ThreadAgent): ThreadAgent => appWriter(holder.message_id) ?? { host: holder.host, session: holder.session };
  /** Null: no agent was ever in it. */
  const now = (threadId: string): ThreadAgent | null => {
    const holder = store.threadHolder(threadId);
    return holder ? agentOf(holder) : store.threadOwner(threadId);
  };
  const machineOf = (threadId: string, session: string): string | null => {
    const machine = store.farSessions(threadId).get(session)?.machine;
    return machine && machine !== selfId() ? machine : null;
  };
  return {
    now,
    /**
     * The agent that has the thread now, when the one that wrote `message` had it then and it was given on since: what
     * answers that message goes there. Null: to its writer, as the person's answer does.
     */
    since: (message: InboxMessage): ThreadAgent | null => {
      if (!isAgentAuthor(message.author)) return null;
      const [then, holder] = [store.threadHolder(message.thread_id, message.id), store.threadHolder(message.thread_id)];
      if (!then || !holder || then.message_id === holder.message_id) return null;
      const next = agentOf(holder);
      return agentOf(then).session === message.author.session && next.session !== message.author.session ? next : null;
    },
    /** Every agent in the thread but `me` (a session, by any id its conversation had), the first to come first. */
    others: (threadId: string, me: string | null): NamedThreadAgent[] => {
      const mine = me ? [me, ...continues(me)] : [];
      const all = threadAgents(store, threadId).filter((agent) => !mine.includes(agent.session));
      // One agent under two sessions is one: the later is it now.
      return all.filter((agent, at) => !all.some((later, i) => i > at && later.name === agent.name)).map(({ host, session, name, also }) => ({ host, session, name, ...(also ? { also } : {}) }));
    },
    nameOf: (threadId: string, agent: ThreadAgent): string =>
      threadAgents(store, threadId).find((one) => one.session === agent.session)?.name ?? (agent.host && Object.hasOwn(INBOX_HOST_NAMES, agent.host) ? INBOX_HOST_NAMES[agent.host]! : (agent.host ?? "Its agent")),
    isMe: (session: string, me: string): boolean => session === me || continues(me).includes(session),
    machineOf,
    /** Its session is known to have ended and nothing here starts it again, so words to it wait unread. */
    ended: (threadId: string, session: string): boolean =>
      !session.startsWith("launch:") && machineOf(threadId, session) === null && store.ownerCanEnd(threadId, session) && !there(threadId, session),
  };
}
