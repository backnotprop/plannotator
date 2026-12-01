/**
 * The who panel's rules (approval "new-message-launcher-v3", round 5 of the agent menu; shots who-r5-*): what To's
 * arrow shows once the dialog body turns into a panel. Pure, so they are tested without a DOM (whoItems.test.ts).
 *
 * - "Running sessions": ONE flat list, the session last sent to first while it runs (To's rule, as before), then newest
 *   first by when each started (the time the product has today; last-active needs server data), no cap and no
 *   "N more running". With words in the filter every computer's sessions that match
 *   (by agent, name, project, or the computer's name), as To's filter always did.
 * - "New session in <project>": one row per agent that can start on the chosen computer, in its default project
 *   (`defaultStartProject`, To's own rule). Another computer's agents that can't start show with core's words
 *   (`inboxLaunchNotReadyWords`), never picked; this computer's stay hidden, as the launch block has them. A computer
 *   where nothing starts says why (`notice`, the folder menu's words). Words in the filter look across every computer,
 *   as To's filter always did: the agents they name, on each computer, in each project they name (one group, and one
 *   caption, per computer and project; the caption names the computer when there are several, since the rail steps
 *   aside). Words that match nothing to start keep the chosen computer's column whole.
 * - Nothing running on the chosen computer (and no words): the panel is one column, "Nothing running", the start rows.
 *   Nothing to start either: "No live session matches."
 */
import { inboxLaunchNotReadyWords } from '@plannotator/core/inbox-launch-ready';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { defaultStartProject, filterGroups, pickerRows, type ComposeStart, type MachineLaunchProject, type PickerRow } from './model';
import { toStartKey, type ToMachine } from './toMachines';

export interface WhoSession {
  key: string;
  row: PickerRow;
  machine: ToMachine;
}

export type WhoStart =
  /** `place`: where that computer starts this agent (`starts_in`: Orca, T3 Code, Rex), shown as its logo; null for the background. */
  | { type: 'start'; key: string; start: ComposeStart; machine: ToMachine; place: string | null }
  | { type: 'notReady'; key: string; agent: string; name: string; line: string; fix: string | null; machine: ToMachine };

/** One caption's new-session rows: a computer and the project they start in (null: that computer offers none). */
export interface WhoStartGroup {
  key: string;
  machine: ToMachine;
  project: string | null;
  starts: WhoStart[];
}

export interface WhoItems {
  sessions: WhoSession[];
  /** Every group's rows, in order. */
  starts: WhoStart[];
  /** Browsing: one group, the chosen computer's. With words: one per computer and project they match. */
  groups: WhoStartGroup[];
  /** Why nothing starts on the chosen computer ("Starting agents is off on Atlas"); null when something can. */
  notice: string | null;
  /** The project new sessions start in there ("New session in harbor"); null when none. */
  project: string | null;
  /** Nothing running there and no words typed: one column of "New <agent> session" rows. */
  none: boolean;
  /**
   * Words typed and they matched new-session rows (`groups` are theirs). False without words, and when they matched
   * none: `groups` is then the chosen computer's column, shown whole but never highlighted by itself, so a typo then
   * Enter starts nothing.
   */
  matched: boolean;
  /** Words typed with more than one computer: the rail (a phone's chips) steps aside, so each group names its computer. */
  named: boolean;
}

const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);
const startedAt = (row: PickerRow) => Date.parse(row.target.started_at) || 0;
type Agent = { agent: string; name: string; starts_in?: string | null };

const startOf = (m: ToMachine, a: Agent, project: MachineLaunchProject): WhoStart => ({
  type: 'start',
  key: toStartKey(m.machine, a.agent, project.id),
  start: { agent: a.agent as ComposeStart['agent'], name: a.name, project },
  machine: m,
  place: a.starts_in ?? null,
});

/** A linked computer's agents that can't start there, in core's words; this computer's stay hidden (the launch block has them). */
function notReadyOn(m: ToMachine): WhoStart[] {
  if (m.self || m.notice) return [];
  const agents = m.launch?.agents ?? [];
  return (m.notReady ?? [])
    .filter((n) => !agents.some((a) => a.agent === n.agent))
    .map((n) => {
      const said = inboxLaunchNotReadyWords({ agent: n.name, code: n.code, machine: m.name, overSsh: n.over_ssh === true });
      return { type: 'notReady' as const, key: `notready:${m.key}:${n.agent}`, agent: n.agent, name: n.name, line: said.line, fix: said.fix, machine: m };
    });
}

/** The project a computer's new sessions start in: this computer's current project, else its first (`defaultStartProject`). */
function startProject(m: ToMachine, current: { id: string | null; root: string | null } | null): MachineLaunchProject | null {
  if (!m.launch || m.launch.agents.length === 0) return null;
  // A linked computer's projects are its own: the project this window looks at is never one of them.
  return defaultStartProject(m.launch as InboxComposeLaunch, m.self ? current : null) as MachineLaunchProject | null;
}

/** Browsing: the chosen computer's agents in its default project, and the ones that can't start there. */
function browseGroups(m: ToMachine, current: { id: string | null; root: string | null } | null): WhoStartGroup[] {
  const project = startProject(m, current);
  const starts = [...(project ? m.launch!.agents.map((a) => startOf(m, a, project)) : []), ...notReadyOn(m)];
  return starts.length ? [{ key: `${m.key}:${project?.id ?? ''}`, machine: m, project: project?.name ?? null, starts }] : [];
}

/**
 * With words: every computer's start rows that match, as To's filter always searched (main's `startHits`). A word naming
 * the agent (or the computer, or "new session") offers its default project; other words, each project whose name or
 * folder they match, every one of them. A linked computer's agent that can't start there shows when the words name it.
 */
function typedGroups(machines: readonly ToMachine[], typed: readonly string[], many: boolean, current: { id: string | null; root: string | null } | null): WhoStartGroup[] {
  const hit = (...parts: string[]) => {
    const hay = parts.join(' ').toLowerCase();
    return typed.every((w) => hay.includes(w));
  };
  const out: WhoStartGroup[] = [];
  for (const m of machines) {
    const where = many ? m.name : '';
    const agents = m.launch?.agents ?? [];
    const fallback = startProject(m, current);
    const byName = new Set(fallback ? agents.filter((a) => hit(a.name, where, 'new session')).map((a) => a.agent) : []);
    const groups = new Map<string, WhoStartGroup>();
    const add = (project: MachineLaunchProject, starts: WhoStart[]) => {
      if (starts.length === 0) return;
      const had = groups.get(project.id);
      if (had) had.starts.push(...starts);
      else groups.set(project.id, { key: `${m.key}:${project.id}`, machine: m, project: project.name, starts });
    };
    if (fallback) add(fallback, agents.filter((a) => byName.has(a.agent)).map((a) => startOf(m, a, fallback)));
    for (const p of fallback ? (m.launch?.projects ?? []) : []) add(p, agents.filter((a) => !byName.has(a.agent) && hit(a.name, where, p.name, p.root, 'new session')).map((a) => startOf(m, a, p)));
    const notReady = notReadyOn(m).filter((n) => n.type === 'notReady' && hit(n.name, where, 'new session'));
    const home = fallback ? groups.get(fallback.id) : undefined;
    if (home) home.starts.push(...notReady);
    else if (notReady.length) groups.set(`${fallback?.id ?? ''}:x`, { key: `${m.key}:${fallback?.id ?? ''}`, machine: m, project: fallback?.name ?? null, starts: notReady });
    out.push(...groups.values());
  }
  return out;
}

export function whoItems(input: {
  machines: readonly ToMachine[];
  chosen: string;
  query: string;
  current: { id: string | null; root: string | null } | null;
  /** The session the person last sent to: it leads the list while it runs (To's rule, `composeGroups`). */
  last?: string | null;
}): WhoItems {
  const { machines, query, current, last = null } = input;
  const many = machines.length > 1;
  const typed = words(query);
  const m = machines.find((x) => x.key === input.chosen) ?? machines[0];
  if (!m) return { sessions: [], starts: [], groups: [], notice: null, project: null, none: false, matched: false, named: false };

  // Typing looks across every computer; browsing, the chosen one.
  const sessions = (typed.length ? machines : [m])
    .flatMap((x) => pickerRows(typed.length ? filterGroups(x.groups, query, many ? x.name : '') : x.groups, x.groups).map((row) => ({ key: row.target.session, row, machine: x })))
    .sort((a, b) => Number(b.key === last) - Number(a.key === last) || startedAt(b.row) - startedAt(a.row));

  // Words that match nothing to start anywhere keep the chosen computer's column whole (the approved "all when none match").
  const groups = (typed.length ? typedGroups(machines, typed, many, current) : []).filter((g) => g.starts.length > 0);
  const shown = groups.length ? groups : browseGroups(m, current);
  const starts = shown.flatMap((g) => g.starts);
  const quiet = !typed.length && sessions.length === 0;
  return {
    sessions,
    starts,
    groups: shown,
    notice: m.notice,
    project: shown[0]?.project ?? null,
    none: quiet && (starts.length > 0 || !!m.notice),
    matched: groups.length > 0,
    named: typed.length > 0 && many,
  };
}

/**
 * Whether a who row is the one To names: a session by its id. A start row by its key (computer, agent and project);
 * browsing, by its computer and agent alone, whatever folder To moved it to. With words typed a row in another project
 * is a new choice, so a pick there moves To (main's `toItemOn`).
 */
export function whoOn(key: string, item: WhoSession | WhoStart, selected: string | null, typing = false): boolean {
  if (!selected) return false;
  if (!('type' in item)) return key === selected;
  return item.type === 'start' && (key === selected || (!typing && selected.startsWith(`start:${item.machine.key}:${item.start.agent}:`)));
}

const folderTail = (root: string, names: number) => root.replace(/[\\/]+$/, '').split(/[\\/]/).slice(-names).join('/');

/**
 * What tells apart running sessions that would read the same (agent, session name, project): their folders' last
 * names (two when the last is shared), else their computers (the same folder on two computers, found by typing).
 * Only those rows get an entry; every other row reads as it is.
 */
export function whoTwins(sessions: readonly WhoSession[]): Map<string, string> {
  const same = new Map<string, WhoSession[]>();
  for (const s of sessions) {
    const t = s.row.target;
    const read = `${t.host}\n${t.runtime ?? ''}\n${t.label ?? ''}\n${t.project.name}`;
    same.set(read, [...(same.get(read) ?? []), s]);
  }
  const out = new Map<string, string>();
  for (const group of same.values()) {
    if (group.length < 2) continue;
    const roots = new Set(group.map((s) => s.row.target.project.root));
    if (roots.size > 1) {
      const names = new Set(group.map((s) => folderTail(s.row.target.project.root, 1))).size === roots.size ? 1 : 2;
      for (const s of group) out.set(s.key, folderTail(s.row.target.project.root, names));
    } else if (new Set(group.map((s) => s.machine.key)).size > 1) {
      for (const s of group) out.set(s.key, s.machine.name);
    }
  }
  return out;
}
