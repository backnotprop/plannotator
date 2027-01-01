/**
 * The list as the window draws it, derived from what it holds: the rows the list knows and the held list on screen,
 * the open thread's row, pins and snoozes, the project, machine and agent filters and the person's filter picks,
 * project names and counts, the list's title, and the held "N new" line. Reads only; App holds the state.
 */

import { beforeDrafts } from '../data/apply/draft';
import { useCallback, useMemo } from 'react';
import { useCoordinatorListIds, withoutCoordinators } from '../coordinator/coordinatorStore';
import { useListLook } from '../listLook';
import type { InboxListRow, InboxListSection, InboxThread } from '@plannotator/core/inbox-types';
import { patchedRow, withCombining, withPinPatches } from '../rowActions';
import { filterMachineRows, machineCounts, machineProjectNames } from '../machines';
import { appliedFilter, filterListSections, localDay, pickCount, useListFilterAt } from '../listFilter';
import { doneAt, doneRowsOf, doneSections, filterSections, foldedBand, outsideDone, heldNotice, listGroups, lookedRow, markHeldRowLooked, waitingCount, type OpenThread } from '../held';
import { useAgentListFilter } from '../agentsList';
import { filterAgentRows } from '../agents/model';
import { filterTagRows } from '../threadTags';
import { withLiveTagPicks } from '../listFilterTags';
import { routineHold, routineIdsOf, useRoutineThreads } from '../listFilterRoutines';
import { useSuperOn } from '../super/superOn';
import { useSuperThreads } from '../super/superStore';
import { broughtSections, curatedShown } from '../super/quietList';
import { useRecentActivity } from '../listFilterRecent';
import { recentViewSections, useRecentView, useRecentViewLeaves } from '../listRecentView';
import { useLastSent, useSentView, useSentViewLeaves } from '../listSentView';
import { useInPriority, usePriorityView } from '../priorityView/usePriorityView';
import { useRecentActs } from '../recentActs';
import { listCovered } from './focus';
import { useListView, type ListSort } from '../listView';
import { landsIn } from '../smartGroups';
import { useWindowUsageCounted } from '../windowUsage';
import { useThreadTagsHost } from '../useThreadTagsHost';
import { projectsWithReadable, shownProjects } from '../projectMenu';
import { projectActivity } from '../projectSort';
import { heldLines } from '../heldLines';
import { noticeLatest } from '../archiveLeave';
import { listProjectOf, type Route } from './route';
import type { RowWrites } from '../data/actions/rows';
import type { ListModel, ProjectFolder } from '../api';
import type { MachinesModel } from '../machines';
import { errorToast } from '../toastError';
import { useInboxHere, useInboxToasts, useProjectsHere, useShownInbox } from '../inboxes/useInboxes';

export interface ListViewInputs {
  latest: ListModel | null;
  projects: ProjectFolder[];
  route: Route;
  thread: InboxThread | null;
  threadRow: InboxListRow | null;
  rowPatches: RowWrites['patches'];
  /** Threads in a Combine still waiting for its new thread (useCombines.ts): their rows say "Combining…". */
  combining?: ReadonlyMap<string, string>;
  pinPatches: RowWrites['pins'];
  looking: ReadonlySet<string>;
  shown: InboxListSection[] | null;
  /** Rows archived here still leaving (archiveLeave.ts): gone from the screen, not yet from the list read. */
  leaving?: ReadonlySet<string>;
  machines: MachinesModel;
  hideAway: boolean;
  openedHere: { readonly current: Set<string> };
  heldOpen: () => OpenThread | null;
  heldRead: ReadonlySet<string>;
  /** When the list on screen was last sorted whole (App's): Recent activity's order holds between them. */
  listSort: ListSort;
  tags: Omit<Parameters<typeof useThreadTagsHost>[0], 'routeTag' | 'machines' | 'windowRows' | 'openRow' | 'latestSections' | 'tagColours' | 'projects'>;
}

export function useListShown({ latest: all, projects, route, thread, threadRow, rowPatches, pinPatches, looking, shown: allShown, leaving, machines, hideAway, openedHere, heldOpen, heldRead, listSort, tags, combining }: ListViewInputs) {
  useInboxToasts(tags.showToast, (cause) => tags.showToast(errorToast(cause, 'The Inbox did not change.')));
  const inbox = useShownInbox();
  const { latest, shown } = useInboxHere(all, allShown, route.page === 'inbox' ? route.thread : null);
  // What this window tells the server for Recent activity: the person's opens and films (recentActs.ts).
  useRecentActs();
  // The anonymous usage totals (windowUsage.ts): a person used the window today, and which view the list is in.
  useWindowUsageCounted(useListView()[0]);
  const latestSections = latest?.sections ?? [];
  // Every row the list knows, the Snoozed band's too: only counts read `latestSections`, which has none of those.
  const latestGroups = useMemo(() => (latest ? listGroups(latest) : []), [latest]);
  const latestRows = useMemo(() => new Map(latestGroups.flatMap((section) => section.threads).map((row) => [row.thread_id, row] as const)), [latestGroups]);
  // Pins (approval "inbox-pinned-threads"): an older Inbox sends no `pins`, so no Pinned section and no pin anywhere.
  const pinsOn = latest?.pins !== undefined;
  const pinRows = latest?.pins;
  const pinnedIds = useMemo(() => withPinPatches(new Set((pinRows ?? []).map((pin) => pin.thread_id)), pinPatches), [pinRows, pinPatches]);
  // The open thread's row: the list's, else its own read's (an archived thread is not in the list).
  const listedOpenRow = thread
    ? patchedRow(latestRows.get(thread.thread_id) ?? (threadRow?.thread_id === thread.thread_id ? threadRow : null), rowPatches)
    : null;
  // Its opening look on its way: read as looked at, as its row on the list is (`listShown`).
  const openThreadRow = listedOpenRow && looking.has(listedOpenRow.thread_id) ? lookedRow(listedOpenRow) : listedOpenRow;
  /** The list on screen as drawn: the held list, the row whose look is on its way read as looked at. */
  const listShown = useMemo(() => withCombining(shown && looking.size > 0 ? markHeldRowLooked(shown, looking) : shown, combining), [shown, looking, combining]);
  // Snoozes: an older Inbox sends no `snoozed`, so no Snooze anywhere. Pins' rule for another machine does not apply:
  // a snooze lives on the thread's home machine and goes there through the forward and the outbox, so a linked
  // machine's row offers it only when that machine keeps snoozes too (`rowSnoozes`).
  const snoozeOn = latest?.snoozed !== undefined;
  /** The projects where Mark all as read has something to do. */
  const projectsReadable = useMemo(() => projectsWithReadable(latestSections), [latestSections]);
  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const project of projects) counts.set(project.id, waitingCount(latestSections, project.id));
    return counts;
  }, [projects, latestSections]);
  const latestProjectActivity = useMemo(() => projectActivity(latestGroups), [latestGroups]);
  const filterProject = route.page === 'inbox' && route.project ? projects.find((p) => p.id === route.project) ?? null : null;
  // The project the sidebar keeps while its list shows (Sidebar's `held`: its page is the Inbox, not a card's thread).
  const sidebarKeeps = (route.page === 'inbox' || route.page === 'tour') && !(route.page === 'inbox' && route.thread && route.card) ? route.project : null;
  // One name per project for the whole window (windowProjectNames): the sidebar, the rows, the pins, the list's
  // title and "N new in …" all read it, so the held list and the live sidebar never name a project two ways.
  // Linked machines: the machine the list shows (the sidebar's Machines filter), and a project of another machine
  // named with that machine ("billing-svc · MacBook") wherever the list shows more than one machine.
  const filterMachine = route.page === 'inbox' && route.machine ? (machines.all.find((m) => m.id === route.machine) ?? null) : null;
  /** Every row the window has (every section, the snoozed too): where an agent's threads are found. */
  const windowRows = useMemo(() => (latest ? [...latest.sections.flatMap((section) => section.threads), ...(latest.snoozed ?? [])] : []), [latest]);
  const threadAgentContext = useMemo(() => ({ rows: windowRows, machines, source: all && beforeDrafts(all) }), [windowRows, machines, all]);
  /** Every Inbox's: what a badge counts, whose plan ran out, what deleting an agent takes with it. */
  const everyRow = useMemo(() => (latest === all || !all ? windowRows : [...all.sections.flatMap((section) => section.threads), ...(all.snoozed ?? [])]), [all, latest, windowRows]);
  const sidebarProjects = useProjectsHere(projects, windowRows);
  // The Agents section's filter (`#agent=<id>`): one agent's threads, named by its row's name.
  const filterAgent = useAgentListFilter(route.page === 'inbox' ? (route.agent ?? null) : null, machines, windowRows);
  const { tagsOfRow, filterTagsOfRow, filterTag, shownTagId, threadTagsHost, sidebarTags, listColours } = useThreadTagsHost({ ...tags, routeTag: route.page === 'inbox' ? (route.tag ?? null) : null, machines, windowRows, openRow: threadRow, latestSections, tagColours: latest?.tag_colours ?? null, projects, usedMark: latest?.tags_used === true });
  const [look] = useListLook();
  const projectNames = useMemo(
    () => machineProjectNames({ projects, sidebar: shownProjects(projects, sidebarKeeps), sections: shown ?? [], pins: pinRows }, machines, !filterMachine, look.hideMachineNames),
    [projects, sidebarKeeps, shown, pinRows, machines, filterMachine, look.hideMachineNames],
  );
  /** The sidebar's Machines counts: rows waiting on the person per machine, as Projects counts them. */
  const sidebarMachineCounts = useMemo(() => machineCounts(latestSections, machines), [latestSections, machines]);
  const coordinatorIds = useCoordinatorListIds();
  const mainSections = useMemo(() => withoutCoordinators(latestSections, coordinatorIds), [latestSections, coordinatorIds]);
  const everyMain = useMemo(() => (latest === all ? mainSections : withoutCoordinators(all?.sections ?? [], coordinatorIds)), [latest, all, mainSections, coordinatorIds]);
  const listProject = listProjectOf(route);
  const scoped = listProject !== null || !!filterMachine || !!filterAgent || !!shownTagId;
  /** The whole Inbox's list as it draws `sections`: no coordinator's own chats, and no offline machine's rows when they are hidden. */
  const wholeList = useCallback((sections: readonly InboxListSection[]) => filterMachineRows(withoutCoordinators(sections, coordinatorIds), machines, null, hideAway), [coordinatorIds, machines, hideAway]);
  const filterList = useCallback(
    (sections: readonly InboxListSection[]) =>
      filterTagRows(filterAgentRows(filterMachineRows(filterSections(scoped ? sections : withoutCoordinators(sections, coordinatorIds), listProject), machines, filterMachine?.id ?? null, hideAway), filterAgent, machines.self), shownTagId, tagsOfRow),
    [coordinatorIds, scoped, listProject, machines, filterMachine, filterAgent, hideAway, shownTagId, tagsOfRow],
  );
  // The list's filter (listFilter.ts): this browser's picks; on a project's page its Project picks step aside, on a
  // tag's list its Tag picks. The day is in the keys so Today and the last N days move on at midnight.
  const viewPlace = listPlaceOf(route);
  const [listFilterPicks, setListFilter] = useListFilterAt(viewPlace);
  useRecentViewLeaves(viewPlace);
  const recentView = useRecentView(viewPlace);
  useSentViewLeaves(viewPlace);
  const sentView = useSentView(viewPlace);
  const listFilterScoped = listProject !== null;
  const listFilterDay = localDay(Date.now());
  // Until the list is read its tags are not known: the Tag picks hold (no moment of unfiltered rows).
  const listTags = latest ? tags.listTags : undefined;
  // Routines (listFilterRoutines.ts): off, the Routine picks step aside; not read yet, a saved Routine pick holds the
  // list (no row drawn, never a moment of unfiltered rows); read, they apply.
  const routines = useRoutineThreads();
  // Super threads (super/superOn.ts): a saved Super thread pick steps aside until the settings read the switch on.
  const superOn = useSuperOn();
  const listFilterApplied = useMemo(
    () => withLiveTagPicks(appliedFilter(listFilterPicks, listFilterScoped, filterTag !== null, routines.state !== 'off', superOn, routineIdsOf(routines)), listTags),
    [listFilterPicks, listFilterScoped, filterTag, listTags, routines, superOn],
  );
  const routineTest = routines.state === 'ready' ? routines.test : undefined;
  /** A saved Routine pick while the routines are not read: the list waits, drawing no row and no empty words. */
  const listHeld = routineHold(routines, listFilterApplied);
  // Recent activity, a view of this list (listRecentView.ts; not a filter, kept nowhere): one list, newest first by
  // when the person last acted (listFilterRecent.ts), within the filter's picks, its rows and places as of the last
  // whole sort. Leaving this list ends it. Back to a list the thread covered sorts it whole too (`useCoveredBacks`).
  const recent = useRecentActivity(recentView, listSort, route.page === 'inbox' ? (route.thread ?? null) : null, listCovered);
  // Last sent, Recent activity's sibling (listSentView.ts), the same way: the threads the person sent something
  // in, one list, newest send first, within the filter's picks. The two never show together.
  const lastSent = useLastSent(sentView, listSort, route.page === 'inbox' ? (route.thread ?? null) : null, listCovered);
  // Priority (priorityView/): what agents ranked, within the filter's picks.
  const priority = usePriorityView(listFilterPicks.priority === true && !recentView && !sentView, latest?.ranking, listSort, latestRows);
  /** The Done list: every done thread the picks keep, the latest to end first. */
  const doneView = listFilterPicks.done === true && !recentView && !sentView;
  const recentHeld = (listed: InboxListSection[], live: boolean) => {
    const kept = filterListSections(listed, listFilterApplied, Date.now(), heldRead, filterTagsOfRow, routineTest);
    if (doneView) return doneSections(kept);
    // Last sent is what the person wrote, wherever that thread is by now: a done one in its own section.
    if (lastSent.held) return lastSent.held(listed, joinDone(kept));
    if (priority) return priority.sections(kept, live);
    // The age reaches back from the clock now, so a row whose act has aged past the hours is gone at the next redraw;
    // only the rows' places hold to the last whole sort, so none moves under the pointer (listFilterRecent.ts).
    // The Done band goes along undrawn: the title filter finds its rows (components/TitleFilter.tsx).
    return recent.held ? recentViewSections(listed, outsideDone(kept), recent.held, Date.now()) : kept;
  };
  /** The list as the person reads it: `filterList`, then the filter. "N new" and the rows read this. */
  const filterRows = useCallback(
    (sections: readonly InboxListSection[], live: boolean) =>
      // The Tag picks keep a thread tagged itself or in a tagged project (projectTags.ts).
      listHeld ? filterList(sections).map((section) => ({ ...section, threads: [] })) : recentHeld(filterList(sections), live),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the day: a new one reads the spans again.
    [filterList, listFilterApplied, listFilterDay, heldRead, filterTagsOfRow, routineTest, listHeld, recent.held, lastSent.held, priority, doneView],
  );
  const filterShown = useCallback((sections: readonly InboxListSection[]) => filterRows(sections, false), [filterRows]);
  /** `filterShown` of the latest read: for "N new" alone. */
  const filterLatest = useCallback((sections: readonly InboxListSection[]) => filterRows(sections, true), [filterRows]);
  /** The rows before the filter: its menu's counts and choices. */
  const [listFilterRows, listRowsElsewhere] = useMemo(() => {
    const drawn = filterList(listShown ?? shown ?? []);
    const open = outsideDone(drawn).flatMap((section) => section.threads);
    return doneView ? [doneRowsOf(drawn), open] : [open, undefined];
  }, [listShown, shown, filterList, doneView]);
  /** The list's sections as drawn, kept between renders that change none of it (InboxList's List memo reads them). */
  // One agent-curated super thread's list: its threads as one band, "Brought to you" (super/quietList.ts).
  const curated = curatedShown(listFilterApplied.supers, useSuperThreads((listFilterApplied.supers?.length ?? 0) > 0).records) !== null;
  const listSections = useMemo(() => {
    const drawn = listShown ?? shown;
    return drawn ? (curated ? broughtSections(outsideDone(filterShown(drawn))) : filterShown(drawn)) : null;
  }, [listShown, shown, filterShown, curated]);
  /** The sort InboxList reads: a view's places while it is on, which also draws List's one list whatever the view. */
  const listSortShown = useMemo(() => {
    if (lastSent.held) return lastSent.sort;
    if (doneView) return { ...listSort, by: doneAt };
    return priority ? { ...priority.sort, priority: priority.infos(listSections ?? []) } : recentView || listFilterPicks.notSeen ? recent.sort : { ...listSort, whole: true };
  }, [lastSent, priority, recent.sort, listSections, doneView, listSort]);
  /** The filter's picks alone, before Recent activity's view or Last sent's (null while neither is on). */
  const pickedSections = useMemo(() => {
    const drawn = listShown ?? shown;
    return (recentView || sentView) && drawn && !listHeld ? filterListSections(filterList(drawn), listFilterApplied, Date.now(), heldRead, filterTagsOfRow, routineTest) : null;
  }, [recentView, sentView, listShown, shown, listHeld, filterList, listFilterApplied, heldRead, filterTagsOfRow, routineTest]);
  /** The filter left no row where the list (or Priority) holds some (the Snoozed band aside): "No threads match". */
  const listFilterEmpty = !curated && !listHeld && pickCount(listFilterApplied) > 0 && listSections !== null && noRows(pickedSections ?? listSections) && !(priority && listSections.some((section) => section.id === 'waits')) && listFilterRows.some((row) => !row.snoozed && (!priority || priority.holds(row)));
  /** Either view left no row (the filter's picks did): its own words (ListFilter.tsx `RecentViewEmpty`). */
  const recentEmpty = (recentView || sentView) && !listHeld && !listFilterEmpty && listSections !== null && noRows(listSections);
  const priorityEmpty = !!priority && !listHeld && !listFilterEmpty && listSections !== null && noRows(listSections);
  const doneEmpty = doneView && !listHeld && !listFilterEmpty && listSections !== null && noRows(listSections);
  // The list's name: Inbox, or the project's window name (or the machine's, or the agent's); its back buttons read the same.
  const listTitle = filterProject ? (projectNames.get(filterProject.id) ?? filterProject.name) : filterMachine ? filterMachine.name : filterAgent ? filterAgent.name : filterTag ? filterTag.name : (inbox?.name ?? 'Inbox');
  // A row archived here has left the screen before the list read drops it: never news, so no "N new" flashes in.
  const noticeGroups = noticeLatest(latestGroups, leaving);
  const inPriority = useInPriority(latestGroups, leaving, latest?.ranking, filterList);
  const openedInView = priority ? undefined : openedHere.current;
  const heldNews = shown && latest ? heldNotice(filterShown(shown), filterLatest(noticeGroups), openedInView, heldOpen(), projectNames) : null;
  // What the line says (heldLines.ts): what came here, and in a project or filter view what came elsewhere.
  const lines = shown && latest ? heldLines({ shown, latest: noticeGroups, view: filterShown, viewLatest: filterLatest, scope: scoped ? filterList : null, openedHere: openedHere.current, openedInView, open: heldOpen(), names: projectNames }) : null;
  const notice =
    shown && ((heldNews?.text && lines?.here) || lines?.elsewhere)
      ? {
          count: heldNews?.text ? heldNews.count : 0,
          project: heldNews?.project ?? null,
          here: heldNews?.text ? (lines?.here ?? null) : null,
          elsewhere: lines?.elsewhere ?? null,
          lands: () => landsIn(filterShown(shown), filterLatest(noticeGroups)),
        }
      : null;
  return { everyRow, everyMain, sidebarProjects, recentEmpty, priorityEmpty, doneEmpty, listRowsElsewhere, inPriority, listSortShown, latestSections, mainSections, latestGroups, latestRows, pinsOn, pinRows, pinnedIds, listedOpenRow, openThreadRow, listShown, snoozeOn, projectsReadable, projectCounts, latestProjectActivity, filterProject, filterMachine, windowRows, threadAgentContext, filterAgent, projectNames, sidebarMachineCounts, wholeList, filterList, listFilterPicks, setListFilter, listFilterScoped, filterShown, listFilterRows, listSections, listFilterEmpty, listHeld, listTitle, notice, tagsOfRow, filterTag, threadTagsHost, sidebarTags, listColours };
}

/** Each done row in its own section, as before it was done. */
const joinDone = (sections: InboxListSection[]): InboxListSection[] => {
  const done = doneRowsOf(sections);
  return done.length === 0 ? sections : outsideDone(sections).map((section) => ({ ...section, threads: [...section.threads, ...done.filter((row) => row.section === section.id)] }));
};

/** No row outside the folded Snoozed and Done bands. */
const noRows = (sections: readonly InboxListSection[]) => sections.every((section) => foldedBand(section.id) || section.threads.length === 0);

/**
 * The list on screen, for its views (listViewSwitch.ts): the sidebar's project, machine, agent and tag, as
 * App names it for the filter (its `place`); null where no Inbox list shows (another page, Reviews, a Board card's thread).
 */
export function listPlaceOf(route: Route): string | null {
  return route.page === 'inbox' && !route.reviews && !route.card ? [route.project, route.machine, route.agent, route.tag].join('\n') : null;
}
