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
 *   where nothing starts says why (`notice`, the folder menu's words). Words in the filter keep the agents they name
 *   (all of them when they name none).
 * - Nothing running on the chosen computer (and no words): the panel is one column, "Nothing running", the start rows.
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

export interface WhoItems {
  sessions: WhoSession[];
  starts: WhoStart[];
  /** Why nothing starts on the chosen computer ("Starting agents is off on Atlas"); null when something can. */
  notice: string | null;
  /** The project new sessions start in there ("New session in harbor"); null when none. */
  project: string | null;
  /** Nothing running there and no words typed: one column of "New <agent> session" rows. */
  none: boolean;
}

const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);
const startedAt = (row: PickerRow) => Date.parse(row.target.started_at) || 0;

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
  if (!m) return { sessions: [], starts: [], notice: null, project: null, none: false };

  // Typing looks across every computer; browsing, the chosen one.
  const sessions = (typed.length ? machines : [m])
    .flatMap((x) => pickerRows(typed.length ? filterGroups(x.groups, query, many ? x.name : '') : x.groups, x.groups).map((row) => ({ key: row.target.session, row, machine: x })))
    .sort((a, b) => Number(b.key === last) - Number(a.key === last) || startedAt(b.row) - startedAt(a.row));

  const launch = m.launch;
  const hits = (hay: string) => typed.every((w) => hay.toLowerCase().includes(w));
  // Words that name no agent but a project there offer new sessions in that project, as To's filter always did.
  const typedProject = typed.length && launch && !launch.agents.some((a) => hits(`${a.name} new session`)) ? (launch.projects.find((p) => hits(`${p.name} ${p.root}`)) ?? null) : null;
  const project = launch && launch.agents.length > 0 ? (typedProject ?? (defaultStartProject(launch as InboxComposeLaunch, m.self ? current : null) as MachineLaunchProject | null)) : null;
  let starts: WhoStart[] = project
    ? launch!.agents.map((a) => ({ type: 'start' as const, key: toStartKey(m.machine, a.agent, project.id), start: { agent: a.agent as ComposeStart['agent'], name: a.name, project }, machine: m, place: a.starts_in ?? null }))
    : [];
  if (!m.self && !m.notice) {
    for (const n of m.notReady ?? []) {
      if (starts.some((s) => s.type === 'start' && s.start.agent === n.agent)) continue;
      const said = inboxLaunchNotReadyWords({ agent: n.name, code: n.code, machine: m.name, overSsh: n.over_ssh === true });
      starts.push({ type: 'notReady', key: `notready:${m.key}:${n.agent}`, agent: n.agent, name: n.name, line: said.line, fix: said.fix, machine: m });
    }
  }
  if (typed.length) {
    const named = starts.filter((s) => {
      const hay = `${s.type === 'start' ? s.start.name : s.name} new session ${many ? m.name : ''}`.toLowerCase();
      return typed.every((w) => hay.includes(w));
    });
    if (named.length) starts = named;
  }
  const none = !typed.length && sessions.length === 0;
  return { sessions, starts, notice: m.notice, project: project?.name ?? null, none };
}

/** Whether a who row is the one To names: a session by its id; a start row by its computer and agent, whatever folder To moved it to. */
export function whoOn(key: string, item: WhoSession | WhoStart, selected: string | null): boolean {
  if (!selected) return false;
  if (!('type' in item)) return key === selected;
  return item.type === 'start' && (key === selected || selected.startsWith(`start:${item.machine.key}:${item.start.agent}:`));
}
