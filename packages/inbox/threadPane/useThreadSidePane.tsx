/**
 * The thread pane's pieces for ThreadPane (docs/agent-guides/inbox-window.md, "The thread pane"), as useThreadSwarm
 * hands the swarm's: the header button, the pane, and the ways in from the foot's two popovers. ThreadPane only places
 * them. The model is built from what the thread already holds (`threadPaneModel`); a launched agent's permission
 * prompts are left out of Waiting on you and Decided. Not open on a new thread: neither whether it is open nor its tab
 * is kept (`openingTab`). A file or the other pane beside the thread closes it, and opening it closes them; so does
 * anything covering the thread (Artifacts, a guided review), and a thread with nothing left for it.
 * Experimental, off by default (threadPaneOn.ts): off, it builds nothing and hands ThreadPane nothing to place.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { replaceEqualDeep } from '@tanstack/react-query';
import { threadPaneModel, threadPaneWaitingCount, type ThreadPaneCardTarget, type ThreadPaneDecision, type ThreadPaneInput, type ThreadPaneTab, type ThreadPaneWaitingItem, type ThreadPaneWorking } from '@plannotator/shared/inbox/thread-pane';
import { usePaneScope } from '../panes/scope';
import { isEditableTarget } from '../shortcuts/guards';
import { Tip } from '../components/Tip';
import { ListCheckGlyph } from './ListCheckGlyph';
import { useThreadPaneSwitch } from './threadPaneOn';
import { takePaneOpenAsk, usePaneOpenAsked, useReportPaneFill } from './paneOffer';
import { ThreadSidePane, type PaneFocus } from './ThreadSidePane';
import { usePaneKeepsPlace } from './usePaneKeepsPlace';

/** What the pane shows: the model with permission prompts left out, and the way to a card. */
export interface ThreadSidePaneShown {
  tabs: ThreadPaneTab[];
  working: ThreadPaneWorking;
  waiting: ThreadPaneWaitingItem[];
  decided: ThreadPaneDecision[];
  jump: (target: ThreadPaneCardTarget) => void;
}

/**
 * The tab the pane opens on by itself: Waiting on you while something waits, else Working on, and Decided only when
 * nothing else has a row (the owner, 2026-12-28: "The last tab that should ever show is decided").
 */
function openingTab({ working, waiting, decided }: Pick<ThreadSidePaneShown, 'working' | 'waiting' | 'decided'>): ThreadPaneTab {
  if (threadPaneWaitingCount(waiting) > 0) return 'waiting';
  if (working.lists.length > 0) return 'working';
  return waiting.length === 0 && decided.length > 0 ? 'decided' : 'waiting';
}

/** The pane's width beside the thread, and the least the thread keeps beside it: below both, the pane covers the thread. */
export const THREAD_PANE_WIDTH = 400;
export const THREAD_BESIDE_PANE_MIN = 380;

/** A reply in progress in the thread: its box open, or a field of the thread holding focus. */
const replyInProgress = (thread: HTMLElement) => !!thread.querySelector('.ib-rbox:not([hidden])') || (thread.contains(document.activeElement) && isEditableTarget(document.activeElement));

/**
 * Whether the element is drawn, so it can take focus: a phone's bar short of room keeps the header button but hides it
 * (headFit.ts `pane`), and focus put on it would drop to the page.
 */
const drawn = (el: HTMLElement) => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0);

/** Whether the pane covers the thread whose section this is: drawn over it, or as a phone's sheet. */
export const paneOverThread = (section: HTMLElement | null): boolean =>
  !!section && (!!section.querySelector(':scope > [data-thread-pane-covers]') || !!section.parentElement?.querySelector(':scope > [data-thread-pane-covers]'));

/**
 * Whether the slot (the thread and the pane beside it) is too narrow for both: measured before paint and on each
 * resize. A slot that narrows past that line while a reply is in progress closes the pane instead (`onTooNarrow`):
 * it never covers the person's reply.
 */
function usePaneCovers(active: boolean, host: RefObject<HTMLElement | null>, onTooNarrow: () => void): boolean {
  const [covers, setCovers] = useState(false);
  const tooNarrow = useRef(onTooNarrow);
  tooNarrow.current = onTooNarrow;
  useLayoutEffect(() => {
    const thread = host.current;
    if (!active || !thread) return;
    let measured = false;
    let beside = false;
    const measure = () => {
      // The slot is the same either way: the thread and the pane beside it, or the thread alone with the pane inside.
      // The pane is the slot's own child, not always the thread's next one (a prototype window sits between them).
      const pane = [...(thread.parentElement?.children ?? [])].find((el): el is HTMLElement => el instanceof HTMLElement && el.matches('.ib-tpane')) ?? null;
      // Beside with the pane not found is half a measure: the decision stays as it is rather than flip.
      if (measured && beside && !pane) return;
      const gap = pane ? Math.max(0, pane.getBoundingClientRect().left - thread.getBoundingClientRect().right) : 0;
      const room = thread.getBoundingClientRect().width + (pane ? pane.getBoundingClientRect().width + gap : 0);
      const next = room < THREAD_PANE_WIDTH + THREAD_BESIDE_PANE_MIN;
      if (measured && beside && next && replyInProgress(thread)) return tooNarrow.current();
      measured = true;
      beside = !next;
      setCovers(next);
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
  disabled?: boolean;
  threadId: string;
  messages: ThreadPaneInput['messages'];
  open: ThreadPaneInput['open'];
  checklist: ThreadPaneInput['checklist'];
  phone: boolean;
  /** A file is open beside the thread. */
  fileOpen: boolean;
  closeFile: () => void;
  /** Something covers the thread (Artifacts, a guided review): the pane closes. */
  covered: boolean;
  /** The other pane that opens beside the thread: the two are never open together. */
  other: { open: boolean; close: () => void } | null;
  /** The thread's own way to a card (scroll, focus, ring). */
  jumpTo: (target: ThreadPaneCardTarget) => void;
  /** The thread's section: the pane sits after it, or over it when the slot is too narrow. */
  host: RefObject<HTMLElement | null>;
  /** The thread's scrolling body: its reading place is kept as the pane narrows and widens it. */
  body: RefObject<HTMLElement | null>;
}): { button: ReactNode; pane: ReactNode; into: (tab: ThreadPaneTab) => (() => void) | null; sig: string } {
  const { messages, phone, fileOpen, jumpTo, host, other } = input;
  // Experimental, off by default (threadPaneOn.ts). Off: nothing is compared or built, and nothing of the pane is drawn.
  const switchOn = useThreadPaneSwitch() && !input.disabled;
  // The one-time offer (useWorkDecisionsIntro.tsx): whether this thread would fill the pane, only while it is armed;
  // and its "Turn it on" asking for the pane here.
  useReportPaneFill(input.threadId, messages, input.open, input.checklist, input.disabled);
  const openAsked = usePaneOpenAsked(input.threadId);
  // Built again only when what it reads changed: the foot's lists are new arrays on every render of the thread, so
  // they are kept as the held ones while equal.
  const held = useRef<{ questions: ThreadPaneInput['open']['questions']; actions: ThreadPaneInput['open']['actions']; shown: boolean; lists: ThreadPaneInput['checklist']['lists'] } | null>(null);
  const reads = switchOn ? replaceEqualDeep(held.current, { questions: input.open.questions, actions: input.open.actions, shown: input.checklist.shown, lists: input.checklist.lists }) : null;
  held.current = reads;
  const shownModel = useMemo(() => {
    if (!reads) return null;
    const model = threadPaneModel({ messages, open: { questions: reads.questions, actions: reads.actions }, checklist: { shown: reads.shown, lists: reads.lists } });
    const waiting = model.waiting.items.filter((item) => !item.permission);
    const decided = model.decided.items.filter((item) => !item.permission);
    return { tabs: model.tabs, working: model.working, waiting, decided, offered: model.working.lists.length > 0 || waiting.length > 0 || decided.length > 0 };
  }, [messages, reads]);
  const offered = shownModel?.offered === true;

  // Open on a tab, for one thread: another thread starts closed.
  const [state, setState] = useState<{ thread: string; tab: ThreadPaneTab } | null>(null);
  const tab = state && state.thread === input.threadId ? state.tab : null;
  // Closed when another thread comes in (the slot keeps this hook across threads: back on this one it is still
  // closed), when the thread offers nothing any more (it never opens again by itself), when something covers the
  // thread, and when the other pane opens.
  if (state !== null && (tab === null || !offered || input.covered || other?.open)) setState(null);
  useEffect(() => {
    if (fileOpen) setState(null);
  }, [fileOpen]);
  const openOn = tab !== null && offered;
  const shownTab: ThreadPaneTab | null = openOn && shownModel ? (shownModel.tabs.includes(tab) ? tab : openingTab(shownModel)) : null;

  /**
   * Focus moves into the pane only on the person's own way in (`ask`, once each); a pane drawn again (beside ↔ over
   * the thread) keeps focus where it was, inside the pane if it was there (`carried`). A close with focus inside, by
   * the person or by itself (the slot narrowed, something covered the thread), puts focus on the header button, else
   * (a phone's bar gave it away) the header's ⋯, else the subject, unless something else took it meanwhile.
   */
  const focus = useRef<PaneFocus>({ ask: 0, taken: 0, carried: false }).current;
  const [, setAsk] = useState(0);
  const close = useCallback(() => setState(null), []);
  const covers = usePaneCovers(openOn && !phone, host, close);
  // In a split view, an Escape from the page itself is the active slot's (panes/scope.ts).
  const slotActive = usePaneScope().active;
  usePaneKeepsPlace(!openOn || phone ? 'none' : covers ? 'covers' : 'side', input.body, host, fileOpen);
  useLayoutEffect(() => {
    if (openOn) return;
    const returning = focus.carried && (!document.activeElement || document.activeElement === document.body);
    focus.carried = false;
    if (!returning) return;
    const thread = host.current;
    const ways = ['[data-thread-pane-button]', '.ib-phead [data-thread-more]', '.ib-subject'].map((s) => thread?.querySelector<HTMLElement>(s) ?? null);
    ways.find((el) => el !== null && drawn(el))?.focus({ preventScroll: true });
  }, [openOn, host, focus]);

  const { closeFile, threadId } = input;
  const show = useCallback(
    (next: ThreadPaneTab) => {
      if (fileOpen) closeFile();
      if (other?.open) other.close();
      setState({ thread: threadId, tab: next });
      focus.ask += 1;
      setAsk(focus.ask);
    },
    [fileOpen, closeFile, other, threadId, focus],
  );
  const jump = useCallback(
    (target: ThreadPaneCardTarget) => {
      // On a phone and over the thread the card is under the pane: it goes, then the thread lands on the card.
      if (phone || covers) {
        setState(null);
        requestAnimationFrame(() => jumpTo(target));
      } else jumpTo(target);
    },
    [phone, covers, jumpTo],
  );
  // "Turn it on" in the offer: once the switch is on and this thread offers the pane, it opens as its button would.
  useEffect(() => {
    if (!openAsked || !offered || !shownModel || openOn) return;
    takePaneOpenAsk();
    show(openingTab(shownModel));
  }, [openAsked, offered, shownModel, openOn, show]);

  if (!offered || !shownModel) return { button: null, pane: null, into: () => null, sig: '' };
  // As the foot's button counts: a question picked in the draft is listed, not counted.
  const waitingCount = threadPaneWaitingCount(shownModel.waiting);
  const button = (
    <Tip content={openOn ? 'Close Work and decisions' : waitingCount > 0 ? `Work and decisions · ${waitingCount} waiting on you` : 'Work and decisions'}>
      <button
        type="button"
        className="ib-iconbtn ib-artbtn ib-tp-btn"
        aria-label={waitingCount > 0 ? `Work and decisions, ${waitingCount} waiting on you` : 'Work and decisions'}
        aria-pressed={openOn}
        onClick={() => (openOn ? close() : show(openingTab(shownModel)))}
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
        onTab={(next) => setState({ thread: threadId, tab: next })}
        onClose={close}
        covers={covers}
        phone={phone}
        active={slotActive}
        host={host}
        focus={focus}
      />
    ) : null;
  // Over the thread, inside its own slot: drawn into the thread's section, which it then covers.
  const pane = sidePane && covers && !phone && host.current ? createPortal(sidePane, host.current) : sidePane;
  // A phone's foot sheets keep their rows on one line: the header button is its way in there.
  const into = (to: ThreadPaneTab) => (!phone && shownModel.tabs.includes(to) ? () => show(to) : null);
  return { button, pane, into, sig: `tp${waitingCount}` };
}
