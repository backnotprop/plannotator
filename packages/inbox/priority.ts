/** Priority in the window: a list without marks, and which item a row offers. Pure. */

import { inboxRankingWithoutMarks, inboxRowWithoutMark } from '@plannotator/core/inbox-priority';
import { inboxRowArchived, inboxSectionWaitsOnPerson, type InboxListRow, type InboxListSection, type InboxRankedThread } from '@plannotator/core/inbox-types';

/**
 * The phone contract's rule for an item on a row; the window itself offers only
 * `clearsRanking`. Null where neither is offered: a row from an Inbox that keeps no priority, and Add on an archived
 * row. Remove on whatever has a place there, an agent's item too: a look does not end one. A linked machine's row also needs that machine to take it
 * (`machineTakes(row, model, 'priority')`, which the callers ask).
 */
export function priorityAction(row: Pick<InboxListRow, 'priority' | 'ranked' | 'resolved_at' | 'back_from_archive'>): 'priority-add' | 'priority-remove' | null {
  if (row.priority === undefined) return null;
  if (row.priority !== null || row.ranked) return 'priority-remove';
  return inboxRowArchived(row) ? null : 'priority-add';
}

/** The row is in Priority with no rank: it waits on the person. */
export const waitsInPriority = (row: Pick<InboxListRow, 'section' | 'snoozed' | 'resolved_at' | 'back_from_archive'>): boolean => !row.snoozed && !inboxRowArchived(row) && inboxSectionWaitsOnPerson(row.section);

/** Whether Clear its ranking is offered: the only way a row leaves the ranking, and nothing puts one in by hand. */
export const clearsRanking = (row: Pick<InboxListRow, 'ranked'>): boolean => row.ranked === true;

/** `priority-remove`'s words. */
export const CLEAR_RANKING = 'Clear its ranking';

/** The list as read, without the marks an older linked computer still sends. Unchanged rows, and a list with no marks, stay the same objects. */
export function withoutMarks<M extends { sections: InboxListSection[]; snoozed?: InboxListRow[]; ranking?: InboxRankedThread[] }>(model: M): M {
  const ranking = model.ranking && inboxRankingWithoutMarks(model.ranking);
  const ranked = ranking ? new Set(ranking.map((entry) => entry.thread_id)) : null;
  let changed = model.ranking !== undefined && (ranking!.length !== model.ranking.length || model.ranking.some((entry) => entry.pinned));
  const clean = (rows: InboxListRow[]): InboxListRow[] => {
    const out = rows.map((row) => inboxRowWithoutMark(row, ranked));
    if (out.every((row, i) => row === rows[i])) return rows;
    changed = true;
    return out;
  };
  const sections = model.sections.map((section) => {
    const threads = clean(section.threads);
    return threads === section.threads ? section : { ...section, threads };
  });
  const snoozed = model.snoozed && clean(model.snoozed);
  return changed ? { ...model, sections, ...(snoozed ? { snoozed } : {}), ...(ranking ? { ranking } : {}) } : model;
}
