/**
 * "Who gets this reply" closes while focus is in it (a row's ⋯ after Rename…, its menu, Remove, a name reached with
 * Tab): what had focus goes with the list, and focus would fall to the page, where typing goes nowhere. It goes back
 * to the reply's words instead, where a pointer's presses in the list leave it (the list holds its mousedown). Focus
 * that went somewhere else on its own (a press outside, Tab out) stays there.
 */
import { useEffect, useRef, type RefObject } from 'react';

const IN_LIST = '[data-recipient-list], [data-recipient-menu]';

export function useListFocusBack(open: boolean, pill: RefObject<HTMLElement | null>): void {
  const inside = useRef(false);
  useEffect(() => {
    const doc = pill.current?.ownerDocument;
    if (!open || !doc) return;
    const track = (event: FocusEvent) => {
      inside.current = !!(event.target as Element | null)?.closest?.(IN_LIST);
    };
    doc.addEventListener('focusin', track);
    return () => doc.removeEventListener('focusin', track);
  }, [open, pill]);
  useEffect(() => {
    if (open || !inside.current) return;
    inside.current = false;
    const doc = pill.current?.ownerDocument;
    const active = doc?.activeElement;
    if (!doc || (active && active !== doc.body && active.isConnected && !active.closest(IN_LIST))) return;
    // The reply's words: the field the pill leads (a computer's chip), else the pill itself.
    const words = pill.current?.closest('[data-composer-field]')?.querySelector<HTMLElement>('textarea') ?? pill.current;
    words?.focus({ preventScroll: true });
  }, [open, pill]);
}
