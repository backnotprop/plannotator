/**
 * Escape on Reviews: the shortcut map's "Close, one layer at a time" (`inboxAppShortcuts.leavePage`), made true there.
 * No new key. Innermost first: whatever on the page uses the key keeps it (a menu, a sheet, a composer, a field, a
 * dialog, a tooltip); then a PR's diff closes back to where it was opened, as its `‹ Reviews` does; then the PR's pane
 * closes to the list, as its × does; an "On this computer" diff closes as its × does. Words typed in the pane and not
 * sent keep it open (pulls/paneWords.ts). A PR's close takes no history entry (focus.ts `closeInPlace`).
 */
import { isComposingKey, keyTarget } from '../shortcuts/guards';
import { closeLocal } from '../pulls/localNav';
import { paneWordsUnsent } from '../pulls/paneWords';
import { closeInPlace } from './focus';
import { layerClosed, readRoute, type Route } from './route';
import { escapeOwnedElsewhere, leaveRecentViewOnEscape } from './useListView';
import { hashOf } from './writeRoute';

/** What Escape closes to on Reviews, or null when it closes nothing there. */
export function reviewsEscapeTo(route: Route): Route | null {
  if (route.page !== 'reviews') return null;
  if (route.stack) return route.layer ? layerClosed(route) : { ...route, stack: null, layer: null, backLayer: null };
  return route.local ? { ...route, local: null } : null;
}

/**
 * Close what Escape closes on Reviews (returns true when it is Reviews' to close). Listeners after the window's (a
 * sheet's, the diff's own) have their turn first: the close runs a task later, and only if none of them used the key
 * and the page is still the one the key was pressed on.
 */
export function closeReviewsOnEscape(event: KeyboardEvent, route: Route): boolean {
  if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || isComposingKey(event)) return false;
  const to = reviewsEscapeTo(route);
  if (!to || paneWordsUnsent() || escapeOwnedElsewhere(keyTarget(event))) return false;
  const pressedOn = hashOf(route);
  const local = !route.stack;
  setTimeout(() => {
    if (event.defaultPrevented || hashOf(readRoute()) !== pressedOn) return;
    if (local) closeLocal();
    else closeInPlace(to);
  }, 0);
  return true;
}

/** Escape with no thread open (App's ladder): Reviews' pane or diff, else the Inbox list's Recent activity view. */
export function escapeOnPage(event: KeyboardEvent, route: Route): void {
  if (!closeReviewsOnEscape(event, route)) leaveRecentViewOnEscape(event, route);
}
