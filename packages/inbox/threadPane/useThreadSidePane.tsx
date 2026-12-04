/**
 * The thread pane's pieces for ThreadPane (docs/agent-guides/inbox-window.md, "The thread pane"), as useThreadSwarm
 * hands the swarm's: the header button, the pane, and the ways in from the foot's two popovers. ThreadPane only places
 * them. The model is built from what the thread already holds (`threadPaneModel`); a launched agent's permission
 * prompts are left out of Waiting on you and Decided. Not open on a new thread (whether it is open is not kept); the
 * tab last used is (paneMemory.ts). A file opening beside the thread closes it, and opening it closes the file.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { threadPaneModel, type ThreadPaneCardTarget, type ThreadPaneDecision, type ThreadPaneInput, type ThreadPaneTab, type ThreadPaneWaitingItem, type ThreadPaneWorking } from '@plannotator/shared/inbox/thread-pane';
import { Tip } from '../components/Tip';
import { ListCheckGlyph } from './ListCheckGlyph';
import { THREAD_PANE_SHOWN, keepPaneTab, paneTabFor, readPaneTab } from './paneMemory';
import { ThreadSidePane } from './ThreadSidePane';

/** What the pane shows: the model with permission prompts left out, and the way to a card. */
export interface ThreadSidePaneShown {
  tabs: ThreadPaneTab[];
  working: ThreadPaneWorking;
  waiting: ThreadPaneWaitingItem[];
  decided: ThreadPaneDecision[];
  jump: (target: ThreadPaneCardTarget) => void;
}

/** The pane's width beside the thread, and the least the thread keeps beside it: below both, the pane covers the thread. */
export const THREAD_PANE_WIDTH = 400;
export const THREAD_BESIDE_PANE_MIN = 380;

/** Whether the slot (the thread and the pane beside it) is too narrow for both: measured before paint and on each resize. */
function usePaneCovers(active: boolean, host: RefObject<HTMLElement | null>): boolean {
  const [covers, setCovers] = useState(false);
  useLayoutEffect(() => {
    const thread = host.current;
    if (!active || !thread) return;
    const measure = () => {
      const beside = thread.nextElementSibling instanceof HTMLElement && thread.nextElementSibling.matches('.ib-tpane') ? thread.nextElementSibling : null;
      const gap = beside ? Math.max(0, beside.getBoundingClientRect().left - thread.getBoundingClientRect().right) : 0;
      const room = thread.getBoundingClientRect().width + (beside ? beside.getBoundingClientRect().width + gap : 0);
      setCovers(room < THREAD_PANE_WIDTH + THREAD_BESIDE_PANE_MIN);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(thread);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [active, host]);
  return active && covers;
}

export function useThreadSidePane(input: {
  threadId: string;
  messages: ThreadPaneInput['messages'];
  open: ThreadPaneInput['open'];
  checklist: ThreadPaneInput['checklist'];
  phone: boolean;
  /** A file is open beside the thread. */
  fileOpen: boolean;
  closeFile: () => void;
  /** The thread's own way to a card (scroll, focus, ring). */
  jumpTo: (target: ThreadPaneCardTarget) => void;
  /** The thread's section: the pane sits after it, or over it when the slot is too narrow. */
  host: RefObject<HTMLElement | null>;
}): { button: ReactNode; pane: ReactNode; into: (tab: ThreadPaneTab) => (() => void) | null } {
  const { messages, open: openLists, checklist, phone, fileOpen, jumpTo, host } = input;
  const model = useMemo(() => threadPaneModel({ messages, open: openLists, checklist }), [messages, openLists, checklist]);
  const shownModel = useMemo(() => {
    const waiting = model.waiting.items.filter((item) => !item.permission);
    const decided = model.decided.items.filter((item) => !item.permission);
    return { tabs: model.tabs, working: model.working, waiting, decided, offered: model.working.lists.length > 0 || waiting.length > 0 || decided.length > 0 };
  }, [model]);
  const offered = THREAD_PANE_SHOWN && shownModel.offered;

  const [tab, setTab] = useState<ThreadPaneTab | null>(null);
  useEffect(() => setTab(null), [input.threadId]);
  useEffect(() => {
    if (fileOpen) setTab(null);
  }, [fileOpen]);
  const openOn = tab !== null && offered;
  const shownTab: ThreadPaneTab | null = openOn ? (shownModel.tabs.includes(tab) ? tab : paneTabFor(shownModel.tabs, shownModel.waiting.length, null)) : null;
  const covers = usePaneCovers(openOn && !phone, host);

  const closeFile = input.closeFile;
  const show = useCallback(
    (next: ThreadPaneTab) => {
      if (fileOpen) closeFile();
      keepPaneTab(next);
      setTab(next);
    },
    [fileOpen, closeFile],
  );
  const close = useCallback(() => setTab(null), []);
  const jump = useCallback(
    (target: ThreadPaneCardTarget) => {
      // On a phone and over the thread the card is under the pane: it goes, then the thread lands on the card.
      if (phone || covers) {
        setTab(null);
        requestAnimationFrame(() => jumpTo(target));
      } else jumpTo(target);
    },
    [phone, covers, jumpTo],
  );

  if (!offered) return { button: null, pane: null, into: () => null };
  const waitingCount = shownModel.waiting.length;
  const button = (
    <Tip content={openOn ? 'Close Work and decisions' : 'Work and decisions'}>
      <button
        type="button"
        className="ib-iconbtn ib-artbtn ib-tp-btn"
        aria-label={waitingCount > 0 ? `Work and decisions, ${waitingCount} waiting on you` : 'Work and decisions'}
        aria-pressed={openOn}
        onClick={() => (openOn ? close() : show(paneTabFor(shownModel.tabs, waitingCount, readPaneTab())))}
        data-thread-pane-button=""
      >
        <ListCheckGlyph size={17} />
        {waitingCount > 0 && (
          <span className="ib-artbtn-n" aria-hidden="true" data-thread-pane-count="">
            {waitingCount}
          </span>
        )}
      </button>
    </Tip>
  );
  const sidePane =
    shownTab !== null ? (
      <ThreadSidePane
        shown={{ tabs: shownModel.tabs, working: shownModel.working, waiting: shownModel.waiting, decided: shownModel.decided, jump }}
        tab={shownTab}
        onTab={(next) => {
          keepPaneTab(next);
          setTab(next);
        }}
        onClose={close}
        covers={covers}
        phone={phone}
        host={host}
      />
    ) : null;
  // Over the thread, inside its own slot: drawn into the thread's section, which it then covers.
  const pane = sidePane && covers && !phone && host.current ? createPortal(sidePane, host.current) : sidePane;
  return { button, pane, into: (to) => (shownModel.tabs.includes(to) ? () => show(to) : null) };
}
