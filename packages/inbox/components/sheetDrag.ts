import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * When a drag down on a phone sheet's head closes it (BottomSheet.tsx, PhoneMenuSheet.tsx): past a third of the
 * sheet's height, or a flick (faster than FLICK px per ms) after 24 px. One rule, so the sheets cannot drift apart.
 */
const FLICK = 0.5;

export function dragCloses(dy: number, ms: number, height: number): boolean {
  return dy > height / 3 || (dy > 24 && dy / Math.max(1, ms) > FLICK);
}

/** How long a sheet let go short of closing takes to settle back, ms. */
const SETTLE_MS = 240;

/**
 * A drag down on a sheet's grab zone (SheetGrab.tsx) moves the sheet with the finger, by the `translate` property so
 * the sheet's own rise animation on `transform` is untouched. A release that `dragCloses` closes it from there.
 * Any other release moves it back to where it sat. A press on a button in the zone stays the button's.
 */
export function sheetDragHandlers(sheet: () => HTMLElement | null, onClose: () => void) {
  let drag: { y: number; t: number; dy: number; el: HTMLElement } | null = null;
  return {
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      const el = sheet();
      if (!el || event.button !== 0 || (event.target as Element).closest('button')) return;
      drag = { y: event.clientY, t: event.timeStamp, dy: 0, el };
      el.style.transition = 'none';
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>) {
      if (!drag) return;
      drag.dy = Math.max(0, event.clientY - drag.y);
      drag.el.style.translate = `0 ${drag.dy}px`;
    },
    onPointerUp(event: ReactPointerEvent<HTMLElement>) {
      const d = drag;
      drag = null;
      if (!d) return;
      if (event.type !== 'pointercancel' && dragCloses(d.dy, event.timeStamp - d.t, d.el.offsetHeight || 400)) {
        onClose();
        return;
      }
      d.el.style.transition = `translate ${SETTLE_MS}ms cubic-bezier(0.32, 0.72, 0, 1)`;
      d.el.style.translate = '';
      setTimeout(() => {
        if (drag?.el !== d.el) d.el.style.transition = '';
      }, SETTLE_MS);
    },
  };
}
