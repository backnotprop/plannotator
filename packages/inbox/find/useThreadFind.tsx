import { useState, type ReactNode, type RefObject } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { firstWindow } from '../panes/firstWindow';
import { drawnMessages } from '../thread/drawnMessages';
import { NO_IDS, type FoldState } from '../thread/helpers';
import { ThreadFind, type FindPane } from './ThreadFind';

/**
 * Search in the open thread: its button in the bar, and the field that takes the button's place. A phone and a
 * coordinator's tab have no room for the button (`inMenu`: the ⋯ menu's row), and the tab's field floats over its messages.
 */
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
  const [openIn, setOpenIn] = useState<string | null>(null);
  const open = offered && openIn === pane.threadId;
  const start = () => setOpenIn(pane.threadId);
  const close = () => {
    setOpenIn(null);
    const section = pane.bodyRef.current?.parentElement;
    requestAnimationFrame(() => (tab ? document : section)?.querySelector<HTMLElement>(tab ? '[data-worker-tools] [data-thread-more]' : '[data-find-open], [data-thread-more]')?.focus({ preventScroll: true }));
  };
  const field = open ? <ThreadFind key={pane.threadId} pane={pane} floating={tab} onClose={close} /> : null;
  const button: ReactNode = offered && !phone && (
    <Tip content="Search this thread">
      <button type="button" className="ib-iconbtn" onClick={start} aria-label="Search this thread" data-find-open=""><Icon name="search" size={16} /></button>
    </Tip>
  );
  return { open, inBar: tab ? null : (field ?? button), floating: tab ? field : null, inMenu: offered && (phone || tab) ? start : undefined };
}
