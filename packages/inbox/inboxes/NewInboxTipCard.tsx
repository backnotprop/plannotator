/**
 * The New Inbox tip's card (rules in newInbox.ts): the other tips' coach card (`.ib-tour-coach.ib-ctip`), one line and
 * a close, under the sidebar's header with its arrow on the header's +. Drawn into the window's root (the sidebar
 * clips what leaves it) at the header's place, kept there on a resize. It never takes focus.
 */
import { useId, useLayoutEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { closeNewInboxTip, NEW_INBOX_TIP_WORDS } from './newInbox';

/** px. The card's width (its sentence on one line), and the gap between the header and the card. */
const WIDTH = 300;
const GAP = 4;

export function NewInboxTipCard({ header, leaving }: { header: RefObject<HTMLElement | null>; leaving: boolean }) {
  const lineId = useId();
  const [place, setPlace] = useState<{ top: number; left: number; arrow: number } | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const head = header.current;
      if (!head) return;
      setRoot(head.closest<HTMLElement>('.pn-inbox'));
      const box = head.getBoundingClientRect();
      const plus = head.querySelector<HTMLElement>('[data-ibx-plus]')?.getBoundingClientRect();
      const left = Math.max(8, Math.min(box.left, window.innerWidth - WIDTH - 8));
      const arrow = plus ? plus.left + plus.width / 2 - left - 5 : 24;
      setPlace({ top: box.bottom + GAP, left, arrow: Math.max(12, Math.min(arrow, WIDTH - 22)) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [header]);
  if (!root) return null;
  return createPortal(
    <div
      className="ib-tour-coach ib-ctip ib-ibx-tip"
      role="group"
      aria-labelledby={lineId}
      aria-hidden={leaving || undefined}
      data-new-inbox-tip=""
      data-side="below"
      data-leaving={leaving ? '' : undefined}
      style={place ? { top: place.top, left: place.left, width: WIDTH } : { visibility: 'hidden' }}
    >
      <span className="ib-ctip-arrow" data-side="up" aria-hidden="true" style={place ? { left: place.arrow } : undefined} />
      <p id={lineId}>{NEW_INBOX_TIP_WORDS}</p>
      <button
        type="button"
        className="ib-ibx-tipx"
        aria-label="Close"
        data-new-inbox-tip-close=""
        tabIndex={leaving ? -1 : undefined}
        // A pointer press never moves focus.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={closeNewInboxTip}
      >
        <Icon name="x" size={14} />
      </button>
    </div>,
    root,
  );
}
