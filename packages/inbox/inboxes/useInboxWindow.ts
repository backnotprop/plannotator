/**
 * Multiple Inboxes: App's side. A switch reads the list again for the new Inbox (from scratch: its rows are another
 * Inbox's) and goes to that Inbox's list; a link to a thread (`#thread=<id>`) in another Inbox switches to its Inbox
 * and keeps the thread open.
 */
import { useEffect, useRef } from 'react';
import { get, resetListReads } from '../api';
import { inboxUrl } from '../inboxUrl';
import { writeRoute } from '../app/writeRoute';
import { currentInbox, registerInboxListReader, switchInbox } from './current';

export function useInboxWindow(refreshList: (adopt: boolean) => unknown, openThread: string | null): void {
  const keepThread = useRef(false);
  useEffect(() => {
    registerInboxListReader(() => {
      resetListReads();
      if (!keepThread.current) writeRoute({ page: 'inbox', project: null, thread: null });
      keepThread.current = false;
      // Adopted at once: the rows are the new Inbox's, never "N new · Show" over the old ones.
      void refreshList(true);
    });
    return () => registerInboxListReader(null);
  }, [refreshList]);
  // The thread a link opened: in its own Inbox (one small read per thread opened).
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!openThread || asked.current === openThread) return;
    asked.current = openThread;
    let live = true;
    get<{ thread_inbox?: string }>(inboxUrl(`/inboxes?thread=${encodeURIComponent(openThread)}`))
      .then((answer) => {
        if (!live || !answer.thread_inbox || answer.thread_inbox === currentInbox()) return;
        keepThread.current = true;
        switchInbox(answer.thread_inbox);
      })
      .catch(() => {
        // An older Inbox (no route), or a thread gone: the window stays where it is.
      });
    return () => {
      live = false;
    };
  }, [openThread]);
}
