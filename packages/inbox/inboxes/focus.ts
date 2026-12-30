/**
 * Where focus goes when what had it is gone, after anything done with the Inboxes: the card or sheet still open, else the
 * place asked for (a move: the row now in the moved row's slot, else the list's first), else the Inbox's name. With one
 * Inbox there is none: the open thread or the page's heading, as after a toast's Undo.
 */
import { focusLost } from '../backFocus';
import { returnFocus } from '../components/toastFocus';
import { focusFirst, type FocusTarget } from '../focusLanding';
import { actedSince, inputMark, lastInput } from '../lastInput';
import { inList, listRowOrder } from '../listRows';
import { listBody, rowInSlot } from '../settle';

const OPEN = ['[data-ibx-card][data-open] [data-ibx-nav]', '[data-ibx-sheet][data-shown]'];
const NAME = ['.ib-ibx-head', '.ib-ibx-title'];
/** A card's or a menu's way out, with room for a slow answer. */
const WATCH_MS = 1500;

/** Nothing has it, or the toast's Undo left it on the page's heading (toastFocus.ts). */
const nowhere = (active: Element | null) => focusLost(active) || !!active?.matches('.ib-main h1');

/** Focus with no ring until the next key: a press, or a name just typed, chose no place. */
function unringed(el: Element | null): void {
  if (!el) return;
  el.setAttribute('data-unringed', '');
  const ringed = () => {
    el.removeAttribute('data-unringed');
    for (const type of ['blur', 'keydown']) el.removeEventListener(type, ringed);
  };
  for (const type of ['blur', 'keydown']) el.addEventListener(type, ringed);
}

export function keepFocus(place: () => readonly FocusTarget[] = () => [], ring = lastInput() === 'keyboard'): void {
  if (typeof document === 'undefined') return;
  const mark = inputMark();
  const until = performance.now() + WATCH_MS;
  let landed: Element | null = null;
  const look = () => {
    if (actedSince(mark) || performance.now() > until) return;
    const active = document.activeElement;
    if ((active !== landed || focusLost(active)) && nowhere(active)) {
      if (!focusFirst([...OPEN, ...place(), ...NAME])) returnFocus(null);
      landed = document.activeElement;
      if (!ring) unringed(landed);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** Called before the rows leave. */
export function keepFocusInList(leaving: readonly string[]): void {
  if (typeof document === 'undefined') return;
  const order = listRowOrder(listBody(document));
  const first = order.find((id) => leaving.includes(id));
  keepFocus(() => {
    const body = listBody(document);
    return [{ row: first ? rowInSlot(order, first, (id) => !leaving.includes(id) && inList(body, id)) : null }];
  });
}
