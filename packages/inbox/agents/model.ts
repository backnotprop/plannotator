/**
 * The sidebar's Agents section, in words and groups (approval "inbox-agents-section", APPROVED STATE 2026-11-09).
 * Pure: what each machine's group holds, each agent's name, the thread its row opens and the facts its hover card
 * says, from data the window already has (the list's `agents`, its rows and the linked machines). No read of its own.
 */
import type { GridAgentCloud } from '../../shared/inbox/grid';
import { isInboxCloudHost, isInboxCloudSession } from '@plannotator/core/inbox-cloud';
import { inboxAgentCloudProvider, inboxHostName, inboxRunsInWords, type InboxAgent, type InboxAgentsGroup, type InboxListRow, type InboxListSection, type InboxParticipant } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';
import { INBOX_OFF_LABEL } from '@plannotator/core/inbox-delivery-line';
import type { MachineView } from '../api';
import { awayLine, isAway, type MachinesModel } from '../machines';

export interface AgentEntry {
  agent: InboxAgent;
  /** The machine it runs on; null when no machine is linked (one flat list). */
  machine: string | null;
  /** Its name on the row (`agentRowName`). */
  name: string;
  /** The thread its row opens: its launch's, else its newest thread (one waiting on the person first). */
  thread: { id: string; subject: string } | null;
}

export interface AgentsGroup {
  /** The machine; null for the one flat list (no machine linked) and for the cloud agents' group. */
  machine: MachineView | null;
  /** The cloud agents' group: every machine's cloud agents, each entry keeping its own `machine`. */
  cloud?: true;
  agents: AgentEntry[];
}

/** A cloud agent (a Claude Code routine, a Grok Bot…): it runs in the cloud, paired to a machine's Inbox, not on it. */
export const isCloudAgent = (agent: Pick<InboxAgent, 'host' | 'session'>): boolean => isInboxCloudHost(agent.host) || isInboxCloudSession(agent.session);

/** The status order used by the Agents sidebar when "Show agent status" is on. */
export function sortAgentEntries(entries: readonly AgentEntry[], statusOn: boolean): AgentEntry[] {
  if (!statusOn) return [...entries];
  const rank = (entry: AgentEntry): number => {
    if (entry.agent.status_mark?.state === 'blocked') return 0;
    if (entry.agent.status_mark?.state === 'working') return 1;
    return 2;
  };
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index)
    .map(({ entry }) => entry);
}

/** An agent's host in words ("Claude Code"); "An agent" when nothing said. */
export const agentHostName = (host: string | null, runtime?: unknown): string => (host ? inboxHostName(host, runtime) : 'An agent');

const rowName = (row: InboxListRow) => (row.thread_name ?? row.subject ?? '').trim();

/** Whether a row is a thread of one of `sessions`: it wrote it, the person addressed it, or it took part. */
function rowOf(row: InboxListRow, sessions: readonly string[]): boolean {
  if (row.author.kind === 'agent' && !!row.author.session && sessions.includes(row.author.session)) return true;
  if (row.addressee && sessions.includes(row.addressee.session)) return true;
  return (row.participants ?? []).some((p) => sessions.includes(p.session));
}

/**
 * The thread an agent's row opens: its launch's thread; else, of the rows the window has (its machine's only), one
 * waiting on the person first, then the newest. Null when the window has none of its threads. Its threads are its
 * session's and those of the session ids its conversation had before (`continues`), but for the ones in `others`:
 * a session listed as an agent of its own keeps its threads.
 */
export function agentThread(agent: InboxAgent, machine: string | null, self: string | null, rows: readonly InboxListRow[], others?: ReadonlySet<string>): AgentEntry['thread'] {
  const mine = (row: InboxListRow) => (row.machine ?? self ?? null) === (machine ?? self ?? null);
  const sessions = agentSessions(agent, others);
  if (agent.launch) {
    const row = rows.find((r) => r.thread_id === agent.launch!.thread_id && mine(r));
    return { id: agent.launch.thread_id, subject: row ? rowName(row) : '' };
  }
  let best: InboxListRow | null = null;
  for (const row of rows) {
    if (!mine(row) || !rowOf(row, sessions)) continue;
    if (!best) best = row;
    else if (row.waiting_on_person !== best.waiting_on_person) best = row.waiting_on_person ? row : best;
    else if ((row.last_agent_at ?? row.last_at) > (best.last_agent_at ?? best.last_at)) best = row;
  }
  return best ? { id: best.thread_id, subject: rowName(best) } : null;
}

/** An agent's sessions: the one it runs as and those its conversation had before, but for the ones in `others` (listed as agents of their own). */
export function agentSessions(agent: InboxAgent, others?: ReadonlySet<string>): string[] {
  return [agent.session, ...(agent.continues ?? []).filter((old) => !others?.has(old))];
}

/**
 * A session's own name, one ladder on every device (owner, 2026-11-15): the name the person gave it in the Inbox
 * (put on as `label`, agentsList.ts), else the name given in its host (`label`: Claude Code's /rename or --name,
 * Pi's, OpenCode's), else the title its host generated (`title`). Null when it has none of them.
 */
export function agentOwnName(agent: InboxAgent): string | null {
  return agent.label?.trim() || agent.title?.trim() || null;
}

/**
 * Where an agent is named. `list`: the sidebar's Agents list (its rows, hover card and the list's agent filter),
 * where nothing else says which agent it is. `thread`: inside a thread (the reply picker and its pill, a thread's
 * sessions), where the thread's own name would only repeat the title the person is reading.
 */
export type AgentNameContext = 'list' | 'thread';

/**
 * An agent's name: its own name (`agentOwnName`), else in the `list` the name of the thread it got first (frozen:
 * never the newest or the waiting one) and then its project, else its agent's name. Never its session id.
 */
export function agentRowName(agent: InboxAgent, context: AgentNameContext = 'list'): string {
  const fallback = context === 'list' ? agent.first_thread?.name.trim() || agent.project?.name : null;
  return agentOwnName(agent) || fallback || agentHostName(agent.host, agent.runtime);
}

/**
 * The section's groups. No machine linked: one flat group of this Inbox's agents. Linked: one group per machine in
 * the machines' order (this one first), each with its agents, a machine with none keeping its label (it is the
 * machine's filter). An ended agent is not listed (the owner dropped "N ended today"); one that still waits on the
 * person is `waiting`, not ended, and stays.
 *
 * One conversation, one row: the Inbox lists a conversation that got a new session id once, unless the old id still
 * polls (`InboxAgent.continues`). Then both are listed, and when both open the same thread it is one conversation to
 * the person, so only the continuing one is drawn. Two agents that share a thread and do not continue one another
 * stay two rows.
 *
 * Cloud agents (`isCloudAgent`) run on no machine: they leave their machine's group for one group of their own, last,
 * there only while it has agents. Each keeps its `machine`, the Inbox it is paired to, which Stop, Rename and its
 * threads go through.
 */
export function agentsGroups(groups: readonly InboxAgentsGroup[] | null, machines: MachinesModel, rows: readonly InboxListRow[], statusOn = false): AgentsGroup[] {
  const cloud: AgentEntry[] = [];
  const local = sectionGroups(groups, machines).map(({ group, machine, view }) => {
    const shown = groupEntries(group, machine, machines.self, rows).shown;
    cloud.push(...shown.filter((entry) => isCloudAgent(entry.agent)));
    return { machine: view, agents: sortAgentEntries(shown.filter((entry) => !isCloudAgent(entry.agent)), statusOn) };
  });
  return cloud.length ? [...local, { machine: null, cloud: true, agents: sortAgentEntries(cloud, statusOn) }] : local;
}

/** Each group the section draws: one flat group of this Inbox's agents with no machine linked, else one per machine. */
function sectionGroups(groups: readonly InboxAgentsGroup[] | null, machines: MachinesModel): { group: InboxAgentsGroup | undefined; machine: string | null; view: MachineView | null }[] {
  const self = machines.self;
  if (machines.all.length === 0) return [{ group: groups?.find((g) => !g.machine || g.machine === self), machine: null, view: null }];
  return machines.all.map((view) => ({ group: groups?.find((g) => (g.machine ?? self) === view.id), machine: view.id, view }));
}

/**
 * Every agent the list names, the ended ones too, per group the section draws (`sectionGroups`): the list's Agents
 * view (agentsView/model.ts) groups threads under them. `machine` null: no machine linked.
 */
export function namedAgents(groups: readonly InboxAgentsGroup[] | null, machines: MachinesModel): { machine: string | null; view: MachineView | null; known: boolean; agents: readonly InboxAgent[] }[] {
  return sectionGroups(groups, machines).map(({ group, machine, view }) => ({ machine, view, known: group !== undefined, agents: group?.agents ?? [] }));
}

/** `entry` is the older session of `later`'s conversation and opens the same thread: one row, `later`'s. */
const drawnAs = (entry: AgentEntry, later: AgentEntry) =>
  later !== entry && !!entry.thread && later.thread?.id === entry.thread.id && (later.agent.continues ?? []).includes(entry.agent.session) && !(entry.agent.continues ?? []).includes(later.agent.session);

/** One machine's listed agents (`all`, the ended left out) and the rows drawn for them (`shown`, one per conversation). */
function groupEntries(group: InboxAgentsGroup | undefined, machine: string | null, self: string | null, rows: readonly InboxListRow[]): { all: AgentEntry[]; shown: AgentEntry[]; others: Set<string> } {
  const listed = (group?.agents ?? []).filter((agent) => agent.state !== 'ended');
  const others = new Set(listed.map((agent) => agent.session));
  const all = listed.map((agent) => {
    const thread = agentThread(agent, machine, self, rows, others);
    return { agent, machine, name: agentRowName(agent), thread };
  });
  return { all, shown: all.filter((entry) => !all.some((later) => drawnAs(entry, later))), others };
}

/**
 * The list's agent filter (a click on an agent in the sidebar, `#agent=<id>`): the threads its row stands for. Its
 * sessions (`agentSessions`: the one it runs as and the ones its conversation had before, but for one listed as an
 * agent of its own), and those of every older session drawn as this same row (`drawnAs`), on its machine; its
 * launch's thread too. `machine` undefined: an agent the list no longer names (ended, or a link from before), matched
 * by its id as a session on any machine.
 */
export interface AgentListFilter {
  id: string;
  /** Its row's name, the list's title while the filter is on. */
  name: string;
  machine?: string | null;
  sessions: readonly string[];
  /** Threads its launches opened (a launch's thread is its own before its agent writes there). */
  launches: readonly string[];
}

export function agentListFilter(id: string, groups: readonly InboxAgentsGroup[] | null, machines: MachinesModel, rows: readonly InboxListRow[]): AgentListFilter {
  const self = machines.self;
  for (const { group, machine } of sectionGroups(groups, machines)) {
    if (!group?.agents.some((agent) => agent.id === id)) {
      // Adoption can move an open filter's agent out of the forty, including a launch whose id differs from its session.
      const held = group?.past_cap?.find((agent) => agent.id === id);
      if (!held) continue;
      return { id, name: agentRowName(held), machine, sessions: agentSessions(held), launches: held.launch ? [held.launch.thread_id] : [] };
    }
    const { all, shown, others } = groupEntries(group, machine, self, rows);
    const entry = shown.find((e) => e.agent.id === id);
    if (!entry) {
      // Ended (not listed), or an older session drawn as another row: its own sessions.
      const agent = group.agents.find((a) => a.id === id)!;
      return { id, name: agentRowName(agent), machine, sessions: agentSessions(agent, others), launches: agent.launch ? [agent.launch.thread_id] : [] };
    }
    const one = [entry, ...all.filter((older) => drawnAs(older, entry))];
    return {
      id,
      name: entry.name,
      machine,
      sessions: [...new Set(one.flatMap((e) => agentSessions(e.agent, others)))],
      launches: one.flatMap((e) => (e.agent.launch ? [e.agent.launch.thread_id] : [])),
    };
  }
  return { id, name: agentHostName(null), sessions: [id], launches: [] };
}

/** Whether a list row is one of the filter's agent's threads (`rowOf`, as its row finds its thread). */
export function agentRowOf(row: InboxListRow, filter: AgentListFilter, self: string | null): boolean {
  if (filter.machine !== undefined && (row.machine ?? self ?? null) !== (filter.machine ?? self ?? null)) return false;
  return filter.launches.includes(row.thread_id) || rowOf(row, filter.sessions);
}

/** The list one agent's filter shows. The sections stay, empty ones included, as a machine's filter leaves them. */
export function filterAgentRows(sections: readonly InboxListSection[], filter: AgentListFilter | null, self: string | null): InboxListSection[] {
  if (!filter) return sections as InboxListSection[];
  return sections.map((section) => ({ ...section, threads: section.threads.filter((row) => agentRowOf(row, filter, self)) }));
}

/** What a Rex pane blocked on the person waits for (OSC 7501's `kind`), after "waiting on you in Rex". */
export const REX_WAITING_WORDS: Record<'permission' | 'question' | 'auth' | 'other', string> = {
  permission: ': a permission prompt',
  question: ': a question',
  auth: ': a sign-in',
  other: '',
};

/** Its Rex pane's word, where the Inbox had none of its own (the server folded it into `state`); null otherwise. */
function rexStateWords(agent: InboxAgent): string | null {
  const rex = agent.rex_status;
  if (agent.state === 'waiting' && agent.waiting === 0 && rex?.state === 'blocked') return `Waiting on you in Rex${REX_WAITING_WORDS[rex.kind ?? 'other']}`;
  if (agent.state === 'idle' && rex?.state === 'done') return 'Done';
  if (agent.state === 'idle' && rex?.state === 'error') return 'Stopped on an error';
  return null;
}

/**
 * A live agent whose host reports nothing about its turns (`turns_unknown`: Codex, Qwen Code, T3 Code, Antigravity, an
 * MCP-only agent): the card says so instead of "Idle", which the Inbox cannot know.
 */
export const TURNS_UNKNOWN_WORDS = "Doesn't say when it's working";

/** What an agent's tooltip says, line by line (agents/AgentTip.tsx); a fact the window does not have is left out. */
export interface AgentFacts {
  title: string;
  /** What it is: "Claude Code · Opus 5.5 · high"; null when the title says all of it. */
  kind: string | null;
  /** "billing-svc · Studio" */
  where: string | null;
  /** What it runs in: "In a terminal (Ghostty)", "Rex · Release / checks", "Started from the Inbox". */
  runs: string | null;
  /** Null: nothing really known of what it is doing. */
  state: string | null;
  /** Its turn may say more than `state` does (agents/activity.ts): a turn runs, or its host reports none. */
  turn?: 'working' | 'unknown';
}

/** The sidebar's card: every agent there has a state in words, and the rows only a list of agents needs. */
export interface AgentCardFacts extends AgentFacts {
  state: string;
  rows: [string, string][];
}

const joined = (...parts: (string | null | undefined)[]): string | null => parts.filter(Boolean).join(' · ') || null;

export function modelName(id: string): string {
  const parts = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d))?(?:-\d{8})?$/.exec(id);
  if (!parts) return id;
  const family = parts[1]!.charAt(0).toUpperCase() + parts[1]!.slice(1);
  return `${family} ${parts[2]}${parts[3] ? `.${parts[3]}` : ''}`;
}

/**
 * The model a live agent runs on now, in the hover card's words (`modelName`), or null: its poll's (Claude Code), else
 * the one the Inbox started it on in T3 Code or Orca (`launch.inner`). An ended agent's is not known.
 */
export function sessionModel(agent: Pick<InboxAgent, 'live' | 'model' | 'launch'> | null | undefined): string | null {
  if (!agent?.live) return null;
  const id = agent.model ?? agent.launch?.inner?.model ?? null;
  return id ? modelName(id) : null;
}

/** What a live agent runs in, in words; null when nothing says. `host`: its kind's words, not said twice. */
function agentRunsWords(agent: InboxAgent, host: string): string | null {
  if (!agent.live) return null;
  const cloud = agentCloudOf(agent);
  if (cloud) return cloud === 'cloud' ? 'In the cloud' : CLOUD_WORDS[cloud];
  if (agent.place?.line) return agent.place.line;
  if (agent.in_t3) return null;
  const { launch } = agent;
  const runs = agent.runs_in ?? (launch?.t3 ? { in: 't3' as const } : launch?.orca ? { in: 'orca' as const } : launch?.rex ? { in: 'rex' as const } : null);
  if (runs && runs.in !== 'background') return host.startsWith(inboxRunsInWords(runs)) ? null : `In ${inboxRunsInWords(runs)}`;
  if (launch && !launch.adopted) return 'Started from the Inbox';
  return runs ? `In ${inboxRunsInWords(runs)}` : null;
}

const CLOUD_WORDS = { boat: 'On boat', conductor: 'On Conductor' } as const;

/** `marked`: what its status mark says, where its state does not (AgentTip.tsx `markWords`). */
export function agentFacts(entry: Pick<AgentEntry, 'agent' | 'name'>, machine: MachineView | null, now: Date = new Date(), marked: string | null = null): AgentFacts {
  const { agent } = entry;
  // An agent T3 Code or Orca runs: the app, then the agent and model it runs on ("T3 Code · Codex · gpt-5.5"). T3 says it
  // for any thread of its own (`in_t3`); a launch before that, whose host is still the person's agent, by its `inner`.
  const inner = agent.launch?.inner;
  const hostName = agentHostName(agent.host, agent.runtime);
  const inApp = agent.in_t3?.name ?? inner?.agent ?? null;
  const host = agent.in_t3 || (inApp && agent.launch?.t3) ? 'T3 Code' : inApp && agent.launch?.orca ? 'Orca' : hostName;
  const runs = agent.live ? (agent.model ?? inner?.model) : null;
  const model = runs ? joined(modelName(runs), agent.effort) : null;
  const said = (machine && isAway(machine) ? awayLine(machine, now) : null) ?? rexStateWords(agent);
  const off = agent.live && agent.inbox_off;
  const plain = agent.live && !said && !marked && !off;
  const state =
    said ??
    (agent.state === 'waiting'
      ? agent.waiting > 1
        ? `${agent.waiting} threads waiting on you`
        : (marked ?? 'Waiting on you')
      : (marked ?? (agent.state === 'working' ? 'Working' : agent.state === 'idle' ? (agent.turns_unknown ? null : 'Idle') : 'Ended')));
  return {
    title: entry.name,
    kind: joined(host === entry.name ? null : host, inApp === entry.name ? null : inApp, model),
    // A cloud agent does not run on the machine it is paired to: no machine name.
    where: joined(agent.project?.name === entry.name ? null : agent.project?.name, isCloudAgent(agent) ? null : machine?.name),
    runs: agentRunsWords(agent, host),
    state: joined(state, off ? INBOX_OFF_LABEL : null),
    ...(plain && agent.state === 'working' ? { turn: 'working' as const } : plain && agent.state === 'idle' && agent.turns_unknown ? { turn: 'unknown' as const } : {}),
  };
}

/** How full its context window is, for an agent whose host says. */
export const contextRow = (agent: InboxAgent): [string, string][] => (agent.live && typeof agent.context === 'number' ? [['Context', `${agent.context}% used`]] : []);

/** The sidebar's card: the same lines, then when it started, was last heard, its context and its thread. */
export function agentCardFacts(entry: AgentEntry, machine: MachineView | null, now: Date = new Date(), marked: string | null = null): AgentCardFacts {
  const { agent } = entry;
  const facts = agentFacts(entry, machine, now, marked);
  const rows: [string, string][] = [];
  if (agent.started_at) rows.push(['Started', agent.launch ? `From the Inbox, ${whenTime(agent.started_at, now)}` : whenTime(agent.started_at, now)]);
  else if (agent.launch) rows.push(['Started', 'From the Inbox']);
  if (agent.last_seen_at) rows.push(['Last heard', whenTime(agent.last_seen_at, now)]);
  rows.push(...contextRow(agent));
  if (entry.thread?.subject && entry.thread.subject !== entry.name) rows.push(['Thread', entry.thread.subject]);
  const unknown = agent.turns_unknown && agent.state === 'idle' && !marked && !(machine && isAway(machine));
  return { ...facts, runs: facts.runs === 'Started from the Inbox' ? null : facts.runs, state: (unknown ? joined(TURNS_UNKNOWN_WORDS, facts.state) : facts.state) ?? TURNS_UNKNOWN_WORDS, rows };
}

/** An agent the list no longer names, from what the thread kept of it. `ended`: the list names every agent there is, and not it. */
export function keptAgentFacts(kept: { host: string | null; name: string | null; project: string | null; machine: string | null; ended: boolean }): AgentFacts {
  const host = agentHostName(kept.host);
  const title = kept.name?.trim() || host;
  return { title, kind: kept.host && title !== host ? host : null, where: joined(kept.project === title ? null : kept.project, kept.machine), runs: null, state: kept.ended ? 'Ended' : null };
}

const listedCache = new WeakMap<readonly InboxAgentsGroup[], ReadonlyMap<string, { agent: InboxAgent; machine: string | null }>>();

/** The listed agent an icon stands for, by any id it has: its own, its session, one it continues, its launch's placeholder. */
export function listedAgent(groups: readonly InboxAgentsGroup[] | null, id: string | null): { agent: InboxAgent; machine: string | null } | null {
  if (!groups || !id) return null;
  let byId = listedCache.get(groups) as Map<string, { agent: InboxAgent; machine: string | null }> | undefined;
  if (!byId) {
    byId = new Map();
    const all = groups.flatMap((group) => group.agents.map((agent) => ({ agent, machine: group.machine ?? null })));
    for (const found of all) for (const own of [found.agent.session, found.agent.id]) if (!byId.get(own)?.agent.live) byId.set(own, found);
    for (const found of all) for (const old of [...(found.agent.continues ?? []), ...(found.agent.launch ? [`launch:${found.agent.launch.id}`] : [])]) if (!byId.has(old)) byId.set(old, found);
    listedCache.set(groups, byId);
  }
  return byId.get(id) ?? null;
}

/** Every agent there is, is in the list: no group cut at its cap, and one for each machine. Then one it lacks has ended. */
export function listsEveryAgent(groups: readonly InboxAgentsGroup[] | null, machines: MachinesModel): boolean {
  return !!groups && groups.length > 0 && groups.length >= machines.all.length && machines.away.size === 0 && groups.every((group) => group.agents.length >= group.total);
}

/** What a session's line says it is doing: nothing for a live agent whose host reports no turns (never "idle"). */
export function agentSessionState(agent: InboxAgent): InboxAgent['state'] | null {
  return agent.turns_unknown && agent.state === 'idle' ? null : agent.state;
}

/**
 * One session of a thread as its header and its message lines name it (issue #3108). Found through the sidebar's
 * groups, so a conversation drawn as one row there is one session here. Two unnamed sessions of one agent both read
 * as the agent ("Claude Code"); the header's "2 sessions" says there are two. Their messages are named as the reply's
 * "to" list names them ("Claude Code 2"; thread/authorNames.tsx).
 */
export interface ThreadSession {
  /** Its first session id in the thread: the id its face is found by. */
  session: string;
  /** Every session id of the thread that is this one agent (a conversation that went on under a new id). */
  sessions: string[];
  host: string | null;
  /** The machine whose agents name it (the list's `machine` on a merged Inbox); null on an Inbox that is not merging. */
  machine: string | null;
  /** The listed agent's id (the list's agent filter, `#agent=<id>`); null when the list does not name it. */
  agentId: string | null;
  name: string;
  /** What it is doing, from the list's agents; null when the Inbox lists no agents for its machine. */
  state: InboxAgent['state'] | null;
  /** `name` when it is the session's own (its title, the person's name for it), else null. */
  own?: string | null;
  /** What it runs on now, in the hover card's words ("Opus 5"; `sessionModel`), else null. */
  model?: string | null;
}

/**
 * A thread's sessions, first to join first, one per agent. `machine`: the thread's machine (null: this one).
 * `labels`: the sessions' labels (sessionLabels.ts), for a session the list no longer names. A session the list does
 * not name, on a machine whose agents it does list, is not running: `ended`.
 */
export function threadSessions(
  participants: readonly InboxParticipant[],
  groups: readonly InboxAgentsGroup[] | null,
  machines: MachinesModel,
  rows: readonly InboxListRow[],
  machine: string | null,
  labels: Readonly<Record<string, string>> = {},
): ThreadSession[] {
  const { group, found } = threadAgents(participants, groups, machines, rows, machine);
  const out: ThreadSession[] = [];
  for (const { participant: p, agent } of found) {
    // Only a name the session has itself (`agentOwnName`, else the labels' same ladder), else its agent. Never the
    // sidebar's fallbacks (a thread's name, a project), which inside a thread read as the thread's own title.
    const own = Object.hasOwn(labels, p.session) ? labels[p.session]?.trim() : '';
    const name = (agent && agentOwnName(agent)) || own || p.name || agentHostName(p.host, agent?.runtime);
    const same = agent ? out.find((s) => s.agentId === agent.id) : undefined;
    if (same) {
      if (!same.sessions.includes(p.session)) same.sessions.push(p.session);
      continue;
    }
    out.push({ session: p.session, sessions: [p.session], host: p.host, machine: group?.machine ?? null, agentId: agent?.id ?? null, name, own: (agent && agentOwnName(agent)) || own || null, state: agent ? agentSessionState(agent) : group ? 'ended' : null, model: sessionModel(agent) });
  }
  return out;
}

/**
 * A thread's participants, each with the listed agent it is (null: the list does not name it), found as the sidebar
 * finds them: on the thread's machine (`machine`, null: this one), a conversation that went on under a new id as the
 * row it is drawn as. `group`: the agents of the thread's machine, undefined when the Inbox lists none for it.
 * `threadSessions` and `threadContext` both match through here, so the rules exist once.
 */
function threadAgents(
  participants: readonly InboxParticipant[],
  groups: readonly InboxAgentsGroup[] | null,
  machines: MachinesModel,
  rows: readonly InboxListRow[],
  machine: string | null,
): { group: InboxAgentsGroup | undefined; found: { participant: InboxParticipant; agent: InboxAgent | null }[] } {
  const self = machines.self;
  const target = machine ?? self;
  const located = sectionGroups(groups, machines).find((g) => g.machine === null || g.machine === target);
  const group = located?.group;
  const { all, shown, others } = groupEntries(group, located?.machine ?? null, self, rows);
  const found = participants.map((participant) => {
    const listed = all.find((e) => agentSessions(e.agent, others).includes(participant.session));
    if (listed) {
      // An older session drawn as a later row is that row here too.
      const entry = shown.includes(listed) ? listed : (shown.find((later) => drawnAs(listed, later)) ?? listed);
      return { participant, agent: entry.agent };
    }
    return { participant, agent: group?.agents.find((a) => a.session === participant.session || (a.continues ?? []).includes(participant.session)) ?? null };
  });
  return { group, found };
}

/** One live agent of a thread and how full its context window is (0–100), for the meter in the thread's bar. */
export interface ThreadContext {
  /** Its first session id in the thread. */
  session: string;
  name: string;
  context: number;
}

/**
 * The thread's live agents that report how full their context window is (`InboxAgent.context`), one per agent, in the
 * order they joined, found as `threadSessions` finds them. An ended agent, or one that reports no figure (an older
 * engine, an older linked Inbox, before its first answer), is left out.
 */
export function threadContext(
  participants: readonly InboxParticipant[],
  groups: readonly InboxAgentsGroup[] | null,
  machines: MachinesModel,
  rows: readonly InboxListRow[],
  machine: string | null,
): ThreadContext[] {
  const out: ThreadContext[] = [];
  const seen = new Set<string>();
  for (const { participant, agent } of threadAgents(participants, groups, machines, rows, machine).found) {
    if (!agent || seen.has(agent.id)) continue;
    seen.add(agent.id);
    if (!agent.live || agent.state === 'ended' || typeof agent.context !== 'number' || !Number.isFinite(agent.context)) continue;
    const name = agentOwnName(agent) || participant.name || agentHostName(participant.host, agent.runtime);
    out.push({ session: participant.session, name, context: Math.max(0, Math.min(100, Math.round(agent.context))) });
  }
  return out;
}

/** Whether a live agent of the thread may still report its figure (Claude Code, before its first answer): the bar keeps the meter's room for it. */
export function awaitsThreadContext(...of: Parameters<typeof threadContext>): boolean {
  return threadAgents(...of).found.some(({ agent }) => !!agent?.live && agent.state !== 'ended' && agent.host === 'claude-code');
}

/** The meter's color: muted below 70%, amber from 70% to 89%, red from 90%. */
export function contextLevel(context: number): 'low' | 'high' | 'full' {
  return context >= 90 ? 'full' : context >= 70 ? 'high' : 'low';
}

/**
 * Where an agent runs when on no computer of the person's: the service it moved to (until a move lands it is still
 * here, and on its way back still there), or `cloud` for a cloud agent (`isCloudAgent`). Null: on its computer.
 */
export function agentCloudOf(agent: Pick<InboxAgent, 'host' | 'session' | 'moved' | 'boat'>): GridAgentCloud | null {
  return inboxAgentCloudProvider(agent) ?? (isCloudAgent(agent) ? 'cloud' : null);
}
