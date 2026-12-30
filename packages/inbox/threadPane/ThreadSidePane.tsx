/**
 * The thread pane, "Work and decisions" (docs/agent-guides/inbox-window.md, "The thread pane"): beside its thread, in
 * the thread's own slot, the way a file opens beside it; it takes its room from the thread, never from the list. Where
 * the slot is too narrow for both it covers the thread (inside the slot), and on a phone it is a full-height sheet;
 * either way the thread under it is inert. One slim head (its name and ×, or on a phone and over the thread "‹ Thread"
 * first), then the three tabs (`.ib-seg`) and the chosen tab's timeline. Escape closes it (after whatever inside the
 * thread is open had its turn), as do × and "‹ Thread". No shortcut of its own.
 */
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { threadPaneWaitingCount, type ThreadPaneTab } from '@plannotator/shared/inbox/thread-pane';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { STRANGERS_MARKUP, selectionToolbarShowing } from '../selectionToolbar';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from '../shortcuts/guards';
import type { ThreadSidePaneShown } from './useThreadSidePane';
import { DecidedTab, TAB_LABEL, WaitingTab, WorkingTab, tabCount, tabName } from './PaneTabs';

/**
 * Where focus goes, kept by the hook across the pane being drawn again: `ask` counts the person's ways in, `taken` the
 * last one the pane answered by focusing its tab, `carried` whether focus was inside the pane when it was last removed.
 */
export interface PaneFocus {
  ask: number;
  taken: number;
  carried: boolean;
}

/** Whether a tab's panel holds nothing that takes focus, so the panel itself takes it (a screen reader reaches it). */
function panelEmptyOfButtons(tab: ThreadPaneTab, shown: ThreadSidePaneShown): boolean {
  if (tab === 'waiting') return shown.waiting.length === 0;
  if (tab === 'decided') return shown.decided.length === 0;
  return !shown.working.lists.some((list) => list.steps.some((s) => s.status === 'done' || s.status === 'dropped'));
}

/** A layer over the window that holds the keys (a prototype window, a modal): its Escape is its own, not the pane's. */
const modalLayerOpen = (): boolean => [...document.querySelectorAll('[aria-modal="true"], [data-prototype-window]')].some((el) => !el.closest(STRANGERS_MARKUP));

export function ThreadSidePane({ shown, tab, onTab, onClose, covers, phone, active, host, focus }: { shown: ThreadSidePaneShown; tab: ThreadPaneTab; onTab: (tab: ThreadPaneTab) => void; onClose: () => void; covers: boolean; phone: boolean; active: boolean; host: RefObject<HTMLElement | null>; focus: PaneFocus }) {
  const uid = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const tabRefs = useRef(new Map<ThreadPaneTab, HTMLButtonElement>());
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const activeRef = useRef(active);
  activeRef.current = active;

  // Drawn again (beside the thread ↔ over it): focus that was inside stays inside, on the tab; never taken from elsewhere.
  useLayoutEffect(() => {
    if (focus.carried) tabRefs.current.get(tabRef.current)?.focus({ preventScroll: true });
    focus.carried = false;
    const section = sectionRef.current;
    return () => {
      focus.carried = !!section && section.contains(document.activeElement);
    };
  }, [focus]);
  // The person's own way in (the header button, a popover's item): focus comes onto the tab it opened, once.
  useEffect(() => {
    if (focus.ask === focus.taken) return;
    focus.taken = focus.ask;
    tabRefs.current.get(tabRef.current)?.focus({ preventScroll: true });
  });

  // Over the thread or as a phone's sheet, the thread under it is out of reach (Tab, a screen reader) until it closes,
  // a part of the thread drawn while it is covered too. Only what this marked is unmarked.
  useLayoutEffect(() => {
    const thread = host.current;
    if (!thread || !(covers || phone)) return;
    const marked: Element[] = [];
    const mark = (el: Element) => {
      if (el === sectionRef.current || el.hasAttribute('inert')) return;
      el.setAttribute('inert', '');
      marked.push(el);
    };
    if (phone) mark(thread);
    else for (const el of [...thread.children]) mark(el);
    const later =
      phone || typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            for (const record of records) for (const node of record.addedNodes) if (node instanceof Element && node.parentElement === thread) mark(node);
          });
    later?.observe(thread, { childList: true });
    return () => {
      later?.disconnect();
      for (const el of marked) el.removeAttribute('inert');
    };
  }, [covers, phone, host]);

  // Escape: one rung above closing the thread (App's window listener, which skips a used Escape). Only an Escape from
  // this thread or this pane, or from the page itself in the active slot of a split view (as ReferencedFilePane takes
  // it): one in a review, the Ask AI window or another pane is theirs. Whatever owns the key first keeps it: a field, a
  // menu or popover, a dialog or a prototype window over the window, words selected in a message (their toolbar), an
  // Escape something already used.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || isComposingKey(event) || modalOpen() || modalLayerOpen() || selectionToolbarShowing()) return;
      const from = keyTarget(event);
      const ours = !from || from === document.body ? activeRef.current : !!host.current?.contains(from) || !!sectionRef.current?.contains(from);
      if (!ours || (from && (isEditableTarget(from) || inOverlay(from) || from.closest('[role="menu"], [role="listbox"], [role="dialog"], [data-chat-window]')))) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [host]);

  const counts: Record<ThreadPaneTab, number> = { working: shown.working.count, waiting: threadPaneWaitingCount(shown.waiting), decided: shown.decided.length };
  const onTabKey = (event: ReactKeyboardEvent) => {
    const at = shown.tabs.indexOf(tab);
    const next = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? shown.tabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const to = shown.tabs[(next + shown.tabs.length) % shown.tabs.length]!;
    onTab(to);
    tabRefs.current.get(to)?.focus();
  };
  const full = covers || phone;
  return (
    <section
      ref={sectionRef}
      className={`ib-view ib-tpane${phone ? ' ib-full ib-phone' : covers ? ' ib-tp-covers' : ''}`}
      aria-labelledby={`${uid}-title`}
      data-thread-pane=""
      data-thread-pane-covers={full ? '' : undefined}
    >
      <div className="ib-tp-head">
        {full && (
          <button type="button" className="ib-pback" onClick={onClose} aria-label="Back to the thread" data-thread-pane-back="">
            <Icon name="chevL" size={phone ? 18 : 16} />
            <span className="ib-pback-l">Thread</span>
          </button>
        )}
        <h2 className="ib-tp-title" id={`${uid}-title`}>
          Work and decisions
        </h2>
        {!full && (
          <Tip content="Close">
            <button type="button" className="ib-iconbtn" onClick={onClose} aria-label="Close Work and decisions" data-thread-pane-close="">
              <Icon name="x" size={16} />
            </button>
          </Tip>
        )}
      </div>
      <div className="ib-seg ib-tp-tabs" role="tablist" aria-label="Sections" onKeyDown={onTabKey}>
        {shown.tabs.map((id) => {
          const on = id === tab;
          const n = id === 'working' ? '' : tabCount(counts[id]);
          return (
            <button
              key={id}
              ref={(el) => {
                if (el) tabRefs.current.set(id, el);
                else tabRefs.current.delete(id);
              }}
              type="button"
              role="tab"
              id={`${uid}-${id}`}
              className="ib-seg-o"
              data-on={on ? '' : undefined}
              data-thread-pane-tab={id}
              aria-selected={on}
              aria-controls={`${uid}-panel`}
              aria-label={tabName(id, counts[id])}
              tabIndex={on ? 0 : -1}
              onClick={() => onTab(id)}
            >
              <span className="ib-tp-l" data-label={TAB_LABEL[id]}>
                {TAB_LABEL[id]}
              </span>
              {n && <span className="ib-tp-n">{n}</span>}
            </button>
          );
        })}
      </div>
      <div
        className="ib-tp-body"
        role="tabpanel"
        id={`${uid}-panel`}
        aria-labelledby={`${uid}-${tab}`}
        tabIndex={panelEmptyOfButtons(tab, shown) ? 0 : undefined}
        data-thread-pane-panel={tab}
      >
        {tab === 'working' && <WorkingTab lists={shown.working.lists} />}
        {tab === 'waiting' && <WaitingTab items={shown.waiting} onJump={shown.jump} />}
        {tab === 'decided' && <DecidedTab items={shown.decided} onJump={shown.jump} />}
      </div>
    </section>
  );
}
