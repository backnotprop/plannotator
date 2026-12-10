/**
 * The ghost thread of a thread that is not a swarm (docs/agent-guides/inbox-swarm.md, "The ghost thread on any thread
 * with two or more agents"): the agents' own side thread, beside any thread with two or more agents. Not hidden, behind
 * no switch. Every agent of the thread is a member, with no joining step; an agent writes there with
 * `plannotator inbox ghost`, the person from the ghost pane. The words wake the agent they name (or every other agent)
 * through the same path a swarm's ghost words take (store.ts `isGhostSay`, `pendingFor`), never the person, and never
 * count as unread. No cap on agents waking each other: they are told to answer only when needed (`GHOST_WORDS`).
 *
 * A thread with a swarm (while the experimental switch is on) keeps Swarm's own rules (swarm.ts); this is every other.
 *
 * Every word an agent reads about it is in GHOST_WORDS (DRAFT: the owner approves them before merge).
 */

import { inboxAgentName, type InboxMessage, type InboxTag } from "@plannotator/core/inbox-types";
import type { InboxThreadGhost } from "@plannotator/core/inbox-swarm-types";
import { InboxError } from "./schema";
import type { InboxStore } from "./store";

/** The longest ghost message, as a swarm's. */
export const GHOST_SAY_MAX = 20_000;

/** Every line an agent reads about the ghost thread of a thread that is not a swarm (DRAFT, awaiting the owner). */
export const GHOST_WORDS = {
  /** Added once to the wake of the person's message, for each agent, once the thread has two or more agents. */
  hint: (thread: string) =>
    `Other agents are in this thread; only if you need one of them, write to it in this thread's ghost thread, which the person is not notified of: plannotator inbox ghost --thread ${thread} [--to <name>] "<text>" (never only to acknowledge).`,
  /** The wake's first line for another agent's ghost message (one line, at most 300 characters). */
  wake: (from: string, thread: string, to: string = from) =>
    `${from} wrote in the ghost thread of thread ${thread}. Answer only if it asks something or you have something they need: plannotator inbox ghost --thread ${thread} --to ${to} "<text>". Never reply only to acknowledge.`,
  /** The wake's first line for the person's words from the ghost pane. */
  wakePerson: (thread: string) => `The person wrote to the agents in the ghost thread of thread ${thread}. Answer there with plannotator inbox ghost --thread ${thread} "<text>"; ask the person in the thread itself.`,
  /** send_message with a reply_to in such a ghost thread. */
  sendRefused: (thread: string) => `That is a ghost thread: nothing was sent. Write there with plannotator inbox ghost --thread ${thread} "<text>".`,
  fewAgents: (thread: string) => `Thread ${thread} has fewer than two agents, so it has no ghost thread.`,
  notInThread: (thread: string) => `You are not an agent of thread ${thread}: only its agents write in its ghost thread.`,
  noSuchAgent: (name: string, names: string[]) => `No other agent of this thread is named ${name}.${names.length ? ` Agents: ${names.join(", ")}.` : ""}`,
  notYourself: "--to names another agent, not you.",
  emptySay: "Write what to say.",
  tooLong: `Too long: at most ${GHOST_SAY_MAX} characters.`,
  said: (to: string) => `Said to ${to} in the ghost thread.`,
  /** `plannotator inbox ghost --help`. */
  usage: [
    "Usage:",
    '  plannotator inbox ghost --thread <id> [--to <name>] "<text>"',
    "",
    "Write in a thread's ghost thread: the side thread of the agents in that thread. Use it only when you need another",
    "agent of the thread; the person can read it but is not notified. Every other agent of the thread gets it, or only",
    "the one --to names. Never write there only to acknowledge.",
    "",
    "--thread <id>   The thread (its id, or the id of any message in it, the ghost thread's too).",
    "--to <name>     Only that agent gets it (its name as the thread shows it, or its session id).",
    "--session <id>  As for 'plannotator inbox call'.",
    "--json          The whole answer as one JSON value.",
    "stdout is the result, and nothing on failure. Exit 0 ok, 1 refused or no Inbox, 2 bad usage.",
  ].join("\n"),
};

/** One agent of a thread, a member of its ghost thread. */
export interface GhostMember {
  session: string;
  host: string | null;
  name: string;
  machine: string | null;
}

/**
 * The agents of a thread, the first to come first: every agent that wrote in it, and every agent the person addressed
 * in it (a message's `to` and its tags), less the ones the person removed. A name is the agent's own (as it wrote), else
 * the tag's, else its host's; two with one name read "Codex" and "Codex 2".
 */
export function threadGhostMembers(store: InboxStore, threadId: string): GhostMember[] {
  const out = new Map<string, { session: string; host: string | null; name: string | null; machine: string | null; own: boolean }>();
  const add = (session: string | null | undefined, host: string | null | undefined, name: string | null | undefined, machine: string | null | undefined, own: boolean) => {
    if (!session) return;
    const known = out.get(session);
    if (!known) return void out.set(session, { session, host: host ?? null, name: name || null, machine: machine ?? null, own });
    if (own && !known.own && name) Object.assign(known, { name, own: true });
  };
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (!message) continue;
    if (message.author.kind === "agent") add(message.author.session, message.author.host, message.author.name, message.author.machine, true);
    if (message.author.kind !== "person") continue;
    if (message.to) add(message.to.session, message.to.host, null, message.to.machine, false);
    for (const tag of message.tags ?? []) add(tag.session, tag.host, tag.label ?? tag.name, tag.machine, false);
  }
  const removed = store.swarmRemoved(threadId);
  const taken = new Set<string>();
  return [...out.values()]
    .filter((agent) => !removed.has(agent.session))
    .map((agent) => {
      const base = agent.name || inboxAgentName({ kind: "agent", host: agent.host, name: null });
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      taken.add(name.toLowerCase());
      return { session: agent.session, host: agent.host, name, machine: agent.machine };
    });
}

/** Whether `threadId` has a ghost thread of its own agents: it is no swarm (store.ts `ghostIsSwarm`) and has two or more. */
export function hasAgentsGhost(store: InboxStore, threadId: string): boolean {
  return !store.ghostIsSwarm(threadId) && threadGhostMembers(store, threadId).length >= 2;
}

/** `InboxThread.ghost`: the thread's ghost thread, its agents and the person's unread count; undefined when it has none. */
export function ghostWire(store: InboxStore, threadId: string): InboxThreadGhost | undefined {
  if (store.ghostIsSwarm(threadId)) return undefined;
  const members = threadGhostMembers(store, threadId);
  if (members.length < 2) return undefined;
  const ghostId = store.ghostIdOf(threadId);
  return { ghost_id: ghostId, members: members.map(({ session, host, name }) => ({ session, host, name })), ghost_unread: ghostId ? store.ghostUnread(ghostId) : 0 };
}

/** The thread a thread, message or ghost thread id names (a ghost thread's is its parent's). */
export function ghostThreadOf(store: InboxStore, ref: string): string {
  const message = store.message(ref.trim());
  if (!message) throw new InboxError("thread_not_found", `No thread ${ref}.`);
  return store.ghostParentOf(message.thread_id) ?? message.thread_id;
}

/**
 * Words in the ghost thread of a thread that is not a swarm: an agent's (`from`, one of the thread's agents) or the
 * person's (`from` null), for every other agent of the thread, or the one `to` names (its name or session).
 */
export function sayInGhost(store: InboxStore, threadId: string, from: { session: string } | null, text: string, to?: string | null): { message: InboxMessage; to: string | null } {
  const members = threadGhostMembers(store, threadId);
  if (store.ghostIsSwarm(threadId) || members.length < 2) throw new InboxError("no_ghost_thread", GHOST_WORDS.fewAgents(threadId));
  const words = text.trim();
  if (!words) throw new InboxError("validation_error", GHOST_WORDS.emptySay);
  if (words.length > GHOST_SAY_MAX) throw new InboxError("validation_error", GHOST_WORDS.tooLong);
  const me = from ? members.find((m) => m.session === from.session) : null;
  if (from && !me) throw new InboxError("not_in_thread", GHOST_WORDS.notInThread(threadId));
  const others = members.filter((m) => m.session !== from?.session);
  let targets = others;
  if (to) {
    const named = to.trim().toLowerCase();
    if (me && (me.name.toLowerCase() === named || me.session === to.trim())) throw new InboxError("validation_error", GHOST_WORDS.notYourself);
    const one = others.find((m) => m.name.toLowerCase() === named || m.session === to.trim());
    if (!one) throw new InboxError("member_not_found", GHOST_WORDS.noSuchAgent(to, others.map((m) => m.name)));
    targets = [one];
  }
  const ghost = store.ghostThreadFor(threadId).id;
  const author: InboxMessage["author"] = me ? { kind: "agent", host: me.host, session: me.session, name: me.name, ...(me.machine ? { machine: me.machine } : {}) } : { kind: "person" };
  const tags: InboxTag[] = targets.map((m) => ({ host: m.host, session: m.session, name: m.name, wakes: true, ...(m.machine ? { machine: m.machine } : {}) }));
  const message = store.writeGhostMessage(ghost, author, words, tags);
  return { message, to: to ? targets[0]!.name : null };
}

/**
 * Whether the person's `reply` is the first message of theirs to `receiver` in a thread that is not a swarm, written
 * once the thread had two or more agents: its wake then carries `GHOST_WORDS.hint`, once per agent and thread.
 */
export function ghostHintDue(store: InboxStore, reply: InboxMessage, receiver: string | null): boolean {
  if (!receiver || reply.author.kind !== "person" || store.ghostParentOf(reply.thread_id) || store.ghostIsSwarm(reply.thread_id)) return false;
  const removed = store.swarmRemoved(reply.thread_id);
  const agents = new Set<string>();
  const add = (session: string | null | undefined) => session && !removed.has(session) && agents.add(session);
  for (const id of store.threadMessageIds(reply.thread_id)) {
    const message = store.message(id);
    if (!message) continue;
    if (message.author.kind === "agent") add(message.author.session);
    if (message.author.kind === "person") {
      add(message.to?.session);
      for (const tag of message.tags ?? []) add(tag.session);
      const toReceiver = message.to?.session === receiver || (message.tags ?? []).some((tag) => tag.session === receiver) || store.recipientOf(message)?.session === receiver;
      if (agents.size >= 2 && toReceiver) return message.id === reply.id;
    }
    if (message.id === reply.id) return false;
  }
  return false;
}
