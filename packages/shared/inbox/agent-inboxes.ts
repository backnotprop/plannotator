/**
 * The Inboxes each agent is in, kept by its conversation's session:
 *
 *   agent-inboxes.json  { agents: { [session]: { in: [inbox], last? } | { as: session } } }, in two copies
 *
 * `in` is in the order it joined; `last` is where the person last wrote to it, once it is in several. A session that
 * continues another is the same agent (`as`). An agent with no entry (it was here before there was a second Inbox, or
 * the file is lost) is in its threads' Inboxes. One whose Inboxes are all deleted is in the first until one is back.
 */
import { join } from "node:path";
import { INBOX_FIRST_ID, isInboxBoxId, type InboxBoxId } from "./inbox-set";
import { InboxError } from "./schema";
import { plain, TwoCopies } from "./two-copies";

export const AGENT_INBOXES_FILE = "agent-inboxes.json";
const VERSION = 1;

interface Agent {
  in: InboxBoxId[];
  last?: InboxBoxId;
}

/** What the agents' Inboxes are worked out from. */
export interface AgentInboxesOf {
  /** The live Inbox an id means; null for a deleted one. */
  stands(inbox: InboxBoxId): InboxBoxId | null;
  /** The Inboxes of the threads a session is in, in the order those began. */
  ofThreads(session: string): readonly InboxBoxId[];
  /** The sessions this one continues. */
  continues(session: string): readonly string[];
}

function readAgents(value: Record<string, unknown> | null): Map<string, Agent | { as: string }> {
  const agents = new Map<string, Agent | { as: string }>();
  if (!value || !plain(value.agents)) return agents;
  for (const [session, entry] of Object.entries(value.agents)) {
    if (!plain(entry)) continue;
    if (typeof entry.as === "string") agents.set(session, { as: entry.as });
    else if (Array.isArray(entry.in) && entry.in.length > 0 && entry.in.every(isInboxBoxId)) agents.set(session, { in: entry.in, ...(isInboxBoxId(entry.last) ? { last: entry.last } : {}) });
  }
  return agents;
}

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
    this.fresh(false);
    const kept = this.kept(session)?.agent.in;
    if (!kept) return [...new Set([session, ...this.from.continues(session)].flatMap((one) => this.from.ofThreads(one)))];
    const standing = [...new Set(kept.flatMap((inbox) => this.from.stands(inbox) ?? []))];
    return standing.length > 0 ? standing : [INBOX_FIRST_ID];
  }

  /** Where a new thread of the agent's starts: its one Inbox, else where the person last wrote to it, else its first. */
  startsIn(session: string): InboxBoxId | null {
    const all = this.of(session);
    const last = this.kept(session)?.agent.last;
    const now = last && this.from.stands(last);
    return now && all.includes(now) ? now : (all[0] ?? null);
  }

  /** The agent is in this Inbox from now on, and still in its others. `byPerson`: the person wrote to it there. */
  join(session: string, inbox: InboxBoxId, byPerson = false): void {
    this.fresh(true);
    const kept = this.kept(session);
    const all = this.of(session);
    const joined = kept?.agent.in ?? all;
    // In the first only because its own was deleted: it stays there beside the one it joins.
    const next = all.includes(inbox) ? joined : [...joined, ...all.filter((one) => !joined.some((id) => this.from.stands(id) === one)), inbox];
    const last = byPerson && next.length > 1 ? inbox : kept?.agent.last;
    if (kept && this.agents.has(session) && next === joined && last === kept.agent.last) return;
    this.write(session, kept?.key, { in: [...next], ...(last ? { last } : {}) });
  }

  /** Refused for its last one: an agent is always in at least one. */
  leave(session: string, inbox: InboxBoxId): void {
    this.fresh(true);
    const all = this.of(session);
    if (!all.includes(inbox)) return;
    if (all.length === 1) throw new InboxError("agent_last_inbox", "An agent is always in at least one Inbox.", { field: "inbox" });
    const kept = this.kept(session);
    const left = (kept?.agent.in ?? all).filter((one) => this.from.stands(one) !== inbox);
    const last = kept?.agent.last;
    this.write(session, kept?.key, { in: left, ...(last && left.includes(last) ? { last } : {}) });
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

  private write(session: string, key: string | undefined, agent: Agent): void {
    const next = new Map(this.agents).set(key ?? session, agent);
    if (key !== undefined && key !== session) next.set(session, { as: key });
    this.file.write({ agents: Object.fromEntries(next) }, false);
    this.agents = next;
  }

  private fresh(now: boolean): void {
    if (this.file.reread(now)) this.agents = readAgents(this.file.value);
  }
}
