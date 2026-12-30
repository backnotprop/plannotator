/** What the window draws of what it holds: the shown Inbox's. With none or one Inbox every hook gives back what it got. */
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { inboxGroupWaitsOnPerson, type InboxAgentsGroup, type InboxListRow, type InboxListSection } from '@plannotator/core/inbox-types';
import { INBOX_FIRST_ID, type InboxDef } from '../../shared/inbox/inbox-set';
import { inboxAgentsNow, useInboxAgents } from '../agentsList';
import type { ComposeSessionsModel, ListModel, ProjectFolder, TaggableModel } from '../api';
import { writeRoute } from '../app/writeRoute';
import type { InboxToastModel } from '../components/Toast';
import { changeInbox } from '../data/actions/inboxes';
import { useCoordinatorListIds } from '../coordinator/coordinatorStore';
import { inboxesNow, inboxOfRow, showInbox, shownInbox, subscribeInboxes, takeInboxes, type Inboxes } from './current';

export function useInboxes(): Inboxes | null {
  return useSyncExternalStore(subscribeInboxes, inboxesNow, () => null);
}
/** The Inbox shown when there are several, else null. */
export const useShownInbox = (): InboxDef | null => shownInbox(useInboxes());

let held: ListModel | null = null;
let homes: ReadonlyMap<string, string> = new Map();
const heldListeners = new Set<() => void>();
const subscribeHeld = (listener: () => void) => {
  heldListeners.add(listener);
  return () => void heldListeners.delete(listener);
};
const everyRow = (list: ListModel): InboxListRow[] => [...list.sections.flatMap((section) => section.threads), ...(list.snoozed ?? []), ...(list.pins ?? []), ...(list.coordinator_rows ?? [])];
function hold(list: ListModel | null, inboxes: Inboxes | null): void {
  if (held === list) return;
  held = list;
  homes = new Map(list && shownInbox(inboxes) ? everyRow(list).map((row) => [row.thread_id, inboxOfRow(row)]) : []);
  for (const listener of [...heldListeners]) listener();
}

/** The list and the held list, the shown Inbox's rows only; and what every Inbox counts for. A thread opened from elsewhere brings its Inbox with it. */
export function useInboxHere(all: ListModel | null, allShown: InboxListSection[] | null, thread: string | null) {
  const inboxes = useInboxes();
  const here = shownInbox(inboxes)?.id ?? null;
  useLayoutEffect(() => {
    if (!all) return;
    takeInboxes(all.inboxes as InboxDef[] | undefined);
    hold(all, inboxesNow());
  }, [all]);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!thread) opened.current = null;
    const home = thread && opened.current !== thread && here ? homes.get(thread) : undefined;
    if (!home) return;
    opened.current = thread;
    if (home !== here) showInbox(home as InboxDef['id']);
  }, [thread, here, all]);
  const latest = useMemo(() => {
    if (!all || !here) return all;
    const mine = (rows: InboxListRow[] | undefined) => rows?.filter((row) => inboxOfRow(row) === here);
    return { ...all, sections: sectionsIn(all.sections, here), snoozed: mine(all.snoozed), pins: mine(all.pins), coordinator_rows: mine(all.coordinator_rows) };
  }, [all, here]);
  const shown = useMemo(() => (allShown && here ? sectionsIn(allShown, here) : allShown), [allShown, here]);
  return { latest, shown, here };
}
const sectionsIn = (sections: InboxListSection[], inbox: string): InboxListSection[] => sections.map((section) => ({ ...section, threads: section.threads.filter((row) => inboxOfRow(row) === inbox) }));

/** The sidebar's projects: those with a thread in this Inbox. */
export function useProjectsHere(projects: ProjectFolder[], rows: readonly InboxListRow[]): ProjectFolder[] {
  const here = useShownInbox();
  return useMemo(() => {
    if (!here) return projects;
    const used = new Set(rows.map((row) => row.project.id));
    return projects.filter((project) => used.has(project.id));
  }, [projects, rows, here]);
}

type Say = (toast: Omit<InboxToastModel, 'id'>, ms?: number) => unknown;
let say: Say = () => {};
let sayError: (cause: unknown) => unknown = () => {};
/** App's toast, for a change made in the card or its sheet. */
export function useInboxToasts(toast: Say, error: (cause: unknown) => unknown): void {
  say = toast;
  sayError = error;
}
export const failedInbox = (cause: unknown) => void sayError(cause);
export const saidDeleted = (inbox: InboxDef) =>
  void say({ icon: 'check', lead: 'Deleted', name: inbox.name, onUndo: () => changeInbox(inbox.id, { deleted: false }).catch(failedInbox) }, 6000);

/** The person picked it: its list, whatever page was open. */
export function goInbox(id: InboxDef['id']): void {
  showInbox(id);
  writeRoute({ page: 'inbox', project: null, thread: null });
}

/** What waits in each Inbox, read only while the card is open. */
export function useInboxCounts(): ReadonlyMap<string, { waiting: number; fresh: number }> {
  const list = useSyncExternalStore(subscribeHeld, () => held, () => null);
  const coordinators = useCoordinatorListIds();
  return useMemo(() => {
    const counts = new Map<string, { waiting: number; fresh: number }>();
    for (const section of list?.sections ?? []) {
      const kind = section.id === 'new' ? 'fresh' : inboxGroupWaitsOnPerson(section.id) ? 'waiting' : null;
      if (!kind) continue;
      for (const row of section.threads) {
        if (coordinators.has(row.thread_id)) continue;
        const inbox = inboxOfRow(row);
        const count = counts.get(inbox) ?? { waiting: 0, fresh: 0 };
        count[kind] += 1;
        counts.set(inbox, count);
      }
    }
    return counts;
  }, [list, coordinators]);
}

const EVERYWHERE = () => true;
/** Whether a thread the list knows is in the shown Inbox. */
export function useThreadHere(): (thread: string) => boolean {
  const here = useShownInbox()?.id;
  const list = useSyncExternalStore(subscribeHeld, () => held, () => null);
  return useMemo(() => (here ? (thread: string) => (homes.get(thread) ?? INBOX_FIRST_ID) === here : EVERYWHERE), [here, list]);
}

const agentHere = (entry: { inboxes?: readonly string[] }, here: string) => (entry.inboxes ?? [INBOX_FIRST_ID]).includes(here);

export function useAgentsHere(): readonly InboxAgentsGroup[] | null {
  const groups = useInboxAgents();
  const here = useShownInbox()?.id;
  return useMemo(() => {
    if (!groups || !here) return groups;
    return groups.map((group) => {
      const agents = group.agents.filter((agent) => agentHere(agent, here));
      return { ...group, agents, total: agents.length, ended_today: agents.filter((agent) => agent.state === 'ended').length };
    });
  }, [groups, here]);
}

/** New message's To list. */
export function useSessionsHere(model: ComposeSessionsModel | null): ComposeSessionsModel | null {
  const here = useShownInbox()?.id;
  return useMemo(() => (!model || !here ? model : { ...model, projects: model.projects.map((group) => ({ ...group, sessions: group.sessions.filter((entry) => agentHere(entry, here)) })) }), [model, here]);
}

/** The @ list. Whoever the thread is with stays, and so does a session the agents list does not name. */
export function useTaggableHere(model: TaggableModel | null): TaggableModel | null {
  const here = useShownInbox()?.id;
  return useMemo(() => {
    if (!model || !here) return model;
    const elsewhere = new Set((inboxAgentsNow() ?? []).flatMap((group) => group.agents).filter((agent) => !agentHere(agent, here)).map((agent) => agent.session));
    return { ...model, sessions: model.sessions.filter((entry) => entry.owner || entry.wrote_thread || !elsewhere.has(entry.session)) };
  }, [model, here]);
}

/** Drafts of the shown Inbox. */
export function useRowsHere<T extends { inbox?: string }>(rows: T[]): T[];
export function useRowsHere<T extends { inbox?: string }>(rows: T[] | null): T[] | null;
export function useRowsHere<T extends { inbox?: string }>(rows: T[] | null): T[] | null {
  const here = useShownInbox()?.id;
  return useMemo(() => (rows && here ? rows.filter((row) => inboxOfRow(row) === here) : rows), [rows, here]);
}
