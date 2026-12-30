/** Priority in the window: a list without marks, and which item a row offers. Pure. */

import { inboxRankingWithoutMarks, inboxRowWithoutMark } from '@plannotator/core/inbox-priority';
import { inboxRowArchived, type InboxListRow, type InboxListSection, type InboxRankedThread } from '@plannotator/core/inbox-types';
import type { IconName } from './icons';

export type PriorityAction = 'priority-add' | 'priority-remove';

/**
 * The item a row offers: Remove from Priority while it is in it, an agent's or the person's, else Add to Priority. Null
 * on an archived or snoozed row that is not in it, and on one from an Inbox that keeps no Priority.
 */
export function priorityAction(row: Pick<InboxListRow, 'priority' | 'ranked' | 'snoozed' | 'resolved_at' | 'back_from_archive'>): PriorityAction | null {
  if (row.priority === undefined) return null;
  if (row.ranked === true) return 'priority-remove';
  return row.snoozed || inboxRowArchived(row) ? null : 'priority-add';
}

export const PRIORITY_ITEMS: Record<PriorityAction, { label: string; icon: IconName }> = {
  'priority-add': { label: 'Add to Priority', icon: 'toTop' },
  'priority-remove': { label: 'Remove from Priority', icon: 'toBottom' },
};

/** The list as read, without the marks an older linked computer still sends. Unchanged rows, and a list with no marks, stay the same objects. */
export function withoutMarks<M extends { sections: InboxListSection[]; snoozed?: InboxListRow[]; ranking?: InboxRankedThread[] }>(model: M): M {
  const ranking = model.ranking && inboxRankingWithoutMarks(model.ranking);
  const ranked = ranking ? new Set(ranking.map((entry) => entry.thread_id)) : null;
  let changed = model.ranking !== undefined && (ranking!.length !== model.ranking.length || ranking!.some((entry, i) => entry !== model.ranking![i]));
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
