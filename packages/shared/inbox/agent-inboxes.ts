/**
 * The Inboxes each agent is in, kept by its conversation's session:
 *
 *   agent-inboxes.json  { agents: { [session]: { in: [inbox], last?, moved? } | { as: session } } }, in two copies
 *
 * `moved` is the last move of its threads that changed them, and what they were, for its Undo; any later change drops it.
 * `in` is in the order it joined; `last` is where the person last wrote to it, and in which thread, once it is in several. A session that
 * continues another is the same agent (`as`). An agent with no entry (it was here before there was a second Inbox, or
 * the file is lost) is in its threads' Inboxes. A deleted Inbox is kept in `in` and reads as the first until it is back,
 * as a thread's does; the first is never written down for one it only stands in for.
 */
import { join } from "node:path";
import { isInboxBoxId, type InboxBoxId } from "./inbox-set";
import { InboxError } from "./schema";
import { plain, TwoCopies } from "./two-copies";

export const AGENT_INBOXES_FILE = "agent-inboxes.json";
const VERSION = 1;

/** `far`: the thread is on a linked computer. */
export interface LastWritten {
  inbox: InboxBoxId;
  thread: string;
  far?: true;
}

interface Agent {
  in: InboxBoxId[];
  last?: LastWritten;
  moved?: { move: string; was: Omit<Agent, "moved"> };
}

/** What the agents' Inboxes are worked out from. */
export interface AgentInboxesOf {
  /** The live Inbox an id reads as: the first for a deleted one. */
  means(inbox: InboxBoxId): InboxBoxId;
  /** The Inbox an id is really for, deleted or not. */
  real(inbox: InboxBoxId): InboxBoxId;
  /** The real Inboxes of the threads a session is in, in the order those began. */
  ofThreads(session: string): readonly InboxBoxId[];
  /** The sessions this one continues. */
  continues(session: string): readonly string[];
}

function readAgent(entry: unknown): Omit<Agent, "moved"> | null {
  if (!plain(entry) || !Array.isArray(entry.in) || entry.in.length === 0 || !entry.in.every(isInboxBoxId)) return null;
  const last = entry.last;
  return { in: entry.in, ...(plain(last) && isInboxBoxId(last.inbox) && typeof last.thread === "string" ? { last: { inbox: last.inbox, thread: last.thread, ...(last.far === true ? { far: true as const } : {}) } } : {}) };
}

function readAgents(value: Record<string, unknown> | null): Map<string, Agent | { as: string }> {
  const agents = new Map<string, Agent | { as: string }>();
  if (!value || !plain(value.agents)) return agents;
  for (const [session, entry] of Object.entries(value.agents)) {
    if (!plain(entry)) continue;
    const agent = readAgent(entry);
    const was = plain(entry.moved) && typeof entry.moved.move === "string" ? readAgent(entry.moved.was) : null;
    if (typeof entry.as === "string") agents.set(session, { as: entry.as });
    else if (agent) agents.set(session, { ...agent, ...(was ? { moved: { move: (entry.moved as { move: string }).move, was } } : {}) });
  }
  return agents;
}

const sameLast = (a: LastWritten | undefined, b: LastWritten | undefined): boolean => a?.inbox === b?.inbox && a?.thread === b?.thread && a?.far === b?.far;

export class AgentInboxes {
  private readonly file: TwoCopies;
  private agents: Map<string, Agent | { as: string }>;

  constructor(
    dir: string,
    private readonly from: AgentInboxesOf,
  ) {
    this.file = new TwoCopies(join(dir, AGENT_INBOXES_FILE), VERSION);
    this.agents = readAgents(this.file.value);
  }

  /** The Inboxes the agent is in, the first it joined first; none for an agent nobody here has met. */
  of(session: string): readonly InboxBoxId[] {
    return [...new Set(this.really(session).map((inbox) => this.from.means(inbox)))];
  }

  /** The same with a deleted one as itself, not as the first. */
  really(session: string): readonly InboxBoxId[] {
    this.fresh(false);
    return [...new Set(this.stored(session).map((inbox) => this.from.real(inbox)))];
  }

  private stored(session: string): readonly InboxBoxId[] {
    return this.kept(session)?.agent.in ?? [...new Set([session, ...this.from.continues(session)].flatMap((one) => this.from.ofThreads(one)))];
  }

  /** Where the agent's new threads start by what is kept of it (`InboxPlacement` looks at its threads too): its one Inbox, else where the person last wrote to it, else its first; a deleted one as itself. */
  startsIn(session: string): InboxBoxId | null {
    const last = this.lastWritten(session);
    return last ? this.from.real(last.inbox) : (this.really(session)[0] ?? null);
  }

  /** Where the person last wrote to it, while it is in that Inbox. */
  lastWritten(session: string): LastWritten | null {
    const all = this.really(session);
    const last = this.kept(session)?.agent.last;
    return last && all.includes(this.from.real(last.inbox)) ? last : null;
  }

  /** The agent is in this Inbox from now on, and still in its others. `wrote`: the thread the person wrote to it in there. */
  join(session: string, inbox: InboxBoxId, wrote: Omit<LastWritten, "inbox"> | null = null): void {
    this.fresh(true);
    const kept = this.kept(session);
    const { joined, next } = this.with(session, [inbox]);
    const last = wrote && next.length > 1 ? { inbox, ...wrote } : kept?.agent.last;
    if (kept && this.agents.has(session) && next === joined && sameLast(last, kept.agent.last)) return;
    this.write(new Map([[session, { in: [...next], ...(last ? { last } : {}) }]]));
  }

  /** What the agent is in, and that with these too. */
  private with(session: string, inboxes: Iterable<InboxBoxId>): { joined: readonly InboxBoxId[]; next: readonly InboxBoxId[] } {
    const joined = this.stored(session);
    const all = this.really(session);
    const more = [...new Set(inboxes)].filter((inbox) => !all.includes(inbox));
    return { joined, next: more.length === 0 ? joined : [...joined, ...more] };
  }

  /**
   * Threads of these agents are about to change Inbox: each joins the new one, and what it was in is written down, since
   * one with no entry is in its threads' and would leave the old one with them. One write. `undoing`: the move being
   * undone, whose `was` is still to be put back. `told`: the threads of a linked computer that moved, and their agents.
   */
  follow(move: string, joins: ReadonlyMap<string, ReadonlySet<InboxBoxId>>, undoing: string | null = null, told: Readonly<Record<string, readonly string[]>> = {}): void {
    this.fresh(true);
    const next = new Map<string, Agent>();
    for (const [session, inboxes] of joins) {
      const kept = this.kept(session)?.agent;
      const { joined, next: all } = this.with(session, inboxes);
      const went = kept?.last?.far && told[kept.last.thread]?.includes(session) ? [...inboxes][0] : undefined;
      if (kept && all === joined && !went) continue;
      const was = { in: [...joined], ...(kept?.last ? { last: kept.last } : {}) };
      const moved = undoing ? (kept?.moved?.move === undoing ? kept.moved : undefined) : kept?.moved?.move === move ? kept.moved : { move, was };
      next.set(session, { ...was, in: [...all], ...(went ? { last: { ...was.last!, inbox: went } } : {}), ...(moved ? { moved } : {}) });
    }
    this.write(next);
  }

  /** After the move: a coordinator's agent leaves the Inboxes it took everything out of. */
  leaveBehind(move: string, session: string, stays: (inbox: InboxBoxId) => boolean): void {
    this.fresh(true);
    const kept = this.kept(session)?.agent;
    if (!kept) return;
    const left = kept.in.filter((inbox) => stays(this.from.means(inbox)));
    if (left.length === 0 || left.length === kept.in.length) return;
    const { moved, ...was } = kept;
    this.write(new Map([[session, { in: left, ...(was.last && left.includes(was.last.inbox) ? { last: was.last } : {}), moved: moved?.move === move ? moved : { move, was } }]]));
  }

  /** After the Undo of `move`: the agents it changed, and nothing since, are in what they were in and where they have threads still. */
  putBack(move: string): void {
    this.fresh(true);
    const next = new Map<string, Agent>();
    for (const [session, entry] of this.agents) {
      if ("as" in entry || entry.moved?.move !== move) continue;
      const { was } = entry.moved;
      const threads = new Set(this.from.ofThreads(session));
      next.set(session, { ...was, in: [...was.in, ...entry.in.filter((inbox) => !was.in.includes(inbox) && threads.has(this.from.real(inbox)))] });
    }
    this.write(next);
  }

  /** Out of the first is out of every deleted one it stands in for too. Refused for its last: an agent is always in at least one. */
  leave(session: string, inbox: InboxBoxId): void {
    this.fresh(true);
    const all = this.stored(session);
    const left = all.filter((one) => this.from.means(one) !== inbox && this.from.real(one) !== inbox);
    if (left.length === all.length) return;
    if (left.length === 0) throw new InboxError("agent_last_inbox", "An agent is always in at least one Inbox.", { field: "inbox" });
    const last = this.kept(session)?.agent.last;
    this.write(new Map([[session, { in: left, ...(last && left.includes(last.inbox) ? { last } : {}) }]]));
  }

  private kept(session: string): { key: string; agent: Agent } | null {
    for (const one of [session, ...this.from.continues(session)]) {
      const entry = this.agents.get(one);
      const key = entry && "as" in entry ? entry.as : one;
      const agent = this.agents.get(key);
      if (agent && "in" in agent) return { key, agent };
    }
    return null;
  }

  private write(agents: ReadonlyMap<string, Agent>): void {
    if (agents.size === 0) return;
    const next = new Map(this.agents);
    for (const [session, agent] of agents) {
      const key = this.kept(session)?.key ?? session;
      next.set(key, agent);
      if (key !== session) next.set(session, { as: key });
    }
    this.file.write({ agents: Object.fromEntries(next) }, false);
    this.agents = next;
  }

  private fresh(now: boolean): void {
    if (this.file.reread(now)) this.agents = readAgents(this.file.value);
  }
}
