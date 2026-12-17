/**
 * A part whose chunk was cut off mid-load by a dropped line, in WebKit (Safari, every iPhone browser): WebKit keeps the
 * module failed for the life of the page, so asking for it again once the line is back fails with no request, and the
 * view stays on "Couldn't load this view". Chromium asks again and draws it (PanePart's Recover).
 *
 * So when a part's ask fails, the line is back (the server answers the window's entry script with 200: not down, not
 * an update, which newBuild.ts owns) and one more ask still fails, the module is stuck for this page: the window reloads
 * through the update's own path (`reloadKeepingWork`: what the person wrote saved, the address bringing back the thread
 * and the file) at the next quiet moment: no text field in use, nothing over the page; words that cannot be saved keep it. Once per tab session, and never
 * within a minute of another such reload; until a quiet moment comes, the notice stays as it is.
 */
import { useEffect, useMemo, useState } from 'react';
import { overPage, textFieldFocused } from './app/focus';
import { entryStatus, reloadKeepingWork } from './newBuild';

const STUCK = 'plannotator-inbox-reloaded-for-stuck-part';
const QUIET_CHECK_MS = 1_000;

export interface StuckDeps {
  line: () => Promise<number | null>;
  quiet: () => boolean;
  /** Reload, `mark` just before; false when the page stays (words that could not be saved, a reload a minute ago). */
  reload: (mark: () => void) => Promise<boolean>;
}

const pageDeps: StuckDeps = {
  line: () => entryStatus(),
  // Words not saved yet are the reload's to save (reloadOntoInbox's flush): one that cannot save them stays.
  quiet: () => !textFieldFocused() && !overPage(),
  reload: (mark) => reloadKeepingWork(undefined, mark),
};

function reloadedForStuck(): boolean {
  try {
    return sessionStorage.getItem(STUCK) !== null;
  } catch {
    return true;
  }
}

/**
 * The part's ask for PanePart's Recover: `load`, and when it fails with the line back, `load` once more; a failure then
 * marks the part stuck, and the window reloads at its next quiet moment while the part's failure shows.
 */
export function useStuckReload(load: () => Promise<unknown>, deps: StuckDeps = pageDeps): () => Promise<unknown> {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!stuck || reloadedForStuck()) return;
    const timer = setInterval(() => {
      if (!deps.quiet()) return;
      clearInterval(timer);
      void deps.reload(() => sessionStorage.setItem(STUCK, String(Date.now())));
    }, QUIET_CHECK_MS);
    return () => clearInterval(timer);
  }, [stuck, deps]);
  return useMemo(
    () => () =>
      load().catch(async (cause: unknown) => {
        if ((await deps.line()) !== 200) throw cause;
        return load().catch((again: unknown) => {
          setStuck(true);
          throw again;
        });
      }),
    [load, deps],
  );
}
