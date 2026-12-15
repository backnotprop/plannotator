import { useEffect } from 'react';

/**
 * The first rows come with what sits above and beside them: the settings (the notifications line, the sidebar, the
 * header's words and count) and, with Decision mode, the "N decisions waiting" band. The list read and the settings
 * read start together in the page's head (build/inbox-first-list.ts); the list's answer waits for the rest at most
 * FIRST_ROWS_WAIT_MS, so a slow or failed settings read never keeps rows off the screen (past it the rows draw
 * first, and move once when the line and band come).
 */
export const FIRST_ROWS_WAIT_MS = 300;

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

/** `settled`: what the first frame needs is drawn (settings read or failed, and the band's queue read when Decision mode is on). */
export function useFirstRows(settled: boolean): void {
  useEffect(() => {
    if (settled) ready();
  }, [settled]);
}
