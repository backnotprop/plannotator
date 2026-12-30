/**
 * Make this a swarm's message (packages/server/inbox-swarm-convert.ts) as the swarm reads it back: whether a thread's
 * convert message is written (a press that found the swarm on without it completes it), and who a converted swarm
 * waits on. A converted swarm is made from a thread with a history: agents that ended, or were left out, are named in
 * it, so it waits only on the agents its message went to and the ones Swarm's Add an agent handed it since.
 */

import { inboxAgentName, type InboxMessage } from "@plannotator/core/inbox-types";
import { SWARM_CONVERT_BODY } from "@plannotator/core/swarm-skill";
import type { InboxStore } from "./store";
import { inboxMessageStartsSwarm, inboxStartCalledOff } from "./swarm-start";

/** Whether `message` is Make this a swarm's: a person's `/swarm` message carrying the convert text. */
export function isSwarmConvertMessage(message: InboxMessage | null | undefined): message is InboxMessage {
  return !!message && !message.taken_back_at && inboxMessageStartsSwarm(message) && message.body.includes(SWARM_CONVERT_BODY);
}

/** The thread's Make this a swarm message; null while none is written. */
export function swarmConvertMessage(store: InboxStore, threadId: string): InboxMessage | null {
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (isSwarmConvertMessage(message)) return message;
  }
  return null;
}

export interface SwarmWaitingAgent {
  session: string;
  host: string | null;
  name: string;
  machine: string | null;
}

/**
 * A converted swarm's agents that may join: the convert message's owner and tags, then the tags of every `/swarm`
 * message after it (Swarm's Add an agent). Empty while the convert message is not written.
 */
export function convertedSwarmWaiting(store: InboxStore, threadId: string): SwarmWaitingAgent[] {
  const ids = store.threadMessageIds(threadId);
  const from = ids.findIndex((id) => isSwarmConvertMessage(store.message(id)));
  if (from < 0) return [];
  const root = store.message(threadId);
  const wrote = new Map<string, string>();
  for (const id of ids) {
    const author = store.message(id)?.author;
    if (author?.kind === "agent" && author.session && author.name && !wrote.has(author.session)) wrote.set(author.session, author.name);
  }
  const out = new Map<string, SwarmWaitingAgent>();
  const add = (session: string, named: string | null, name: string | null | undefined, machine: string | null | undefined) => {
    const host = named ?? store.hostOfSession(session);
    if (!out.has(session)) out.set(session, { session, host, name: name || wrote.get(session) || inboxAgentName({ kind: "agent", host, name: null }), machine: machine ?? null });
  };
  for (const id of ids.slice(from)) {
    const message = store.message(id);
    if (!message || !inboxMessageStartsSwarm(message) || inboxStartCalledOff(message)) continue;
    if (id === ids[from]) {
      const owner = store.recipientOf(message);
      const machine = message.to ? message.to.machine : root?.author.kind === "agent" ? root.author.machine : null;
      if (owner) add(owner.session, owner.host, null, machine);
    }
    if (message.started_with && message.to) add(message.to.session, message.to.host, null, null);
    for (const tag of message.tags ?? []) add(tag.session, tag.host, tag.label ?? tag.name, tag.machine);
  }
  return [...out.values()];
}
