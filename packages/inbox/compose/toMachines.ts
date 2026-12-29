/**
 * To's machine switch (approval "inbox-launcher-machine-switch"): the pure rules ToPicker and PhoneToSheet share.
 * To opens on one machine at a time. Agents and its count leave coordinator workers for search.
 * Typing searches all machines. The Board's New card still lists every session.
 */
import type { InboxComposeLaunch, InboxComposeSession } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';
import { CLAUDE_CLOUD_WORDS, claudeCloudRows, type ClaudeCloudOn } from './claudeCloud';
import { cloudAt, type CloudAt } from './cloudRepos';
import { defaultStartProject, filterGroups, pickerRows, type ComposeGroup, type ComposeStart, type MachineLaunchProject, type PickerRow } from './model';

/** This computer's key in the switch (a linked machine's is its id). */
export const HERE = 'here';

export interface ToMachine {
  /** `HERE`, or the linked machine's id. */
  key: string;
  /** The linked machine's id; null for this computer. */
  machine: string | null;
  name: string;
  self: boolean;
  asleep: boolean;
  /** When it fell asleep (ISO), for "asleep since 9:10 AM". */
  since: string | null;
  /** Its home folder, for `~/…` paths. */
  home: string | null;
  /** Its live sessions, in the picker's order. */
  groups: readonly ComposeGroup[];
  /** What can start there; a linked machine's projects carry `machine` and `machine_name`. Null: nothing starts there from here. */
  launch: { agents: InboxComposeLaunch['agents']; projects: readonly MachineLaunchProject[] } | null;
  /** Why nothing starts there, in the folder menu's words ("Starting agents is off on Atlas"). */
  notice: string | null;
  /** The project to start in there (a Board card's), when it is not the one this window looks at. */
  current?: { id: string | null; root: string | null } | null;
  /** New thread only: what it can start on claude.ai (useClaudeCloud.tsx), a row after Claude Code's. Absent or null: none. */
  cloud?: ClaudeCloudOn | null;
}

export type ToItem =
  | { type: 'cap'; key: string; words: string }
  | { type: 'head'; key: string; machine: ToMachine }
  | { type: 'session'; key: string; row: PickerRow; machine: ToMachine }
  /** `off`: it can't start, in these words. `another`: one of its kind is picked already (`withPickedStarts`). */
  | { type: 'start'; key: string; start: ComposeStart; machine: ToMachine; off?: string; another?: true }
  | { type: 'missing'; key: string; agent: string; name: string; machine: ToMachine }
  | { type: 'notice'; key: string; words: string };

/** A machine whose running agents can be picked now (an asleep one's are shown, never picked). */
export const agentsPickable = (machine: ToMachine): boolean => !machine.asleep;

/** The items ↓ ↑ and Enter walk: a running agent that can take a message now, a start row. */
export const pickable = (item: ToItem): boolean => (item.type === 'session' && agentsPickable(item.machine)) || (item.type === 'start' && item.off === undefined);

/** Whether a row is the one To names: a session by its id; a start row by its key, or (browsing) by its machine and agent, whatever folder To moved it to. */
export function toItemOn(item: ToItem, selected: string | null, typing: boolean): boolean {
  if (!selected) return false;
  if (item.type === 'session') return item.key === selected;
  if (item.type !== 'start') return false;
  return item.key === selected || (!typing && selected.startsWith(toStartKey(item.machine.machine, toStartAgent(item.start), '')));
}

const listed = (session: InboxComposeSession) => !session.coordinator_started;

export function liveCount(m: ToMachine): number {
  let count = 0;
  for (const group of m.groups) for (const session of group.sessions) if (listed(session)) count++;
  return count;
}

/** A start row's key: the machine, the agent and the project, so a search's rows for two projects stay apart. */
export const toStartKey = (machine: string | null, agent: string, project: string): string => `start:${machine ?? HERE}:${agent}:${project}`;

/** The agent's part of that key: a Claude cloud session is apart from Claude Code, and from another pairing's. */
export const toStartAgent = (start: Pick<ComposeStart, 'agent' | 'cloud'>): string => (start.cloud ? `${start.agent}@${start.cloud.pairing ?? ''}` : start.agent);

/** "Atlas asleep since 9:10 AM" and the "N more" list's "asleep since 9:10 AM". */
export const asleepSince = (m: Pick<ToMachine, 'since'>): string => (m.since ? `asleep since ${whenTime(m.since)}` : 'asleep');

/** New thread's other new agents (swarm/useSwarmPicks.tsx): which one of its kind a start is, on its row's key. */
export const nthStartKey = (key: string, nth: number): string => (nth > 1 ? `${key}#${nth}` : key);

/** Add an agent's list: a start row for each new agent picked already, and one more of its kind to pick. */
export function withPickedStarts(items: readonly ToItem[], picked: ReadonlySet<string>): ToItem[] {
  return items.flatMap((item) => {
    if (item.type !== 'start') return [item];
    const out: ToItem[] = [item];
    for (let n = 1; picked.has(nthStartKey(item.key, n)); n++) {
      const key = nthStartKey(item.key, n + 1);
      out.push({ ...item, key, ...(picked.has(key) ? {} : { another: true as const }) });
    }
    return out;
  });
}

/** What the "N more" list says under a machine's name. */
export function machineSub(m: ToMachine): string {
  if (m.asleep) return asleepSince(m);
  const n = liveCount(m);
  return n ? `${n} running` : 'Nothing running';
}

/** Every agent kind any machine can start, first seen first: a machine without one shows it as "Not on <machine>". */
export function toKinds(machines: readonly ToMachine[]): { agent: string; name: string }[] {
  const out: { agent: string; name: string }[] = [];
  for (const m of machines) for (const a of m.launch?.agents ?? []) if (!out.some((k) => k.agent === a.agent)) out.push({ agent: a.agent, name: a.name });
  return out;
}

/** The machine To opens on: the one the current pick is on, else this computer. */
export function openingMachine(machines: readonly ToMachine[], pickedOn: string | null): string {
  return machines.find((m) => m.key === pickedOn)?.key ?? machines[0]?.key ?? HERE;
}

const startsIn = (m: ToMachine, current: ToMachine['current']) => (m.current !== undefined ? m.current : m.self ? current : null) ?? null;

const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

function startRow(m: ToMachine, agent: { agent: string; name: string }, project: MachineLaunchProject): ToItem {
  return { type: 'start', key: toStartKey(m.machine, agent.agent, project.id), start: { agent: agent.agent as ComposeStart['agent'], name: agent.name, project }, machine: m };
}

/** Claude Code's rows on claude.ai, in one repository: the project's own, else the computer's first. */
function cloudRows(m: ToMachine, agent: string, project: MachineLaunchProject, asked?: CloudAt): ToItem[] {
  if (agent !== 'claude-code' || !m.cloud) return [];
  const repos = m.cloud.repos ?? [];
  const at = asked ?? cloudAt(repos, project.id) ?? (repos[0] ? { repo: repos[0], checkout: repos[0].checkouts[0]! } : null);
  const inProject = (at && m.launch?.projects.find((p) => p.id === at.checkout.project_id)) || project;
  const off = m.cloud.note ?? (at ? undefined : 'Needs a git repository');
  return claudeCloudRows(m.cloud).map(({ name, pairing }) => {
    const start: ComposeStart = { agent, name, project: inProject, cloud: { pairing, ...(at?.checkout.folder ? { checkout: at.checkout.folder } : {}), at } };
    return { type: 'start', key: toStartKey(m.machine, toStartAgent(start), inProject.id), start, machine: m, ...(off === undefined ? {} : { off }) };
  });
}

/** One machine's start rows, browsing: each kind in the machine's default project, a kind it lacks as "Not on <machine>". */
function startRows(m: ToMachine, kinds: readonly { agent: string; name: string }[], current: { id: string | null; root: string | null } | null): ToItem[] {
  const launch = m.launch;
  if (!launch || launch.agents.length === 0) return [];
  // A linked machine's projects are its own: the project this window looks at is never one of them.
  const project = defaultStartProject(launch as InboxComposeLaunch, startsIn(m, current)) as MachineLaunchProject | null;
  if (!project) return [];
  return kinds.flatMap((k): ToItem[] =>
    launch.agents.some((a) => a.agent === k.agent) ? [startRow(m, k, project), ...cloudRows(m, k.agent, project)] : [{ type: 'missing', key: `missing:${m.key}:${k.agent}`, agent: k.agent, name: k.name, machine: m }],
  );
}

/**
 * One machine's start rows that match the typed words: a word naming the agent (or the machine, or "start new") offers
 * its default project; other words pick each project whose name or folder they match ("tidepool": every kind in tidepool).
 */
function startHits(m: ToMachine, kinds: readonly { agent: string; name: string }[], typed: string[], many: boolean, current: { id: string | null; root: string | null } | null): ToItem[] {
  const launch = m.launch;
  if (!launch || launch.agents.length === 0) return [];
  const hit = (...parts: string[]) => {
    const hay = parts.join(' ').toLowerCase();
    return typed.every((w) => hay.includes(w));
  };
  const machineWords = many ? m.name : '';
  const fallback = defaultStartProject(launch as InboxComposeLaunch, startsIn(m, current)) as MachineLaunchProject | null;
  const out: ToItem[] = [];
  for (const k of kinds) {
    if (!launch.agents.some((a) => a.agent === k.agent)) {
      if (many && hit(k.name, machineWords)) out.push({ type: 'missing', key: `missing:${m.key}:${k.agent}`, agent: k.agent, name: k.name, machine: m });
      continue;
    }
    if (fallback && hit(k.name, machineWords, 'start new')) out.push(startRow(m, k, fallback));
    else for (const p of launch.projects) if (hit(k.name, machineWords, p.name, p.root, 'start new')) out.push(startRow(m, k, p));
    if (k.agent !== 'claude-code' || !m.cloud) continue;
    const name = [...claudeCloudRows(m.cloud).map((row) => row.name), CLAUDE_CLOUD_WORDS].join(' ');
    if (fallback && hit(name, machineWords, 'start new')) out.push(...cloudRows(m, k.agent, fallback));
    else for (const repo of m.cloud.repos ?? []) if (fallback && hit(name, machineWords, repo.repo, 'start new')) out.push(...cloudRows(m, k.agent, fallback, { repo, checkout: repo.checkouts[0]! }));
  }
  return out;
}

/** Whether a machine has a "Start new" part: something starts there, or a line says why nothing does. */
const startsThere = (m: ToMachine) => (!!m.launch && m.launch.agents.length > 0) || !!m.notice;

/** The list comes in parts ("Agents", "Start new"): there is a switch, or something to start. Otherwise the plain list of sessions. */
export const inParts = (machines: readonly ToMachine[]): boolean => machines.length > 1 || machines.some(startsThere);

/**
 * The list under the switch. Browsing: the chosen machine alone. Typing: every machine with a match, each under its
 * name when there are several. Empty while typing: nothing matches (the picker says so).
 */
export function toItems(input: {
  machines: readonly ToMachine[];
  chosen: string;
  query: string;
  includeWorkers?: boolean;
  current: { id: string | null; root: string | null } | null;
}): ToItem[] {
  const { machines, query, current } = input;
  const many = machines.length > 1;
  const parts = inParts(machines);
  const kinds = toKinds(machines);
  const typed = words(query);
  if (typed.length > 0) {
    const out: ToItem[] = [];
    for (const m of machines) {
      const shown = filterGroups(m.groups, query, many ? m.name : '');
      const rows = pickerRows(shown, m.groups);
      const starts = startHits(m, kinds, typed, many, current);
      if (rows.length === 0 && starts.length === 0) continue;
      if (many) out.push({ type: 'head', key: `head:${m.key}`, machine: m });
      if (rows.length) {
        if (parts) out.push({ type: 'cap', key: `cap:run:${m.key}`, words: 'Agents' });
        for (const row of rows) out.push({ type: 'session', key: row.target.session, row, machine: m });
      }
      if (starts.length) {
        out.push({ type: 'cap', key: `cap:start:${m.key}`, words: 'Start new' });
        out.push(...starts);
      }
    }
    return out;
  }
  const m = machines.find((x) => x.key === input.chosen) ?? machines[0];
  if (!m) return [];
  const groups = input.includeWorkers ? m.groups : m.groups.map((g) => ({ ...g, sessions: g.sessions.filter(listed) }));
  const rows = pickerRows(groups);
  // Sessions only, one machine (the Board's New card, or starting agents off): the plain list, as it always was.
  if (!parts) return rows.map((row) => ({ type: 'session' as const, key: row.target.session, row, machine: m }));
  const out: ToItem[] = [];
  if (m.asleep) out.push({ type: 'cap', key: `cap:asleep:${m.key}`, words: `${m.name} ${asleepSince(m)}` });
  else if (rows.length === 0) out.push({ type: 'cap', key: `cap:none:${m.key}`, words: 'Nothing running' });
  if (rows.length) {
    out.push({ type: 'cap', key: `cap:run:${m.key}`, words: 'Agents' });
    for (const row of rows) out.push({ type: 'session', key: row.target.session, row, machine: m });
  }
  if (startsThere(m)) {
    out.push({ type: 'cap', key: `cap:start:${m.key}`, words: 'Start new' });
    if (m.notice) out.push({ type: 'notice', key: `notice:${m.key}`, words: m.notice });
    else out.push(...startRows(m, kinds, current));
  }
  return out;
}

/** Below this a machine's button is too narrow to read: the switch keeps fewer and puts the rest under "N more". */
export const SWITCH_MIN_BUTTON = 150;

/**
 * Which machines keep their own button on a computer, from the buttons' natural widths and the room the switch has.
 * All of them when they fit as they are; all of them squeezed to equal widths while each keeps `SWITCH_MIN_BUTTON`;
 * else as many as keep it, beside "N more", always this computer (the first) and the chosen one.
 */
export function fitMachineSwitch(input: { keys: readonly string[]; widths: readonly number[]; avail: number; moreWidth: number; chosen: string }): { shown: string[]; rest: string[]; squeeze: boolean } {
  const { keys, widths, avail, moreWidth, chosen } = input;
  const natural = widths.reduce((a, w) => a + w, 0);
  if (natural <= avail || keys.length < 2) return { shown: [...keys], rest: [], squeeze: false };
  if (avail / keys.length >= SWITCH_MIN_BUTTON) return { shown: [...keys], rest: [], squeeze: true };
  const k = Math.max(2, Math.floor((avail - moreWidth) / SWITCH_MIN_BUTTON));
  const first = keys[0]!;
  const keep = new Set([first, ...(chosen !== first && keys.includes(chosen) ? [chosen] : []), ...keys.filter((key) => key !== first && key !== chosen)].slice(0, k));
  return { shown: keys.filter((key) => keep.has(key)), rest: keys.filter((key) => !keep.has(key)), squeeze: true };
}
