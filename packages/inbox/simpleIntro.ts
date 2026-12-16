/**
 * Simple list's one-time dialogs (the owner, 2026-12-16). Who is new and who is already here is the Inbox's call, not
 * a browser's: the server stamps `inboxListStart` once, the first time this version runs (packages/server/inbox.ts):
 * "list" for an Inbox that was never used before (`inboxUsedBefore`: no threads, no earlier version), "grouped" for one
 * already in use. Every browser and phone of that Inbox reads the same stamp (settings `reveal.list_start`), so a
 * second browser is not a new person. A linked computer's Inbox has its own stamp: an existing computer stays on
 * Smart groups, a freshly installed one starts on Simple list.
 *
 *  - "You're on Simple list" (`simple_intro`): a new Inbox, on Simple list because nothing was picked.
 *  - "Try Simple list?" (`smart_suggest`): a browser on Smart groups in an Inbox that was already here.
 *  - "A lot of threads?" (`deep_inbox`): a browser on Smart groups with more than `DEEP_INBOX_THREADS` open threads,
 *    also after the one above.
 * Nobody on Simple list or Agents by their own pick sees any of them. One per sitting (`introShown`), never two on one
 * day (the server's `shownToday`).
 */
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { inboxRowArchived } from '@plannotator/core/inbox-types';
import { storage } from '@plannotator/ui/utils/storage';
import { foldedBand } from './held';
import { rowActedAt, rowRecentlyActed } from './listFilterRecent';
import { rowNotSeen } from './listFilter';
import { sentAt } from './listSentView';
import type { ListView } from './listView';
import type { ListViewKey } from './listViewSwitch';

/** "A lot": more open threads than this. */
export const DEEP_INBOX_THREADS = 100;

export type SimpleIntroId = 'simple_intro' | 'smart_suggest' | 'deep_inbox';
export type ListStart = 'list' | 'grouped';

/** The list's open threads: every row it draws but the folded bands' (Snoozed, Shipping, Done) and the archived. */
export function openThreadCount(sections: readonly InboxListSection[]): number {
  let count = 0;
  for (const section of sections) {
    if (foldedBand(section.id)) continue;
    for (const row of section.threads) if (!inboxRowArchived(row)) count += 1;
  }
  return count;
}

/** Whether `id` is for this browser: its view, whether it picked one, the Inbox's start view and its open threads. */
export function simpleIntroFor(id: SimpleIntroId, view: ListView, chosen: ListView | null, start: ListStart | undefined, open: number): boolean {
  if (id === 'simple_intro') return start === 'list' && chosen === null && view === 'list';
  if (view !== 'grouped') return false;
  return id === 'deep_inbox' ? open > DEEP_INBOX_THREADS : start === 'grouped';
}

/** A preview's rows: the person's own list, as one of the views would draw it. */
export type PreviewKind = 'smart' | 'simple' | ListViewKey;
export interface PreviewRows {
  groups: { id: Exclude<InboxListGroupId, 'snoozed' | 'done'>; label: string; count: number; rows: InboxListRow[] }[];
  flat?: { row: InboxListRow; drawn: InboxListGroupId }[];
  count: number;
}

export function previewRows(sections: readonly InboxListSection[], kind: PreviewKind, now: number, limit = 12): PreviewRows {
  const open = sections.filter((section) => !foldedBand(section.id));
  if (kind === 'smart') {
    const groups = open.flatMap((section) => {
      const rows = section.threads.filter((row) => !inboxRowArchived(row));
      return rows.length > 0 ? [{ id: section.id as PreviewRows['groups'][number]['id'], label: section.label, count: rows.length, rows: rows.slice(0, 6) }] : [];
    });
    return { groups, count: groups.reduce((n, group) => n + group.count, 0) };
  }
  const all = open.flatMap((section) => section.threads.filter((row) => !inboxRowArchived(row)).map((row) => ({ row, drawn: section.id })));
  const keep = kind === 'notSeen' ? all.filter(({ row }) => rowNotSeen(row)) : kind === 'recent' ? all.filter(({ row }) => rowRecentlyActed(row, now)) : kind === 'sent' ? all.filter(({ row }) => sentAt(row) !== '') : all;
  const key = (row: InboxListRow) => (kind === 'sent' ? sentAt(row) : kind === 'recent' ? (rowActedAt(row) ?? row.last_at) : row.last_at);
  keep.sort((a, b) => key(b.row).localeCompare(key(a.row)));
  return { groups: [], flat: keep.slice(0, limit), count: keep.length };
}

/** One of these dialogs opened on this page: no second one before a reload (one per sitting). */
let shownThisPage = false;
export const introShown = (): boolean => shownThisPage;
export const noteIntroShown = (): void => {
  shownThisPage = true;
};
export const resetIntroShownForTests = (): void => {
  shownThisPage = false;
};

/**
 * BRANCH ONLY, for the owner's pick between three designs (removed with the two not picked): the cookie
 * `plannotator-inbox-intro-look` = "a", "b" or "c".
 */
export type IntroLook = 'a' | 'b' | 'c';
export function introLook(): IntroLook {
  try {
    const kept = storage.getItem('plannotator-inbox-intro-look');
    return kept === 'b' || kept === 'c' ? kept : 'a';
  } catch {
    return 'a';
  }
}
