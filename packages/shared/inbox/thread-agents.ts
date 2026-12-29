import { inboxAgentName, inboxScriptAuthor, isPersonAuthor, type InboxAgentName } from "@plannotator/core/inbox-types";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { agentAnswersTo, freeAgentName, sameAgentName } from "./agent-names";
import type { InboxStore } from "./store";

/**
 * A name as a shell word, in double quotes, so a copied command keeps a name with a space whole ("Claude Code"). Any
 * run of whitespace (a newline, a tab) becomes one space first, so a printed command stays on one line.
 */
export const shellQuoted = (name: string): string => `"${name.replace(/\s+/g, " ").replace(/["\\$`]/g, "\\$&")}"`;

/** One agent of a thread. */
export interface ThreadAgent {
  session: string;
  host: string | null;
  name: string;
  machine: string | null;
  also?: readonly string[];
}

type Seen = { session: string; host: string | null; name: string | null; machine: string | null; own: boolean; away: boolean };

/**
 * The one scan of a thread's agents, oldest message first: every agent that wrote in it (not a permission prompt's
 * `perm:` author, a script's or the Inbox's own launch note), and every agent the person addressed (a message's `to`
 * and its tags). Being live in the thread's project is not being in it. A hand-off's former owner, and an asker whose
 * reply the person sent on to another session, are away until they write or are addressed again.
 */
function scanAgents(store: InboxStore, threadId: string): Map<string, Seen> {
  const out = new Map<string, Seen>();
  const add = (session: string | null | undefined, host: string | null | undefined, name: string | null | undefined, machine: string | null | undefined, own: boolean) => {
    if (!session || isInboxPermissionSession(session)) return;
    const known = out.get(session);
    if (!known) return void out.set(session, { session, host: host ?? null, name: name || null, machine: machine ?? null, own, away: false });
    known.away = false;
    if (own && !known.own && name) Object.assign(known, { name, own: true });
  };
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (!message) continue;
    const author = message.author;
    if (author.kind === "agent" && !inboxScriptAuthor(author) && !message.launch_note) add(author.session, author.host, author.name, author.machine, true);
    if (isPersonAuthor(author)) {
      // A reply sent on to another session because the one that asked had ended (`redirectedFrom`): the asker is away,
      // as a hand-off's former owner, until it writes or is addressed again; its wake tells the new one it ended.
      const asker = store.redirectedFrom(message);
      if (asker?.session && out.has(asker.session)) out.get(asker.session)!.away = true;
      if (message.to) add(message.to.session, message.to.host, null, message.to.machine, false);
      for (const tag of message.tags ?? []) {
        if (tag.handed_away) {
          const was = out.get(tag.session);
          if (was) was.away = true;
        } else add(tag.session, tag.host, tag.label ?? tag.name, tag.machine, false);
      }
    }
  }
  return out;
}

/**
 * The agents of `seen` still in the thread (the person's removed and the handed-away left out), by the names the thread
 * keeps for them (agent-names.ts), which the window shows too. `also`: what else one was called there.
 */
function present(store: InboxStore, threadId: string, seen: Map<string, Seen>): ThreadAgent[] {
  const removed = store.swarmRemoved(threadId);
  const names = store.agentNames(threadId) ?? [];
  const extra: InboxAgentName[] = [];
  return [...seen.values()]
    .filter((agent) => !agent.away && !removed.has(agent.session))
    .map((agent) => {
      const base = agent.name || inboxAgentName({ kind: "agent", host: agent.host, name: null });
      let kept = names.find((one) => one.session === agent.session);
      if (!kept) extra.push((kept = { session: agent.session, name: freeAgentName([...names, ...extra], base) }));
      const others = names.filter((one) => !sameAgentName(one.name, kept.name));
      const said = agent.name && !others.some((one) => agentAnswersTo(others, one.session, agent.name!)) ? [agent.name] : [];
      const also = [...(kept.was ?? []), ...said].filter((name) => !sameAgentName(name, kept.name));
      return { session: agent.session, host: agent.host, name: kept.name, machine: agent.machine, ...(also.length > 0 ? { also } : {}) };
    });
}

/** Every agent of a thread, the first to come first. */
export function threadAgents(store: InboxStore, threadId: string): ThreadAgent[] {
  return present(store, threadId, scanAgents(store, threadId));
}

/**
 * Whom words for one name go to. Two sessions share a name when one conversation went on under a new id: the live one
 * gets them, else one a message starts again, else the last to write. More than one back: both go on, and nobody can say which.
 */
export function sessionsMeant<T extends { session: string }>(store: InboxStore, threadId: string, same: readonly T[]): readonly T[] {
  if (same.length < 2) return same;
  const there = same.filter(({ session }) => store.sessionLive(threadId, session) && !same.some((one) => store.cameFrom(one.session).includes(session)));
  if (there.length > 0) return there;
  const starts = same.filter(({ session }) => store.sessionStartsAgain(threadId, session));
  if (starts.length > 0) return starts;
  const wrote = store.threadMessageIds(threadId).map((id) => store.message(id)?.author);
  const last = (session: string) => wrote.findLastIndex((author) => author?.kind === "agent" && author.session === session);
  return [same.reduce((a, b) => (last(b.session) >= last(a.session) ? b : a))];
}
