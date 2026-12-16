/**
 * A thread row's menu's Copy link and Copy thread ID (App.tsx `rowAction`): the text on the clipboard, and the
 * window's one toast that says so (or that it could not).
 */
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxToastModel } from '../components/Toast';
import { threadLink, type RowMenuAction } from '../rowMenu';

/** `action`: Copy link copies the thread's address; every other one its id (Copy thread ID). */
export function copyRowLink(
  row: InboxListRow,
  action: RowMenuAction,
  settings: Parameters<typeof threadLink>[1],
  showToast: (toast: Omit<InboxToastModel, 'id'>, ms?: number) => void,
): void {
  const text = action === 'copy-link' ? threadLink(row.thread_id, settings, window.location.origin) : row.thread_id;
  void copyTextToClipboard(text).then((ok) =>
    showToast(
      ok
        ? { icon: 'check', lead: action === 'copy-link' ? 'Link copied' : 'Thread ID copied', detail: `“${row.subject ?? '(no subject)'}”` }
        : { icon: 'warn', lead: "Couldn't copy" },
      4200,
    ),
  );
}
