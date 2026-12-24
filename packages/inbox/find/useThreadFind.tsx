import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { firstWindow } from '../panes/firstWindow';
import { findKeyIs, noteUsed, useFindKeyPanes } from '../shortcuts/findKey';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { drawnMessages } from '../thread/drawnMessages';
import { NO_IDS, type FoldState } from '../thread/helpers';
import { ThreadFind, type FindPane } from './ThreadFind';

/** The button, or the field in its place. It keeps for itself whether it is open: the thread does not draw again. */
function FindSpot({ pane, start, button, tab }: { pane: FindPane; start: RefObject<(() => void) | null>; button: boolean; tab: boolean }) {
  const [open, setOpen] = useState(false);
  /** Where the focus was when the key was pressed: closing gives it back. */
  const cameFrom = useRef<HTMLElement | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const section = () => pane.bodyRef.current?.closest('section.ib-pane');
  useEffect(() => noteUsed(section()), []); // eslint-disable-line react-hooks/exhaustive-deps
  useShortcutScope({
    scope: inboxThreadShortcuts,
    handlers: {
      find: {
        when: (event) => findKeyIs(event, section()),
        handle: () => {
          cameFrom.current = document.activeElement as HTMLElement | null;
          setOpen(true);
          field.current?.select();
        },
      },
    },
  });
  useEffect(() => {
    start.current = () => setOpen(true);
    return () => {
      start.current = null;
    };
  }, [start]);
  const close = () => {
    const from = cameFrom.current;
    cameFrom.current = null;
    if (from?.isConnected) from.focus({ preventScroll: true });
    noteUsed(section());
    setOpen(false);
    if (from && (from === document.body || document.activeElement === from)) return;
    const pick = tab ? document.querySelector('[data-worker-tools]') : pane.bodyRef.current?.parentElement;
    requestAnimationFrame(() => pick?.querySelector<HTMLElement>('[data-find-open], [data-thread-more]')?.focus({ preventScroll: true }));
  };
  if (open) return <ThreadFind pane={pane} fieldRef={field} onClose={close} />;
  return button && (
    <Tip content="Search this thread">
      <button type="button" className="ib-iconbtn" onClick={() => setOpen(true)} aria-label="Search this thread" data-find-open=""><Icon name="search" size={16} /></button>
    </Tip>
  );
}

/** Search in the open thread. A phone and a coordinator's tab have no room for its button (`inMenu`: the ⋯ menu's row). */
export function useThreadFind(from: {
  thread: InboxThread;
  bodyRef: RefObject<HTMLDivElement | null>;
  launchOn: boolean;
  unfold: (id: string) => boolean;
  stopHold: () => void;
  loadHistory?: () => Promise<unknown>;
  folds: readonly [{ readonly current: FoldState }, (fold: FoldState) => void];
  /** What Reviews leaves out above its first review, and the thread that shows it. */
  earlier: readonly [ReadonlySet<string>, string | null, (threadId: string | null) => void];
}, { offered, phone, tab }: { offered: boolean; phone: boolean; tab: boolean }) {
  const { thread, bodyRef, launchOn, unfold, stopHold, loadHistory, folds: [fold, setFold], earlier: [leftOut, shownIn, setShownIn] } = from;
  const pane: FindPane = {
    threadId: thread.thread_id, messages: thread.messages, partial: !!firstWindow(thread), bodyRef, stopHold, loadHistory,
    drawnTest: () => drawnMessages(thread.messages, { launchOn, hidden: NO_IDS }),
    unfold: (id) => {
      const opened = unfold(id);
      if (!leftOut.has(id)) return opened;
      setShownIn(thread.thread_id);
      return true;
    },
    keepFolds: () => {
      const was = fold.current;
      return () => {
        setFold(was);
        setShownIn(shownIn);
      };
    },
  };
  // Also with no search to offer (one message): the key is then the browser's, not the list's.
  useFindKeyPanes();
  useEffect(() => noteUsed(bodyRef.current?.closest('section.ib-pane')), [thread.thread_id]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = useRef<(() => void) | null>(null);
  const spot: ReactNode = offered && <FindSpot key={`find-${thread.thread_id}`} pane={pane} start={start} button={!phone && !tab} tab={tab} />;
  return { inBar: spot, inMenu: offered && (phone || tab) ? () => start.current?.() : undefined };
}
