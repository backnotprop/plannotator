import type { InboxListRow, InboxPriorityBefore } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import type { InboxToastModel } from './components/Toast';
import { waitsInPriority } from './priority';

interface PriorityHost {
  rowOf: (threadId: string) => InboxListRow | undefined;
  showError: (cause: unknown) => void;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  dismissToast: () => void;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  say: (text: string) => void;
  /** Priority's order, sorted whole, while that view shows; any other list keeps its rows' places. */
  sortPriority: () => void;
}

export function priorityWrites({ rowOf, showError, showToast, dismissToast, afterWrite, say, sortPriority }: PriorityHost) {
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
    const now = rowOf(threadId);
    const stays = now !== undefined && waitsInPriority(now);
    showToast({
      icon: 'check',
      lead: stays ? 'Back in its usual place' : 'Ranking cleared',
      detail: `“${subject}”`,
      speech: stays ? `“${subject}” is back in its usual place.` : `Ranking of “${subject}” cleared.`,
      onUndo: () => {
        dismissToast();
        void write(threadId, { restore: before }).then((undone) => undone && say('Back in Priority.'));
      },
    });
  };
  return { clearRanking };
}
