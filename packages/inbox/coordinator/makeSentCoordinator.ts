/**
 * New coordinator's Send (coordinatorCompose.tsx): once New message has started the thread, it is made a coordinator
 * through the same call as the thread's "…" → "Make this a coordinator" (`coordinatorWrites.make`, the route's own
 * refusals), and its chat opens. Refused or failed: the thread stays an ordinary one and opens, and the toast says why.
 * A person who went elsewhere while the make was out stays there (the toast still says a failure). Opened, focus goes
 * to the chat as a link's open puts it (`focusAfterOpen`): the sidebar's New coordinator that opened compose is gone.
 */
import type { CoordinatorLinkedProject } from '../../shared/inbox/coordinator-types';
import { focusAfterOpen } from '../app/focus';
import { readRoute } from '../app/route';
import { writeRoute } from '../app/writeRoute';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { coordinatorWrites } from './coordinatorStore';

/** New coordinator's picker: every project, or the ticked ones only. Absent: nothing was ticked. */
export type CoordinatorScope = 'all' | 'ticked';

export type CoordinatorSentToast = (toast: Omit<InboxToastModel, 'id'>, ms?: number) => void;

/** Whether the thread is a coordinator's chat now. */
export async function makeSentCoordinator(threadId: string, toast: CoordinatorSentToast, scope?: CoordinatorScope, linked?: readonly CoordinatorLinkedProject[]): Promise<boolean> {
  const at = readRoute();
  const open = () => {
    const now = readRoute();
    if (now.page !== at.page || now.project !== at.project || now.thread !== at.thread) return;
    writeRoute({ page: 'inbox', project: null, thread: threadId });
    focusAfterOpen();
  };
  try {
    await coordinatorWrites.make(threadId, scope, linked);
    open();
    return true;
  } catch (cause) {
    open();
    toast(errorToast(cause, 'That did not work; try again.'), 7000);
    return false;
  }
}
