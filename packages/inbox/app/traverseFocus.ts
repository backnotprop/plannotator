/**
 * Back and Forward (finding F1): once the page they landed on has drawn, focus goes where its key would put it, if the
 * traversal took focus away (backFocus.ts says what stays and where it goes). Not after a pointer (a mouse's Back
 * button, a swipe): a row given focus the person never chose is a row `E` would mark read. App runs this on popstate,
 * after it has taken the new address.
 */
import { modalOpen } from '../shortcuts/guards';
import { actedSince, inputMark, lastInput } from '../lastInput';
import { backFocusTargets, focusKept, focusLost } from '../backFocus';
import { focusFirst, stillDrawing } from '../focusLanding';
import { readRoute, type Route } from './route';
import { hashOf } from './writeRoute';

// The first row can be thousands of pixels above the reader. Prefer the
// keyboard row they left. If it disappeared or scrolled away, use a row in
// view without measuring every row (which defeats content-visibility).
function focusReturningList(id: string | null): boolean {
  const body = document.querySelector<HTMLElement>('.ib-main:not([data-list-away]) #ib-list .ib-lbody');
  if (!body) return false;
  const row = id ? body.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"]`) : null;
  if (!row && !body.scrollTop) return false;
  const view = body.getBoundingClientRect();
  const box = row?.getBoundingClientRect();
  const focus = (target: HTMLElement | null | undefined) => {
    if (!target || !body.contains(target)) return false;
    target.focus({ preventScroll: true });
    return document.activeElement === target;
  };
  if (box && box.bottom > view.top && box.top < view.bottom && focus(row)) return true;
  // The middle can be a gap between sections. Try above and below it before falling back to the list header.
  for (const fraction of [0.5, 0.25, 0.75]) {
    const hit = document.elementFromPoint(view.left + view.width / 2, view.top + view.height * fraction);
    if (focus(hit?.closest<HTMLElement>('[data-thread-id], button.ib-band'))) return true;
  }
  const refresh = body.closest('#ib-list')?.querySelector<HTMLElement>('[data-list-refresh]');
  refresh?.focus({ preventScroll: true });
  return document.activeElement === refresh;
}

export function placeFocusAfterTraverse(from: Route, listRow: string | null = null): void {
  if (lastInput() === 'pointer') return;
  // A traversal that lands on the screen already shown (the same address) replaced nothing, so it took no focus
  // away: focus that is on the page stays there, as the person left it (opening a thread puts none in it). Moving
  // it here put keyboard focus on the thread's row, whose card then opened over a list the thread was covering.
  const destination = hashOf(readRoute());
  if (hashOf(from) === destination) return;
  const mark = inputMark();
  // On the window strip (its Back or Forward pressed by key, or parked there) focus stays: the strip is the window's, as a browser's toolbar.
  const startedOn = document.activeElement?.closest('[data-window-strip]') ? document.activeElement : null;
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
    // Back can beat the previous traversal's two frames without a key or click.
    if (hashOf(to) !== destination || modalOpen()) return;
    if (startedOn && active === startedOn) return void (placed = true);
    if (!focusLost(active) && (!(always || !placed) || focusKept(active, to, from))) {
      placed = true;
      return;
    }
    const returning = (from.page === 'settings' || from.page === 'accounts') && to.page === 'inbox' && !to.thread;
    const targets = backFocusTargets(to, from);
    // The page or file pane it went to is still arriving (its own chunk): its target, not one behind it.
    if (stillDrawing() && !focusFirst(targets.slice(0, 1))) return;
    if ((returning && focusReturningList(listRow)) || focusFirst(targets)) placed = true;
  };
  requestAnimationFrame(() => requestAnimationFrame(() => place(true)));
  setTimeout(() => place(false), 300);
  setTimeout(() => place(false), 1000);
  // Not placed by then: the page is still arriving. Placed as soon as it is drawn, as long as nothing else has happened.
  if (typeof MutationObserver === 'undefined') return;
  const watch = new MutationObserver(() => {
    if (!placed) place(false);
    if (placed || lastInput() === 'pointer' || actedSince(mark) || hashOf(readRoute()) !== destination) stop();
  });
  const limit = setTimeout(stop, TRAVERSE_LIMIT_MS);
  setTimeout(() => {
    if (!placed) watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'hidden'] });
    else stop();
  }, 1000);
  function stop() {
    watch.disconnect();
    clearTimeout(limit);
  }
}

const TRAVERSE_LIMIT_MS = 10_000;
