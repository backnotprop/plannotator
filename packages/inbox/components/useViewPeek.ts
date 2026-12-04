/**
 * The funnel's hover intent (components/ViewPeekMenu.tsx): the pointer resting `PEEK_OPEN_MS` on the funnel opens the
 * hover list; one only passing over opens nothing. Leaving the funnel and the list closes it after `PEEK_CLOSE_MS`, so
 * the pointer can cross the gap between them. A mouse only (a touch screen's tap is the whole menu's), never on a phone,
 * never while the whole Filter menu or its range panel is open, nor over another layer showing (the ⋮ menu, a dialog: a
 * menu over a menu); a press on the funnel closes it, as the press opens the whole menu. Never with the funnel's
 * tooltip either (it shows while the funnel has keyboard focus, `focusVisible`): the two never show together, so a
 * rest on a funnel the keyboard focused opens nothing, and keyboard focus coming to the funnel closes it. Off (a
 * phone), it closes and forgets a rest begun, so it never shows again without a new one.
 */
import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import { aLayerShows } from '../app/useListView';

export const PEEK_OPEN_MS = 220;
export const PEEK_CLOSE_MS = 280;

/** The funnel's tooltip shows: from the keyboard only on a desktop (ListFilter.tsx's `Tip`). */
export const focusVisible = (el: Element) => {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
};

export interface ViewPeek {
  open: boolean;
  close: () => void;
  /** Spread on the funnel. */
  funnel: { onPointerEnter?: (event: PointerEvent) => void; onPointerLeave?: () => void; onPointerDown?: () => void; onFocus?: (event: FocusEvent) => void };
  /** Spread on the list. */
  popup: { onPointerEnter: () => void; onPointerLeave: () => void };
}

export function useViewPeek(enabled: boolean, blocked: boolean): ViewPeek {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const clear = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  };
  const close = () => {
    clear();
    setOpen(false);
  };
  useEffect(() => clear, []);
  useEffect(() => {
    if (blocked || !enabled) close();
  }, [blocked, enabled]);
  const leave = () => {
    clear();
    closeTimer.current = setTimeout(() => setOpen(false), PEEK_CLOSE_MS);
  };
  const stay = () => clearTimeout(closeTimer.current);
  return {
    open: enabled && !blocked && open,
    close,
    funnel: enabled
      ? {
          onPointerEnter: (event) => {
            if (event.pointerType !== 'mouse' || blocked) return;
            clear();
            const funnel = event.currentTarget;
            openTimer.current = setTimeout(() => {
              if (aLayerShows() || focusVisible(funnel)) return;
              setOpen(true);
            }, PEEK_OPEN_MS);
          },
          onPointerLeave: leave,
          onPointerDown: close,
          onFocus: (event) => {
            if (focusVisible(event.currentTarget)) close();
          },
        }
      : {},
    popup: { onPointerEnter: stay, onPointerLeave: leave },
  };
}
