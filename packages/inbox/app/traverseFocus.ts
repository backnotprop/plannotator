/**
 * Back and Forward (finding F1): once the page they landed on has drawn, focus goes where its key would put it, if the
 * traversal took focus away (backFocus.ts says what stays and where it goes). Not after a pointer (a mouse's Back
 * button, a swipe): a row given focus the person never chose is a row `E` would mark read. App runs this on popstate,
 * after it has taken the new address.
 */
import { modalOpen } from '../shortcuts/guards';
import { actedSince, inputMark, lastInput } from '../lastInput';
import { backFocusTargets, focusKept, focusLost } from '../backFocus';
import { focusFirst } from '../focusLanding';
import { readRoute, type Route } from './route';
import { hashOf } from './writeRoute';

export function placeFocusAfterTraverse(from: Route): void {
  if (lastInput() === 'pointer') return;
  // A traversal that lands on the screen already shown (the same address) replaced nothing, so it took no focus
  // away: focus that is on the page stays there, as the person left it (opening a thread puts none in it). Moving
  // it here put keyboard focus on the thread's row, whose card then opened over a list the thread was covering.
  if (hashOf(from) === hashOf(readRoute())) return;
  const mark = inputMark();
  // Focus left in what the traversal replaced moves too (focusKept says what stays). Checked again a beat later: a thread drawn again may drop it then.
  // On a slow machine the page may not have drawn its targets by the first check: until one has taken focus,
  // each later check places it as the first would have.
  let placed = false;
  const place = (always: boolean) => {
    // A click or a key since this traversal (a timer left from an earlier Back can fire after one): focus stays
    // where that put it (a key's own move, an Escape's close, may not have landed yet).
    if (lastInput() === 'pointer' || actedSince(mark)) return;
    const active = document.activeElement;
    const to = readRoute();
    if (modalOpen()) return;
    if (!focusLost(active) && (!(always || !placed) || focusKept(active, to, from))) {
      placed = true;
      return;
    }
    if (focusFirst(backFocusTargets(to, from))) placed = true;
  };
  requestAnimationFrame(() => requestAnimationFrame(() => place(true)));
  setTimeout(() => place(false), 300);
  setTimeout(() => place(false), 1000);
}
