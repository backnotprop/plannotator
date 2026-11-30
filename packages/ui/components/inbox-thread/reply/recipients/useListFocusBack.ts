/**
 * "Who gets this reply" closes while focus is in it (a row's ⋯ after Rename…, its menu, Remove, a name reached with
 * Tab): what had focus goes with the list, and focus would fall to the page, where typing goes nowhere. It goes back
 * to the reply's words instead, where a pointer's presses in the list leave it (the list holds its mousedown). Focus
 * that went somewhere else on its own (Tab out) stays there. A press outside (which closes the list) says focus goes
 * where that press puts it, or nowhere: it is heard before the list closes, so the reply's words are not focused
 * (on a touch screen that would raise the keyboard after a tap on the thread's text).
 */
import { useEffect, useRef, type RefObject } from 'react';

const IN_LIST = '[data-recipient-list], [data-recipient-menu]';
/** Where a press is not "outside": ReplyRecipient's own outside-press test. */
const NOT_OUTSIDE = '[data-recipient-list], [data-recipient], [data-recipient-menu]';

export function useListFocusBack(open: boolean, pill: RefObject<HTMLElement | null>): void {
  const inside = useRef(false);
  useEffect(() => {
    const doc = pill.current?.ownerDocument;
    if (!open || !doc) return;
    const track = (event: FocusEvent) => {
      inside.current = !!(event.target as Element | null)?.closest?.(IN_LIST);
    };
    // Capture, so it is heard before the list's own outside press closes it.
    const press = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.(NOT_OUTSIDE)) inside.current = false;
    };
    doc.addEventListener('focusin', track);
    doc.addEventListener('pointerdown', press, true);
    return () => {
      doc.removeEventListener('focusin', track);
      doc.removeEventListener('pointerdown', press, true);
    };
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
