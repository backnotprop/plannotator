import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { listBody } from './settle';

/**
 * The first rows come with what sits above and beside them: the settings (the notifications line, the sidebar, the
 * header's words and count) and, with Decision mode, the "N decisions waiting" band. The list read and the settings
 * read start together in the page's head (build/inbox-first-list.ts); the list's answer waits for the rest at most
 * FIRST_ROWS_WAIT_MS, so a slow or failed settings read never keeps rows off the screen.
 */
export const FIRST_ROWS_WAIT_MS = 300;
/** How long rows drawn ahead of the settings are held still at most (a queue read that never answers). */
const HOLD_STILL_MS = 5000;

let ready: () => void = () => {};
let rowsMay: Promise<void> | null = null;

/** Called when the settings are read at load (settingsAtLoad.ts): only then do the first rows wait. */
export function holdFirstRows(): void {
  rowsMay = new Promise<void>((done) => (ready = done));
}

/** The first list read, before it draws its rows. */
export function firstRowsMayDraw(): Promise<void> {
  const held = rowsMay;
  rowsMay = null;
  if (!held) return Promise.resolve();
  return new Promise<void>((done) => {
    const timer = setTimeout(done, FIRST_ROWS_WAIT_MS);
    void held.then(() => (clearTimeout(timer), done()));
  });
}

/**
 * `settled`: what the first frame needs is drawn (settings read or failed, and the band's queue read when Decision
 * mode is on). When rows came first (a settings read slower than the wait), the line and the band come in above rows
 * the person may be about to press: until it settles the list scrolls by what they add, so the rows stay put on
 * screen and the line and band sit just above them, a scroll up away.
 */
export function useFirstRows(settled: boolean, list: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (settled) ready();
  }, [settled]);
  const anchor = useRef<{ id: string; at: number; since: number } | null>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    if (done.current) return;
    if (anchor.current && performance.now() - anchor.current.since > HOLD_STILL_MS) return void (done.current = true);
    if (settled) done.current = true;
    const scroller = listBody(list.current);
    if (!scroller) return;
    const at = (row: HTMLElement) => row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const was = anchor.current;
    const row = was ? scroller.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(was.id)}"]`) : scroller.querySelector<HTMLElement>('[data-thread-id]');
    if (!row) return;
    if (!was) {
      // Rows on screen before the settings: from here they hold still.
      if (!settled) anchor.current = { id: row.getAttribute('data-thread-id')!, at: at(row), since: performance.now() };
      return;
    }
    const moved = at(row) - was.at;
    if (moved !== 0) scroller.scrollTop += moved;
    anchor.current = { ...was, at: at(row) };
  });
}
