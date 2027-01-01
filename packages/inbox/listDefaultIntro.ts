/**
 * What the dialog about the list's default draws (components/ListDefaultIntro.tsx): the person's own threads as each tab
 * of Simple list shows them, and as Smart groups does. Pure.
 */
import { inboxRowArchived, type InboxListGroupId, type InboxListRow, type InboxListSection, type InboxRankedThread } from '@plannotator/core/inbox-types';
import { doneRowsOf, foldedBand } from './held';
import { rowActedAt, rowRecentlyActed } from './listFilterRecent';
import { rowNotSeen } from './listFilter';
import type { ListViewKey } from './listViewSwitch';
import { entriesOf, priorityInfos, priorityKeys, prioritySections, type PriorityInfo } from './priorityView/model';
import { titleOf } from './components/rowParts';

export type IntroTab = 'all' | Exclude<ListViewKey, 'sent'>;
export interface IntroRow {
  row: InboxListRow;
  drawn: InboxListGroupId;
  info?: PriorityInfo;
}

/** More rows than the picture has room for. */
const ROWS = 12;

/** Rows enough for the pictures to show the person's list. */
export const introFills = (sections: readonly InboxListSection[]): boolean => introRows(sections, 'all', undefined, 0).length >= 3;

export function introRows(sections: readonly InboxListSection[], tab: IntroTab, ranking: readonly InboxRankedThread[] | undefined, now: number): IntroRow[] {
  if (tab === 'done') return doneRowsOf(sections).slice(0, ROWS).map((row) => ({ row, drawn: row.section }));
  const newest = (from: readonly InboxListSection[], key: (row: InboxListRow) => string, keep: (row: InboxListRow) => boolean) =>
    from
      .filter((section) => !foldedBand(section.id))
      .flatMap((section) => section.threads.filter((row) => !inboxRowArchived(row) && keep(row)).map((row): IntroRow => ({ row, drawn: section.id })))
      .sort((a, b) => key(b.row).localeCompare(key(a.row)) || a.row.thread_id.localeCompare(b.row.thread_id))
      .slice(0, ROWS);
  if (tab === 'priority') {
    const entries = entriesOf(ranking);
    const ranked = prioritySections(sections, entries, entries);
    const titles = new Map(sections.flatMap((section) => section.threads.map((row) => [row.thread_id, titleOf(row)] as const)));
    const infos = priorityInfos(ranked, priorityKeys(entries), (id) => entries.get(id), titleOf, { thread: (id) => titles.get(id) ?? null, agent: () => null });
    return newest(ranked, priorityKeys(entries), () => true).map((item) => ({ ...item, info: infos.get(item.row.thread_id) }));
  }
  if (tab === 'recent') return newest(sections, (row) => rowActedAt(row) ?? '', (row) => rowRecentlyActed(row, now));
  return newest(sections, (row) => row.last_at, tab === 'notSeen' ? rowNotSeen : () => true);
}

export interface IntroGroup {
  id: InboxListGroupId;
  label: string;
  count: number;
  /** Empty: folded, as Quiet starts. */
  rows: InboxListRow[];
}

export function introGroups(sections: readonly InboxListSection[]): IntroGroup[] {
  return sections.flatMap((section) => {
    const rows = foldedBand(section.id) ? [] : section.threads.filter((row) => !inboxRowArchived(row));
    return rows.length > 0 ? [{ id: section.id, label: section.label, count: rows.length, rows: section.id === 'quiet' ? [] : rows.slice(0, 4) }] : [];
  });
}
