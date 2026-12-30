import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Giving a card, or taking it back, takes the button that was pressed with it: focus goes to the give button that stands
 * there then, and rests on `rest` until one does. Only focus nobody holds. `open`: the list. `done`: a new one each time
 * an act is over. Answers how to ask for it otherwise.
 */
export function useFocusBack(place: RefObject<HTMLElement | null>, rest: RefObject<HTMLElement | null>, open: boolean, done: unknown = null): () => void {
  const due = useRef(false);
  const was = useRef({ open, done });
  useLayoutEffect(() => {
    if ((was.current.open && !open) || was.current.done !== done) due.current = true;
    was.current = { open, done };
    if (!due.current) return;
    const active = document.activeElement;
    const free = !active || active === document.body || active === rest.current || !!active.closest('[data-compose-to-sheet]');
    const button = free ? place.current?.querySelector<HTMLElement>('[data-card-give]') : null;
    due.current = free && !button;
    if (free) (button ?? rest.current)?.focus({ preventScroll: true });
  });
  return () => {
    due.current = true;
  };
}
