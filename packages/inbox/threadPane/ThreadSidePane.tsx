/**
 * The thread pane, "Work and decisions" (docs/agent-guides/inbox-window.md, "The thread pane"): beside its thread, in
 * the thread's own slot, the way a file opens beside it; it takes its room from the thread, never from the list. Where
 * the slot is too narrow for both it covers the thread (inside the slot), and on a phone it is a full-height sheet.
 * One slim head (its name and ×, or on a phone and over the thread "‹ Thread" first), then the three tabs (`.ib-seg`)
 * and the chosen tab's timeline. Escape closes it (after whatever inside the thread is open had its turn), as do × and
 * "‹ Thread". No shortcut of its own.
 */
import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import type { ThreadPaneTab } from '@plannotator/shared/inbox/thread-pane';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from '../shortcuts/guards';
import type { ThreadSidePaneShown } from './useThreadSidePane';
import { DecidedTab, TAB_LABEL, WaitingTab, WorkingTab, tabCount, tabName } from './PaneTabs';

export function ThreadSidePane({ shown, tab, onTab, onClose, covers, phone, host }: { shown: ThreadSidePaneShown; tab: ThreadPaneTab; onTab: (tab: ThreadPaneTab) => void; onClose: () => void; covers: boolean; phone: boolean; host: RefObject<HTMLElement | null> }) {
  const uid = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const tabRefs = useRef(new Map<ThreadPaneTab, HTMLButtonElement>());
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Focus comes into the pane as it opens, on its tab (the way in, a button or a popover's item, is behind).
  useEffect(() => {
    tabRefs.current.get(tab)?.focus({ preventScroll: true });
    // Only as it opens: a tab chosen later takes focus by its own press.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Escape: one rung above closing the thread (App's window listener, which skips a used Escape). Whatever owns the
  // key first keeps it: a field, a menu or popover, a dialog, an Escape something already used.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || isComposingKey(event) || modalOpen()) return;
      const from = keyTarget(event);
      if (from && (isEditableTarget(from) || inOverlay(from) || from.closest('[role="menu"], [role="listbox"], [role="dialog"]'))) return;
      // In a split view, an Escape in another pane's thread (or its pane) is that pane's.
      const other = from?.closest('section.ib-pane, .ib-tpane');
      if (other && !other.contains(sectionRef.current) && !sectionRef.current?.contains(other) && other !== host.current) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const counts: Record<ThreadPaneTab, number> = { working: shown.working.count, waiting: shown.waiting.length, decided: shown.decided.length };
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
      aria-label="Work and decisions"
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
        <h2 className="ib-tp-title">Work and decisions</h2>
        {!full && (
          <Tip content="Close">
            <button type="button" className="ib-iconbtn" onClick={onClose} aria-label="Close Work and decisions" data-thread-pane-close="">
              <Icon name="x" size={16} />
            </button>
          </Tip>
        )}
      </div>
      <div className="ib-seg ib-tp-tabs" role="tablist" aria-label="Work and decisions" onKeyDown={onTabKey}>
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
              {TAB_LABEL[id]}
              {n && <span className="ib-tp-n">{n}</span>}
            </button>
          );
        })}
      </div>
      <div className="ib-tp-body" role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-${tab}`} data-thread-pane-panel={tab}>
        {tab === 'working' && <WorkingTab lists={shown.working.lists} />}
        {tab === 'waiting' && <WaitingTab items={shown.waiting} onJump={shown.jump} />}
        {tab === 'decided' && <DecidedTab items={shown.decided} onJump={shown.jump} />}
      </div>
    </section>
  );
}
