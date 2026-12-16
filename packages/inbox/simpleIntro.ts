/**
 * Simple list's two one-time dialogs (the owner, 2026-12-16: "For new users, simple list, but like one of the first
 * dialogues they see is like, look, hey, you're using simple list ... And then for users who have a deep inbox, we
 * should ask them again, even if they've already seen it"). The line decides the day (shared/inbox/reveals.ts
 * `simple_intro`, `deep_inbox`; the Inbox keeps the two off one another's day); the page decides who, since the view
 * is each browser's cookie (listView.ts) and the count is the list's own.
 *
 *  - "You're on Simple list" (`simple_intro`): a browser on the untouched default. Never for one that picked a view.
 *  - "A lot of threads?" (`deep_inbox`): more than `DEEP_INBOX_THREADS` open threads in the list, whatever the view.
 *
 * Both only on the list itself, no thread open: never over a thread being read or a question being answered.
 */
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { inboxRowArchived } from '@plannotator/core/inbox-types';
import { storage } from '@plannotator/ui/utils/storage';
import { foldedBand } from './held';
import { chosenListView } from './listView';

/** "A lot": more open threads than this. */
export const DEEP_INBOX_THREADS = 100;

/** The list's open threads: every row it draws but the folded bands' (Snoozed, Shipping, Done) and the archived. */
export function openThreadCount(sections: readonly InboxListSection[]): number {
  let count = 0;
  for (const section of sections) {
    if (foldedBand(section.id)) continue;
    for (const row of section.threads) if (!inboxRowArchived(row)) count += 1;
  }
  return count;
}

/** Who "You're on Simple list" is for: a browser that never picked a view (it draws Simple list by default). */
export function simpleIntroWanted(chosen = chosenListView()): boolean {
  return chosen === null;
}

/** Who "A lot of threads?" is for: a list with more than `DEEP_INBOX_THREADS` open threads. */
export function deepInboxWanted(open: number): boolean {
  return open > DEEP_INBOX_THREADS;
}

/**
 * TEMPORARY (the owner chooses between the two layouts, 2026-12-16): the dialogs with small pictures of the views
 * (true) or words alone with the views named (false). The cookie `plannotator-inbox-intro-pictures` = "0" draws the
 * words for this browser, so both can be seen before one is kept.
 */
export const INTRO_PICTURES_COOKIE = 'plannotator-inbox-intro-pictures';
export function introPictures(): boolean {
  try {
    return storage.getItem(INTRO_PICTURES_COOKIE) !== '0';
  } catch {
    return true;
  }
}
