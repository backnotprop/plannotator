/**
 * The Drafts view (listDraftsView.ts) as the list draws it: over what `useListShown` worked out, the unsent new threads
 * for its first group and the threads holding an unsent reply as its rows. Off, the list is handed back as it came.
 */
import { useMemo } from 'react';
import type { InboxListRow, InboxListSection, InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import type { DraftView } from '../api';
import type { DraftThreadsLead } from '../components/DraftThreadRows';
import { replySavedAt, useDraftsViewAt, useDraftsViewLeaves } from '../listDraftsView';
import { noRows } from '../held';
import type { ListSort } from '../listView';

export { draftsViewShown, leaveDraftsView } from '../listDraftsView';

const NO_DRAFTS: readonly DraftView[] = [];
const NO_SECTIONS: InboxListSection[] = [];

/** What App gives `useListShown` for the view: the switch, and the window's one drafts list. */
export interface DraftsViewInput {
  draftsGiven?: { on: boolean; drafts: readonly DraftView[] | null; replies: readonly InboxReplyDraftRow[] };
}

/** The list's parts the view replaces while it is on. */
interface ListParts {
  listSections: InboxListSection[] | null;
  listSortShown: ListSort;
  recentEmpty: boolean;
  priorityEmpty: boolean;
  listFilterEmpty: boolean;
  notice: unknown;
}

export interface DraftsViewPlace {
  /** The list on screen (`listPlaceOf`), or null. */
  place: string | null;
  /** The project whose list it is; null in the whole Inbox. */
  project: string | null;
  /** A machine's, an agent's or a tag's list: an unsent new thread has no place there, its replies do. */
  elsewhere: boolean;
  /** The list's own cut (its project, machine, agent and tag). */
  cut: (sections: readonly InboxListSection[]) => InboxListSection[];
  /** `cut`, then the filter's picks. */
  picked: (sections: readonly InboxListSection[]) => InboxListSection[];
}

/** The replies as the list's groups: a row's actions read the group it is in. */
function replySections(replies: readonly InboxReplyDraftRow[]): InboxListSection[] {
  const groups = new Map<InboxListRow['section'], InboxListRow[]>();
  for (const row of replies) groups.set(row.section, [...(groups.get(row.section) ?? []), row]);
  return [...groups].map(([id, threads]) => ({ id, label: 'Replies', threads }));
}

/** The new threads this list's Drafts shows: every one in the whole Inbox, a project's own in its list. */
export function draftsOfList(drafts: readonly DraftView[], at: Pick<DraftsViewPlace, 'project' | 'elsewhere'>): readonly DraftView[] {
  if (at.elsewhere) return NO_DRAFTS;
  return at.project === null ? drafts : drafts.filter((draft) => draft.project?.id === at.project);
}

export function useDraftsView<T extends ListParts>(list: T, given: DraftsViewInput['draftsGiven'], { place, project, elsewhere, cut, picked }: DraftsViewPlace) {
  const allowed = given?.on === true;
  useDraftsViewLeaves(place, allowed);
  const shown = useDraftsViewAt(place) && allowed;
  const drafts = allowed ? (given.drafts ?? NO_DRAFTS) : NO_DRAFTS;
  const threads = useMemo(() => draftsOfList(drafts, { project, elsewhere }), [drafts, project, elsewhere]);
  const replies = allowed ? given.replies : null;
  const all = useMemo(() => (replies ? cut(replySections(replies)) : NO_SECTIONS), [replies, cut]);
  const sections = useMemo(() => (shown && replies ? picked(replySections(replies)) : null), [shown, replies, picked]);
  const sort = useMemo<ListSort>(() => ({ ...list.listSortShown, priority: undefined, by: replySavedAt }), [list.listSortShown]);
  const inDrafts = threads.length > 0 || !noRows(all);
  if (!sections) return { ...list, inDrafts, draftsLead: null };
  const some = !noRows(sections);
  return {
    ...list,
    inDrafts,
    draftsLead: { drafts: threads, replies: some } satisfies DraftThreadsLead,
    listSections: sections,
    listSortShown: sort,
    // The view's own words for nothing at all; the filter's picks left nothing of the replies: "No threads match".
    recentEmpty: !inDrafts,
    priorityEmpty: false,
    listFilterEmpty: inDrafts && !some && threads.length === 0,
    notice: null as T['notice'],
  };
}
