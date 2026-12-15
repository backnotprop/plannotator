/**
 * The thread row's right-click menu (the owner's ask, 2026-10-20: "right
 * click on a thread row and … copy the thread URL"): what it offers for a
 * row, and the link it copies. Pure.
 */

import { inboxRowArchived, type InboxListGroupId, type InboxListRow } from '@plannotator/core/inbox-types';
import { canMarkUnread, offersRowMarkRead } from './markRead';
import { priorityAction } from './priority';
import { doneMenuAction } from './doneMenu';

/** `rename` is not one of `rowMenuActions`: RowMenu.tsx offers Rename… where the thread's machine takes it. */
export type RowMenuAction = 'pin' | 'unpin' | 'priority-add' | 'priority-remove' | 'rename' | 'copy-thread' | 'copy-link' | 'copy-id' | 'snooze' | 'unsnooze' | 'read' | 'mark-unread' | 'hide-pulls' | 'done' | 'not-done' | 'archive' | 'unarchive';

/**
 * The thread's address: the Inbox's one address on this computer
 * (`http://localhost:<port>/`, the settings' `url`, which is what the MCP
 * tools hand agents) plus `#thread=<id>`. A page opened over the tailnet
 * copies its own origin instead, the address the device it is on can open.
 * Before the settings load, the window's own origin (on loopback it is the
 * one address already: other spellings redirect there).
 *
 * `messageId`: a link to one message of the thread (`&msg=<id>`, the
 * address a search result lands with): the thread opens there, the message
 * unfolded, centred and ringed.
 */
export function threadLink(threadId: string, base: { url?: string | null; via?: 'local' | 'tailnet' } | null, origin: string, messageId?: string | null): string {
  const root = base?.url && base.via !== 'tailnet' ? base.url : `${origin}/`;
  return `${root.endsWith('/') ? root : `${root}/`}#thread=${threadId}${messageId ? `&msg=${messageId}` : ''}`;
}

/**
 * What the menu offers for a row, in order. Pin thread (Unpin thread on a
 * pinned row) first, in its own group, when the Inbox keeps pins (`pinned`
 * is null on an older one: no item); then Copy thread (its Markdown,
 * copyMarkdown.ts), Copy link and Copy thread ID always; then Mark read where the row's hover action offers it,
 * and Mark unread on a read row an agent wrote last in and on every row marked read (`canMarkUnread`: it is the way
 * back to the top, the owner, 2026-12-01, in place of Move back); then Archive on a row not archived already (a
 * row shown archived in place, or one that came back from the archive,
 * which Mark read sends back there). `drawn`: the group the row sits in on
 * screen (a seen update the list still holds in New keeps Mark read).
 * `canSnooze` (an Inbox that keeps snoozes, approval "inbox-snooze"): Snooze
 * leads the writes on a thread not archived, with Unsnooze on a snoozed one.
 * Add to Priority (Remove from Priority on a row in it) follows the star, in
 * its group, on a row whose Inbox keeps priority (`priority` absent: none)
 * and whose machine takes it from this one (`canPrioritize`); an archived row
 * offers only Remove. A row of the Archived group (`drawn` "archived", approval "inbox-archived-group") offers
 * Unarchive where Archive goes, and none of the read actions. Hide pull request (or Hide N pull requests) comes before
 * Archive on a thread not archived with open PRs not hidden (`hide_pulls`, the server's inbox-pull-hidden.ts): the
 * thread leaves the list while they stay hidden; nothing is done on the forge or to the thread. Mark done (Not done on
 * a row in Done) comes right before Archive where doneMenu.ts offers it.
 */
export function rowMenuActions(row: InboxListRow, canMarkRead: boolean, pinned: boolean | null = null, drawn: InboxListGroupId | null = null, canSnooze = false, canPrioritize = true): RowMenuAction[] {
  const actions: RowMenuAction[] = [];
  if (pinned !== null) actions.push(pinned ? 'unpin' : 'pin');
  const priority = canPrioritize ? priorityAction(row) : null;
  if (priority) actions.push(priority);
  actions.push('copy-thread', 'copy-link', 'copy-id');
  if (canSnooze && !inboxRowArchived(row)) actions.push(...(row.snoozed ? (['snooze', 'unsnooze'] as const) : (['snooze'] as const)));
  if (canMarkRead && drawn !== 'archived') {
    if (offersRowMarkRead(row, drawn)) actions.push('read');
    // A seen update the list still holds in New takes both: Mark read moves it to Quiet, Mark unread bolds it again.
    if (canMarkUnread(row)) actions.push('mark-unread');
  }
  if (row.resolved_at === null && (row.hide_pulls?.length ?? 0) > 0) actions.push('hide-pulls');
  // Mark done (Not done on a row in Done), beside Archive (doneMenu.ts).
  const done = drawn === 'archived' ? null : doneMenuAction(row);
  if (done) actions.push(done);
  if (row.resolved_at === null) actions.push('archive');
  else if (drawn === 'archived') actions.push('unarchive');
  return actions;
}
