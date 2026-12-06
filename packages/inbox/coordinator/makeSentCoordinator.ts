/**
 * New coordinator's Send (coordinatorCompose.tsx): once New message has started the thread, it is made a coordinator
 * through the same call as the thread's "…" → "Make this a coordinator" (`coordinatorWrites.make`, the route's own
 * refusals), and its chat opens. Refused or failed: the thread stays an ordinary one and opens, and the toast says why.
 */
import { writeRoute } from '../app/writeRoute';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { coordinatorWrites } from './coordinatorStore';

export type CoordinatorSentToast = (toast: Omit<InboxToastModel, 'id'>, ms?: number) => void;

/** Whether the thread is a coordinator's chat now. */
export async function makeSentCoordinator(threadId: string, toast: CoordinatorSentToast): Promise<boolean> {
  const open = () => writeRoute({ page: 'inbox', project: null, thread: threadId });
  try {
    await coordinatorWrites.make(threadId);
    open();
    return true;
  } catch (cause) {
    open();
    toast(errorToast(cause, 'That did not work; try again.'), 7000);
    return false;
  }
}
