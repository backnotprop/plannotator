/**
 * What New message's form stands in: the native modal (every New message by default, and always New review, New
 * coordinator, a phone's), or a thread pane beside the list (`beside`, draftThreads.ts): a pane header with the thread's
 * name and a close button, and the form as the prompt box at the pane's bottom, To, Thread and Board joined to its top
 * (draftThread.css). The form is the same either way and knows only `beside`; what a modal alone has (the top layer, the
 * backdrop's close, the browser's own close request) stays with the dialog.
 *
 * Seam: threads dragged from the list into a new thread. A reply box is a drop target of the window's one thread drag
 * (threadDrag.ts `registerThreadDropTarget`, at `THREAD_DROP_LAYER.reply`); the box below is where the same call goes
 * once a New message draft can hold picked threads. Until then a dragged thread has nowhere to be kept here.
 */
import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import type { ComposeBeside } from './draftThreads';

type ShellProps = Omit<ComponentProps<'dialog'>, 'ref'> & {
  ref: RefObject<HTMLDialogElement | null>;
  beside: ComposeBeside | null | undefined;
  /** The thread's name for the pane's header. */
  name: string;
  /** The header's close button: the form's own close, which keeps the words. */
  onLeave: () => void;
};

export function ComposeShell({ beside, name, onLeave, ref, ...dialog }: ShellProps) {
  const room = useRef<HTMLDivElement>(null);
  const seat = beside?.seat;
  // The box grows with the words, so the room its lists open into shrinks: they end where the room does (draftThread.css).
  useLayoutEffect(() => {
    const above = room.current;
    if (!seat || !above || typeof ResizeObserver === 'undefined') return;
    const measure = () => seat.style.setProperty('--ib-dtroom', `${Math.floor(above.getBoundingClientRect().height)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(above);
    return () => observer.disconnect();
  }, [seat]);
  if (!beside) return <dialog ref={ref} {...dialog} />;
  const { children, onCancel: _cancel, onClick: _backdrop, role: _role, 'aria-modal': _modal, className: _class, ...box } = dialog;
  return createPortal(
    <>
      <div className="ib-phead">
        <h2 className="ib-phsubj ib-subject" dir="auto" tabIndex={-1} data-header-subject="">
          <span className="ib-phsubj-t" data-header-title="">
            {name}
          </span>
        </h2>
        <span className="ib-vsep" aria-hidden="true" />
        <button type="button" className="ib-iconbtn" onClick={onLeave} aria-label="Close the draft" data-draft-thread-close="">
          <Icon name="x" />
        </button>
      </div>
      <div ref={room} className="ib-dtroom" />
      {/* The form reads its host as an element only (its size, its fields), never as a dialog, beside the list. */}
      <div {...(box as ComponentProps<'div'>)} ref={ref as RefObject<HTMLDivElement | null>} className="ib-cp ib-cp-beside" role="group">
        {children}
      </div>
    </>,
    beside.seat,
  );
}
