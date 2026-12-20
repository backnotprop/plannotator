/**
 * The ghost thread of a thread that is not a swarm (docs/agent-guides/inbox-swarm.md, "The ghost thread on any thread
 * with two or more agents"): the agents' own side thread, beside any thread with two or more agents. Not hidden, behind
 * no switch. Every agent of the thread that can take part is a member, with no joining step; an agent writes there with
 * `plannotator inbox ghost`, the person from the ghost pane. The words wake the agent they name (or every other agent)
 * through the same path a swarm's ghost words take (store.ts `isGhostSay`, `pendingFor`), never the person, and never
 * count as unread. No cap on agents waking each other: they are told to answer only when needed (`GHOST_WORDS`).
 *
 * A thread with a swarm (while the experimental switch is on) keeps Swarm's own rules (swarm.ts); this is every other.
 *
 * Every word an agent reads about it is in GHOST_WORDS (the owner approved them, 2026-12-09).
 */

import { inboxAgentName, inboxScriptAuthor, isInboxNote, type InboxMessage, type InboxTag, isPersonAuthor } from "@plannotator/core/inbox-types";
import type { InboxThreadGhost } from "@plannotator/core/inbox-swarm-types";
import { isInboxCloudSession } from "@plannotator/core/inbox-cloud";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { InboxError } from "./schema";
import type { InboxStore } from "./store";

/** The longest ghost message, as a swarm's. */
export const GHOST_SAY_MAX = 20_000;

/**
 * A name as a shell word, in double quotes, so a copied command keeps a name with a space whole ("Claude Code"). Any
 * run of whitespace (a newline, a tab) becomes one space first, so a printed command stays on one line.
 */
export const ghostQuoted = (name: string): string => `"${name.replace(/\s+/g, " ").replace(/["\\$`]/g, "\\$&")}"`;

/** Every line an agent reads about the ghost thread of a thread that is not a swarm (approved by the owner, 2026-12-09). */
export const GHOST_WORDS = {
  /** Added once to the wake of the person's message, for each agent, once the thread has two or more agents. */
  hint: (thread: string) =>
    `Another agent works in this thread too. Only if you need something from it: plannotator inbox ghost --thread ${thread} "<text>" (add --to "<name>" for one agent). The person is not notified. Never write only to acknowledge.`,
  /** The wake's first line for another agent's ghost message (one line, at most 300 characters). */
  wake: (from: string, thread: string, to: string | null = from) =>
    `${from} wrote to you in the side thread of thread ${thread}. Answer only if it asks something or you have something it needs: plannotator inbox ghost --thread ${thread}${to === null ? "" : ` --to ${ghostQuoted(to)}`} "<text>". Never reply only to acknowledge.`,
  /** The wake's first line for the person's words from the ghost pane. */
  wakePerson: (thread: string) =>
    `The person wrote to you in the side thread of thread ${thread}. If it needs an answer: plannotator inbox ghost --thread ${thread} "<text>". Ask the person anything in the thread itself.`,
  /** send_message with a reply_to in such a ghost thread. */
  sendRefused: (thread: string) => `That is a ghost thread: nothing was sent. Write there with plannotator inbox ghost --thread ${thread} "<text>".`,
  fewAgents: (thread: string) => `Thread ${thread} has fewer than two agents that can take part, so it has no ghost thread.`,
  notInThread: (thread: string) => `You are not an agent of thread ${thread}: only its agents write in its ghost thread.`,
  noSuchAgent: (name: string, names: string[]) => `No other agent of this thread is named ${ghostQuoted(name)}.${names.length ? ` Agents: ${names.map(ghostQuoted).join(", ")}.` : ""}`,
  /** `--to` names an agent of the thread whose words can't reach it there (a paired cloud agent, one on a linked computer, an older plugin). */
  cantReach: (name: string) => `${ghostQuoted(name)} can't be reached in the ghost thread, so nothing was sent.`,
  /**
   * A shell that names no agent session, and its host is not exactly one agent of the thread: the words the sibling
   * commands give (swarm, coordinator). It never lists the thread's sessions: an agent must not pick another's.
   */
  nameYourself: (shell: string | null) => `This shell names no agent session${shell ? ` of ${shell}` : ""}: pass --session <id> (your agent's session id).`,
  notYourself: "--to names another agent, not you.",
  emptySay: "Write what to say.",
  tooLong: `Too long: at most ${GHOST_SAY_MAX} characters.`,
  said: (to: string) => `Said to ${to} in the ghost thread.`,
  /** `plannotator inbox ghost --help`. */
  usage: [
    "Usage:",
    '  plannotator inbox ghost --thread <id> [--to "<name>"] "<text>"',
    "",
    "Write in a thread's ghost thread: the side thread of the agents in that thread. Use it only when you need another",
    "agent of the thread; the person can read it but is not notified. Every other agent of the thread gets it, or only",
    "the one --to names. Never write there only to acknowledge.",
    "",
    "--thread <id>   The thread (its id, or the id of any message in it, the ghost thread's too).",
    '--to "<name>"   Only that agent gets it (its name in quotes, as the thread shows it, or its session id).',
    "--session <id>  As for 'plannotator inbox call'.",
    "--json          The whole answer as one JSON value.",
    "stdout is the result, and nothing on failure. Exit 0 ok, 1 refused or no Inbox, 2 bad usage.",
  ].join("\n"),
};

/** One agent of a thread, a member of its ghost thread when it can take part (`ghostCanTakePart`). */
export interface GhostMember {
  session: string;
  host: string | null;
  name: string;
  machine: string | null;
}

/**
 * Whether the ghost thread's words can reach a session: the Inbox server's own word, from its connections (inbox.ts
 * `setGhostReach`). False for a connection that said at its last poll that it takes no tags (an older plugin), and for
 * a session known to have ended (it polled in this run and no longer does, or the Inbox wakes it and its thread is
 * gone). An idle connected session still counts; a session it does not know (one from before an Inbox restart that has
 * not polled yet, a launched one resting) is taken to.
 */
const reachOf = new WeakMap<InboxStore, (session: string) => boolean>();

export function setGhostReach(store: InboxStore, takesTags: (session: string) => boolean): void {
  reachOf.set(store, takesTags);
}

/**
 * Whether an agent of a thread can take part in its ghost thread: be handed its words and answer with
 * `plannotator inbox ghost`. Not a paired cloud agent (the agent door has no such route), not an agent on a linked
 * computer (its own Inbox has no such thread), not a connection that does not take tags, not a session that has ended.
 */
export function ghostCanTakePart(store: InboxStore, agent: { session: string; machine: string | null }): boolean {
  return !agent.machine && !isInboxCloudSession(agent.session) && (reachOf.get(store)?.(agent.session) ?? true);
}

type Seen = { session: string; host: string | null; name: string | null; machine: string | null; own: boolean; away: boolean };

/**
 * The one scan of a thread's agents, oldest message first: every agent that wrote in it (not a permission prompt's
 * `perm:` author, a script's or the Inbox's own launch note), and every agent the person addressed (a message's `to`
 * and its tags). Being live in the thread's project is not being in it. A hand-off's former owner, and an asker whose
 * reply the person sent on to another session, are away until they write or are addressed again. `visit` sees the agents
 * after each message; returning true stops the scan.
 */
function scanAgents(store: InboxStore, threadId: string, visit?: (message: InboxMessage, agents: Map<string, Seen>) => boolean): Map<string, Seen> {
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
    if (visit?.(message, out)) break;
  }
  return out;
}

/** The agents of `seen` still in the thread (the person's removed and the handed-away left out), named: "Codex", "Codex 2". */
function present(store: InboxStore, threadId: string, seen: Map<string, Seen>): GhostMember[] {
  const removed = store.swarmRemoved(threadId);
  const taken = new Set<string>();
  return [...seen.values()]
    .filter((agent) => !agent.away && !removed.has(agent.session))
    .map((agent) => {
      const base = agent.name || inboxAgentName({ kind: "agent", host: agent.host, name: null });
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      taken.add(name.toLowerCase());
      return { session: agent.session, host: agent.host, name, machine: agent.machine };
    });
}

/** Every agent of a thread, the first to come first, whether or not it can take part in its ghost thread. */
export function threadAgents(store: InboxStore, threadId: string): GhostMember[] {
  return present(store, threadId, scanAgents(store, threadId));
}

/** The members of a thread's ghost thread: its agents that can take part (`ghostCanTakePart`). */
export function threadGhostMembers(store: InboxStore, threadId: string): GhostMember[] {
  return threadAgents(store, threadId).filter((agent) => ghostCanTakePart(store, agent));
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
 * person's (`from` null), for every other member, or the one `to` names (its name or session). A `to` naming an agent
 * of the thread that can't take part is refused: its words would never reach it.
 */
export function sayInGhost(store: InboxStore, threadId: string, from: { session: string } | null, text: string, to?: string | null): { message: InboxMessage; to: string | null } {
  const agents = store.ghostIsSwarm(threadId) ? [] : threadAgents(store, threadId);
  const members = agents.filter((agent) => ghostCanTakePart(store, agent));
  if (agents.length < 2) throw new InboxError("no_ghost_thread", GHOST_WORDS.fewAgents(threadId));
  const words = text.trim();
  if (!words) throw new InboxError("validation_error", GHOST_WORDS.emptySay);
  if (words.length > GHOST_SAY_MAX) throw new InboxError("validation_error", GHOST_WORDS.tooLong);
  const me = from ? members.find((m) => m.session === from.session) : null;
  if (from && !me) throw new InboxError("not_in_thread", GHOST_WORDS.notInThread(threadId));
  let targets = members.filter((m) => m.session !== from?.session);
  if (to) {
    const named = to.trim().toLowerCase();
    if (me && (me.name.toLowerCase() === named || me.session === to.trim())) throw new InboxError("validation_error", GHOST_WORDS.notYourself);
    const others = agents.filter((m) => m.session !== from?.session);
    const one = others.find((m) => m.name.toLowerCase() === named || m.session === to.trim());
    if (!one) throw new InboxError("member_not_found", GHOST_WORDS.noSuchAgent(to, others.map((m) => m.name)));
    if (!ghostCanTakePart(store, one)) throw new InboxError("cant_reach", GHOST_WORDS.cantReach(one.name));
    targets = [one];
  }
  if (members.length < 2) throw new InboxError("no_ghost_thread", GHOST_WORDS.fewAgents(threadId));
  const ghost = store.ghostThreadFor(threadId).id;
  const author: InboxMessage["author"] = me ? { kind: "agent", host: me.host, session: me.session, name: me.name, ...(me.machine ? { machine: me.machine } : {}) } : { kind: "person" };
  const tags: InboxTag[] = targets.map((m) => ({ host: m.host, session: m.session, name: m.name, wakes: true, ...(m.machine ? { machine: m.machine } : {}) }));
  const message = store.writeGhostMessage(ghost, author, words, tags);
  return { message, to: to ? targets[0]!.name : null };
}

/** A real message of the person's: not the Inbox's own note (a Tidy, a 👍, a moved note) and not a hand-off. */
const realPersonMessage = (message: InboxMessage): boolean => isPersonAuthor(message.author) && !isInboxNote(message) && !message.handoff;

/**
 * Whether the person's `reply` is the first real message of theirs to `receiver` in a thread that is not a swarm,
 * written once the thread had two or more members, `receiver` one of them: its wake then carries `GHOST_WORDS.hint`,
 * once per agent and thread. Never on a note or a hand-off, so one of those never uses the hint up.
 */
export function ghostHintDue(store: InboxStore, reply: InboxMessage, receiver: string | null): boolean {
  if (!receiver || !realPersonMessage(reply) || store.ghostParentOf(reply.thread_id) || store.ghostIsSwarm(reply.thread_id)) return false;
  let due = false;
  scanAgents(store, reply.thread_id, (message, seen) => {
    if (realPersonMessage(message)) {
      const toReceiver = message.to?.session === receiver || (message.tags ?? []).some((tag) => tag.session === receiver && !tag.handed_away) || store.recipientOf(message)?.session === receiver;
      if (toReceiver) {
        const members = present(store, reply.thread_id, seen).filter((agent) => ghostCanTakePart(store, agent));
        if (members.length >= 2 && members.some((agent) => agent.session === receiver)) {
          due = message.id === reply.id;
          return true;
        }
      }
    }
    return message.id === reply.id;
  });
  return due;
}
