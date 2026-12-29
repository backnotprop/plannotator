/** Escape on the Inbox list, and whether anything on the page owns it first. */
import { bringRow } from '../listRows';
import { flushSync } from 'react-dom';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from '../shortcuts/guards';
import { STRANGERS_MARKUP } from '../selectionToolbar';
import { leaveRecentView, recentViewShown } from '../listRecentView';
import { filterViewShown, leaveFilterView } from '../listFilter';
import { leaveSentView, sentViewShown } from '../listSentView';
import type { Route } from './route';
import { listPlaceOf } from './useListView';

/** A layer anywhere on the page (a dialog, a menu, a listbox, the Customize sidebar panel): its Escape, while it shows. */
const LAYERS = 'dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-sidebar-customizer]';
/**
 * Never a layer by being on the page: a message body's raw HTML; anything hidden or inert; a floating reply or Ask AI
 * window, long-lived and not modal (its Escape is its own only with focus in it: `inOverlay`).
 */
const NOT_LAYERS = `${STRANGERS_MARKUP}, [hidden], [inert], [data-chat-window]:not([aria-modal="true"])`;

/**
 * The layer shows: not in a closed <dialog> (search's palette and Decision mode stay mounted closed), not display:none
 * on it or above it (a layer hidden by its class). Read from the tree and styles, not layout boxes, so it holds alike
 * in a test's DOM.
 */
function layerShows(layer: Element): boolean {
  if (layer.closest(NOT_LAYERS)) return false;
  for (let el: Element | null = layer; el; el = el.parentElement) {
    if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) return false;
    if (getComputedStyle(el).display === 'none') return false;
  }
  return getComputedStyle(layer).visibility !== 'hidden';
}

/** A modal, or a layer (a dialog, a menu, a listbox…) showing anywhere: the funnel's hover list waits (useViewPeek.ts). */
export const aLayerShows = (): boolean => modalOpen() || [...document.querySelectorAll(LAYERS)].some(layerShows);

/**
 * Something else may own this Escape: a field, a layer showing anywhere (some listen on the window after App, so they
 * never get to mark the key used first), or a popup open from where focus is (a tooltip).
 */
export function escapeOwnedElsewhere(from: Element | null): boolean {
  if (from && (isEditableTarget(from) || inOverlay(from) || from.closest('[aria-expanded="true"], [data-popup-open]'))) return true;
  return aLayerShows();
}

/**
 * Escape's last rung on the Inbox list (App's ladder, after an open thread closes; no shortcut of its own): the
 * open view (Priority, Recent, Not seen, Done, Last sent) goes back to All. Not while something else may own the key or used it already, and not on a
 * held key's repeats (the press that closed a thread runs on no further). Focus that the swap back to the groups would
 * drop goes to the same thread's row where they draw it, else to the filter button.
 */
export function leaveRecentViewOnEscape(event: KeyboardEvent, route: Route): void {
  if (event.key !== 'Escape' || !(recentViewShown() || sentViewShown() || filterViewShown()) || listPlaceOf(route) === null || route.thread || route.file) return;
  if (event.defaultPrevented || event.repeat || isComposingKey(event)) return;
  const from = keyTarget(event);
  if (escapeOwnedElsewhere(from)) return;
  event.preventDefault();
  const column = from?.closest('.ib-listcol') ?? null;
  const row = from?.closest('[data-thread-id]')?.getAttribute('data-thread-id') ?? null;
  // Drawn now, so focus can follow before the frame paints.
  flushSync(() => (leaveRecentView(), leaveSentView(), leaveFilterView()));
  if (!column || (from?.isConnected && document.activeElement === from)) return;
  if (row) bringRow(column.querySelector('.ib-lbody')!, row);
  // The list draws some rows twice (the wide and the three-line row), one hidden: the one on screen.
  const rows = row ? [...column.querySelectorAll<HTMLElement>(`.ib-lbody [data-thread-id="${CSS.escape(row)}"]`)] : [];
  const again = rows.find((el) => el.getClientRects().length > 0) ?? rows.find((el) => getComputedStyle(el).display !== 'none');
  (again ?? column.querySelector<HTMLElement>('[data-list-filter]'))?.focus();
}
