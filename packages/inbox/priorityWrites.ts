import type { InboxListRow, InboxPriorityBefore } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import type { InboxToastModel, ToastShown } from './components/Toast';

interface PriorityHost {
  showError: (cause: unknown) => ToastShown;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => ToastShown;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  say: (text: string) => void;
  /** Priority's order, sorted whole, while that view shows; any other list keeps its rows' places. */
  sortPriority: () => void;
}

export function priorityWrites({ showError, showToast, afterWrite, say, sortPriority }: PriorityHost) {
  const write = async (threadId: string, change: boolean | { restore: InboxPriorityBefore }): Promise<{ before?: InboxPriorityBefore; told?: ToastShown }> => {
    try {
      const { before } = await inboxApi.priority(threadId, change);
      await afterWrite([threadId]);
      sortPriority();
      return { before };
    } catch (cause) {
      return { told: showError(cause) };
    }
  };
  /** Add to Priority (`on`) and Remove from Priority. */
  const setPriority = async (row: Pick<InboxListRow, 'thread_id' | 'subject'>, on: boolean) => {
    const threadId = row.thread_id;
    const subject = row.subject ?? '(no subject)';
    const { before } = await write(threadId, on);
    if (!before) return;
    const lead = on ? 'Added to Priority' : 'Removed from Priority';
    showToast({
      icon: 'check',
      about: `priority ${threadId}`,
      lead,
      name: subject,
      speech: `${lead}: “${subject}”.`,
      onUndo: () => write(threadId, { restore: before }).then(({ before: undone, told }) => (undone ? say(on ? 'Removed from Priority.' : 'Back in Priority.') : told)),
    });
  };
  return { setPriority };
}
