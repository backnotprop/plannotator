/**
 * A menu's rows as a phone's sheet (`.ib-pm-pos[data-phone]`) when they can outgrow the screen: the list's ⋮ menu
 * (the owner, 2026-12-08, "I don't have a way to exit filters on mobile") and a thread's ⋯. A head that stays in view while the rows
 * scroll under it: BottomSheet's grab handle, the menu's name, and the sidebar sheet's X (`.ib-sheet-close`, named
 * "Close"). It closes by the X, a drag down on the head (BottomSheet's rule, sheetDrag.ts), a tap on the backdrop the
 * sheet leaves above it (inbox.css), or Escape (the menu's own). Not a phone: the menu's hidden title and its rows,
 * as before.
 */
import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Icon } from '../icons';
import { dragCloses } from './sheetDrag';

export function PhoneMenuSheet({ phone, title, onClose, children }: { phone: boolean; title: string; onClose: () => void; children: ReactNode }) {
  if (!phone) {
    return (
      <>
        <div className="ib-pm-title" dir="auto" aria-hidden="true">
          {title}
        </div>
        {children}
      </>
    );
  }
  return (
    <>
      <PhoneMenuHead title={title} onClose={onClose} />
      <div className="ib-pm-body" data-phone-menu-body="">
        {children}
      </div>
    </>
  );
}

/** The head: a drag down on it moves the sheet with the finger; let go far enough (or with a flick) and it closes. */
function PhoneMenuHead({ title, onClose }: { title: string; onClose: () => void }) {
  const drag = useRef<{ y: number; t: number; dy: number; sheet: HTMLElement } | null>(null);
  const move = (sheet: HTMLElement, dy: number) => {
    sheet.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
  };
  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const sheet = event.currentTarget.closest<HTMLElement>('.ib-pm');
    // A press on the X is the X's, never a drag.
    if (!sheet || (event.target as Element).closest('button')) return;
    drag.current = { y: event.clientY, t: event.timeStamp, dy: 0, sheet };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onMove = (event: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.dy = Math.max(0, event.clientY - d.y);
    move(d.sheet, d.dy);
  };
  const onUp = (event: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    move(d.sheet, 0);
    if (dragCloses(d.dy, event.timeStamp - d.t, d.sheet.offsetHeight || 400)) onClose();
  };
  return (
    <div className="ib-pm-head" data-phone-menu-head="" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <span className="ib-sheet-grab" aria-hidden="true" />
      <span className="ib-pm-title" dir="auto" aria-hidden="true">
        {title}
      </span>
      <button type="button" className="ib-sheet-close" aria-label="Close" data-phone-menu-close="" onClick={onClose}>
        <Icon name="x" />
      </button>
    </div>
  );
}
