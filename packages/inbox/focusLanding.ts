import { focusLost } from './backFocus';
import { actedSince, inputMark } from './lastInput';
import { listBody } from './settle';
import { bringRow, focusRow, inList, listRowOrder, rowElement } from './listRows';

/** A place focus may go: a selector, or a row of the list by its thread (null: its first row), asked of the list's order (listRows.ts). */
export type FocusTarget = string | { row: string | null };

/** The list on screen and the row in it a target names. */
function rowOf(id: string | null): { body: HTMLElement; row: string } | null {
  const body = listBody(document);
  if (!body) return null;
  const row = id ?? listRowOrder(body)[0];
  return row ? { body, row } : null;
}

/** The target's element on screen, a row drawn first when it is not yet. */
export function targetElement(target: FocusTarget): HTMLElement | null {
  if (typeof target !== 'string') {
    const at = rowOf(target.row);
    return at && bringRow(at.body, at.row);
  }
  return [...document.querySelectorAll<HTMLElement>(target)].find((candidate) => candidate.getClientRects().length > 0) ?? null;
}

export function focusFirst(targets: readonly FocusTarget[]): boolean {
  for (const target of targets) {
    // Asked from effects too: a row in the list and not drawn yet has the focus once it is (`focusRow`).
    const at = typeof target === 'string' ? null : rowOf(target.row);
    if (at && inList(at.body, at.row) && !rowElement(at.body, at.row)) {
      focusRow(at.body, at.row);
      return true;
    }
    const el = targetElement(target);
    if (el) {
      el.focus(el.closest('.ib-pbody') ? { preventScroll: true } : undefined);
      return true;
    }
  }
  return false;
}

/**
 * A page or pane that loads as its own chunk (the Board, Settings, a file's pane) shows its placeholder until it is in:
 * a landing whose first choice is in it waits for it, rather than taking a fallback behind it (traverseFocus.ts).
 */
export function stillDrawing(): boolean {
  return document.querySelector('[data-page-loading], [data-file-pending], .ib-bpage[aria-busy="true"]') !== null;
}

const DRAWN_LIMIT_MS = 10_000;

/**
 * Focus the first of `targets` on screen now, else as soon as one is drawn: what a key opens may arrive a moment
 * later. It waits only while focus is nowhere (on the page itself), the person has not pressed or clicked since, and
 * `still()` holds (by default: the address is the one it was for); never longer than ten seconds. `movable`: focus it
 * may take from (by default none: only focus that is nowhere).
 */
export function focusWhenDrawn(targets: readonly FocusTarget[], still?: () => boolean, movable: (active: Element | null) => boolean = focusLost): void {
  if (focusFirst(targets)) return;
  if (typeof MutationObserver === 'undefined') return;
  const shown = location.hash;
  const holds = still ?? (() => location.hash === shown);
  const mark = inputMark();
  const watch = new MutationObserver(attempt);
  const timer = setTimeout(stop, DRAWN_LIMIT_MS);
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'hidden', 'class'] });
  function stop() {
    watch.disconnect();
    clearTimeout(timer);
  }
  function attempt() {
    if (actedSince(mark) || !holds() || !movable(document.activeElement)) return stop();
    if (focusFirst(targets)) stop();
  }
}

export function landFocusAfterTour(): void {
  const until = performance.now() + 3000;
  let settled = 0;
  const land = () => {
    if (performance.now() > until) return;
    if (document.querySelector('[data-tour-bar]')) {
      requestAnimationFrame(land);
      return;
    }
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      focusFirst(['[data-settings-take-tour]', '[data-whats-new-tour] button', 'section.ib-pane h2.ib-subject', '.ib-main .ib-empty h2', { row: null }, '.ib-main h1']);
    }
    const now = document.activeElement;
    settled = now && now !== document.body && now.isConnected ? settled + 1 : 0;
    if (settled < 5) requestAnimationFrame(land);
  };
  requestAnimationFrame(land);
}
