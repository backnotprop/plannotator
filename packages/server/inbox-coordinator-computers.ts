/**
 * The computers and who works on them (`plannotator inbox machines`; docs/agent-guides/inbox-coordinator.md). The
 * person, 2026-12-15: "coordinators need to be aware of other coordinators and all agents running across the machine,
 * just to help balance compute".
 *
 * Each computer is read by its own Inbox, when asked and never on a timer: a linked one through `op: "command"` of the
 * linked door (inbox-coordinator-linked.ts), so its figures and its agents are its own word. Reads only; nothing
 * refuses or waits over what it says.
 */
import type { InboxAgent, InboxRunsIn } from "@plannotator/core/inbox-types";
import { isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { computerAgentList, type ComputerCoordinator, type ComputerNow } from "@plannotator/shared/inbox/coordinator-computers";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { computerAgents, type ComputerLoad } from "@plannotator/shared/inbox/coordinator-usage";
import { shellQuoted } from "@plannotator/shared/inbox/thread-agents";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** How long one linked computer may take. Past it, it reads as away. */
const COMPUTER_WAIT_MS = 6_000;

export interface CoordinatorComputersDeps {
  /** This computer first, then each linked one. */
  machines: () => { id: string; name: string }[];
  load: () => Promise<ComputerLoad>;
  agents: () => readonly InboxAgent[];
  runsIn: () => (session: string, host: string | null) => InboxRunsIn | null;
  /** This computer's coordinators; none while the switch is off. */
  coordinators: () => readonly InboxCoordinator[];
  nameOf: (c: InboxCoordinator) => string | null;
  /** A live coordinator's chat agent, and the agents of its threads that run now, linked ones too. */
  team: (c: InboxCoordinator) => Pick<ComputerCoordinator, "host" | "doing" | "agents">;
  /** When the person wrote the oldest of their messages that still wait for `session` in this coordinator's chat. */
  personWaits?: (c: InboxCoordinator, session: string) => string | null;
  /** The agent of a thread on this computer. */
  threadSession: (threadId: string) => string | null;
  /** The linked computers' coordinators, as each last said them. */
  far: () => Promise<readonly { machine: { id: string }; coordinators: readonly InboxCoordinator[] }[]>;
  ask: (machine: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  waitMs?: number;
}

export function createCoordinatorComputers(deps: CoordinatorComputersDeps) {
  const blank = (m: { id: string; name: string }, unread: ComputerNow["unread"]): ComputerNow => ({ id: m.id, name: m.name, unread, load: null, agents: null, coordinators: [] });

  /** This computer. `listed`: with its agents. `asker`: the session that asks, when it is one of this computer's. */
  const here = async (listed: boolean, asker: string | null = null): Promise<ComputerNow> => {
    const self = deps.machines()[0]!;
    const [load, far] = await Promise.all([deps.load().catch(() => null), deps.far().catch(() => [])]);
    const own = deps.coordinators().filter(isLiveCoordinator);
    const named = (c: InboxCoordinator) => deps.nameOf(c) ?? "Coordinator";
    // Which coordinator each agent here is, or works for. A coordinator's own chat wins over a thread it also runs.
    const of = new Map<string, string>();
    const put = (thread: string, name: string) => {
      const session = deps.threadSession(thread);
      if (session) of.set(session, name);
    };
    for (const { coordinators } of far) for (const c of coordinators) for (const m of c.managed) if (m.machine === self.id && isLiveEntry(m)) put(m.thread_id, named(c));
    for (const c of own) for (const m of c.managed) if (!m.machine && isLiveEntry(m)) put(m.thread_id, named(c));
    for (const c of own) put(c.thread_id, named(c));
    const agents = deps.agents();
    const list = computerAgentList(agents, of, deps.runsIn());
    return {
      id: self.id,
      name: self.name,
      load,
      agents: { ...computerAgents(agents), no_coordinator: list.filter((a) => a.coordinator === null).length },
      coordinators: own.map((c) => {
        const session = deps.threadSession(c.thread_id);
        const waits = session ? deps.personWaits?.(c, session) : null;
        return { id: c.id, name: named(c), ...deps.team(c), ...(asker && session === asker ? { you: true as const } : {}), ...(waits ? { person_waits_since: waits } : {}), summary: c.summary ?? null };
      }),
      ...(listed ? { agent_list: list } : {}),
    };
  };

  const there = async (m: { id: string; name: string }, listed: boolean): Promise<ComputerNow> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, refuse) => (timer = setTimeout(() => refuse(new InboxError("machine_offline", `${m.name} did not answer in time.`)), deps.waitMs ?? COMPUTER_WAIT_MS)));
    try {
      const said = await Promise.race([deps.ask(m.id, { op: "command", ask: { verb: "machines", ...(listed ? { all: true } : {}) } }), late]);
      const one = (said.json as { machines?: ComputerNow[] } | undefined)?.machines?.[0];
      return one && Array.isArray(one.coordinators) ? { ...one, id: m.id, name: m.name } : blank(m, "needs_update");
    } catch (error) {
      return blank(m, error instanceof InboxError && error.code === "machine_needs_update" ? "needs_update" : "away");
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    here,
    /** Every linked computer, without this one. */
    linked: () => Promise.all(deps.machines().slice(1).map((m) => there(m, false))),
    async all(asker: string | null): Promise<ComputerNow[]> {
      const [first, ...rest] = deps.machines();
      return first ? Promise.all([here(false, asker), ...rest.map((m) => there(m, false))]) : [];
    },
    /** One computer by name or id, with its agents. */
    async one(named: string, asker: string | null): Promise<ComputerNow> {
      const all = deps.machines();
      const wanted = named.trim();
      const found = all.filter((m) => m.id === wanted || m.name.toLowerCase() === wanted.toLowerCase());
      if (found.length > 1) throw new InboxError("ambiguous", `More than one computer is named ${shellQuoted(wanted)}. Give its id: ${found.map((m) => m.id).join(", ")}.`);
      if (!found[0]) throw new InboxError("computer_not_found", `No computer is ${shellQuoted(wanted)}. There ${all.length === 1 ? "is" : "are"}: ${all.map((m) => shellQuoted(m.name)).join(", ")}.`);
      return found[0] === all[0] ? here(true, asker) : there(found[0], true);
    },
  };
}
