import type { InboxListRow, InboxPriorityBefore } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import type { InboxToastModel } from './components/Toast';

interface PriorityHost {
  showError: (cause: unknown) => void;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  dismissToast: () => void;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  say: (text: string) => void;
  /** Priority's order, sorted whole, while that view shows; any other list keeps its rows' places. */
  sortPriority: () => void;
}

export function priorityWrites({ showError, showToast, dismissToast, afterWrite, say, sortPriority }: PriorityHost) {
  const write = async (threadId: string, change: false | { restore: InboxPriorityBefore }): Promise<InboxPriorityBefore | null> => {
    try {
      const { before } = await inboxApi.priority(threadId, change);
      await afterWrite([threadId]);
      sortPriority();
      return before;
    } catch (cause) {
      showError(cause);
      return null;
    }
  };
  const clearRanking = async (row: Pick<InboxListRow, 'thread_id' | 'subject'>) => {
    const threadId = row.thread_id;
    const subject = row.subject ?? '(no subject)';
    const before = await write(threadId, false);
    if (!before) return;
    showToast({
      icon: 'check',
      lead: 'Ranking cleared',
      detail: `“${subject}”`,
      speech: `Ranking of “${subject}” cleared.`,
      onUndo: () => {
        dismissToast();
        void write(threadId, { restore: before }).then((undone) => undone && say('Back in Priority.'));
      },
    });
  };
  return { clearRanking };
}
