/**
 * Multiple Inboxes: App's side. A switch reads the list again for the new Inbox (from scratch: its rows are another
 * Inbox's) and goes to that Inbox's list; a link to a thread (`#thread=<id>`) in another Inbox switches to its Inbox
 * and keeps the thread open.
 *
 * The feature's switch comes with the settings (`inboxes: { on: true }`, config.json `inboxMultipleInboxes`): `on` is
 * the settings answer's word (null before one). A change reads the list again, as it is now asked. Off, nothing here
 * sends a request. Returns whether it is on.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { get, resetListReads } from '../api';
import { inboxUrl } from '../inboxUrl';
import { writeRoute } from '../app/writeRoute';
import { currentInbox, inboxesSnapshot, onInboxShownChange, registerInboxListReader, setInboxesOn, subscribeInboxes, switchInbox } from './current';

export function useInboxWindow(refreshList: (adopt: boolean) => unknown, openThread: string | null, on: boolean | null, refreshCards?: () => unknown): boolean {
  const keepThread = useRef(false);
  const shown = useSyncExternalStore(subscribeInboxes, inboxesSnapshot, inboxesSnapshot).on;
  // The Board's cards are the Inbox shown's too: read again for another one (App's read skips it while the Board is off).
  useEffect(() => (refreshCards ? onInboxShownChange(() => void refreshCards()) : undefined), [refreshCards]);
  useEffect(() => {
    if (on === null || !setInboxesOn(on)) return;
    resetListReads();
    void refreshList(true);
  }, [on, refreshList]);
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
  // The thread a link opened: in its own Inbox (one small read per thread opened). Every time it is opened again (the
  // person switched away in between, which closes it), not only the first.
  useEffect(() => {
    if (!shown || !openThread) return;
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
  }, [openThread, shown]);
  return shown;
}
