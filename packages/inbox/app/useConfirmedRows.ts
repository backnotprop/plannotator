import { useState, type Dispatch, type SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { ListModel } from '../api';
import { withConfirmedRows } from '../data/apply/list';
import { putList } from '../data/queries/list';
import { heldThread } from '../data/queries/thread';
import type { StreamReads } from '../data/streamedList';
import { listGroups, refreshHeldRows, type OpenThread } from '../held';

/** A successful look or reply brings the server's row even when the next list read times out. */
export function useConfirmedRows(
  client: QueryClient,
  latest: { current: ListModel | null },
  setShown: Dispatch<SetStateAction<InboxListSection[] | null>>,
  open: () => OpenThread | null,
) {
  const [pending] = useState(() => new Set<Map<string, InboxListRow>>());
  const put = (list: ListModel) => {
    latest.current = list;
    putList(client, list);
  };
  const take = (row?: InboxListRow | null) => {
    const list = latest.current;
    if (!list || !row) return;
    const next = withConfirmedRows(list, new Map([[row.thread_id, row]]));
    if (next === list) return;
    for (const answers of pending) answers.set(row.thread_id, row);
    put(next);
    setShown((current) => current && refreshHeldRows(current, listGroups(next), open()));
  };
  return {
    take,
    put,
    // Only reads already on their way can predate this answer. A fresh read may have a new
    // Mark unread, including one from another window, without any change to the messages.
    watch() {
      const answers = new Map<string, InboxListRow>();
      pending.add(answers);
      return {
        apply: (list: ListModel, held: ListModel | null) => held && held.serverSession === list.serverSession ? withConfirmedRows(list, answers) : list,
        done: () => pending.delete(answers),
      };
    },
    sent(id: string, seq: number, reads: StreamReads) {
      // Both the Send's own answer and the read after a linked reply land in the thread cache.
      take(heldThread(client, id)?.row);
      return reads.ofSend(id, seq);
    },
  };
}
