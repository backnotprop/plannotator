/**
 * The funnel's hover intent (components/ViewPeekMenu.tsx): the pointer resting `PEEK_OPEN_MS` on the funnel opens the
 * hover list; one only passing over opens nothing. Leaving the funnel and the list closes it after `PEEK_CLOSE_MS`, so
 * the pointer can cross the gap between them. A mouse only (a touch screen's tap is the whole menu's), never on a phone,
 * never while the whole Filter menu or its range panel is open, nor over another layer showing (the ⋮ menu, a dialog: a
 * menu over a menu); a press on the funnel closes it, as the press opens the whole menu. It keeps where focus was as it
 * opened (`focusBack`), for the list to give it back.
 */
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { aLayerShows } from '../app/useListView';

export const PEEK_OPEN_MS = 220;
export const PEEK_CLOSE_MS = 280;

export interface ViewPeek {
  open: boolean;
  close: () => void;
  /** Where focus was as the list opened, while still on the page and not the page itself. */
  focusBack: () => HTMLElement | null;
  /** Spread on the funnel. */
  funnel: { onPointerEnter?: (event: PointerEvent) => void; onPointerLeave?: () => void; onPointerDown?: () => void };
  /** Spread on the list. */
  popup: { onPointerEnter: () => void; onPointerLeave: () => void };
}

export function useViewPeek(enabled: boolean, blocked: boolean): ViewPeek {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const from = useRef<Element | null>(null);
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
    if (blocked) close();
  }, [blocked]);
  const leave = () => {
    clear();
    closeTimer.current = setTimeout(() => setOpen(false), PEEK_CLOSE_MS);
  };
  const stay = () => clearTimeout(closeTimer.current);
  return {
    open: enabled && !blocked && open,
    close,
    focusBack: () => {
      const el = from.current;
      return el instanceof HTMLElement && el.isConnected && el !== document.body ? el : null;
    },
    funnel: enabled
      ? {
          onPointerEnter: (event) => {
            if (event.pointerType !== 'mouse' || blocked) return;
            clear();
            openTimer.current = setTimeout(() => {
              if (aLayerShows()) return;
              from.current = document.activeElement;
              setOpen(true);
            }, PEEK_OPEN_MS);
          },
          onPointerLeave: leave,
          onPointerDown: close,
        }
      : {},
    popup: { onPointerEnter: stay, onPointerLeave: leave },
  };
}
