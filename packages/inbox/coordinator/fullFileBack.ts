import { useEffect, useRef } from 'react';
import type { WorkerTarget } from './CoordinatorScreen';

/**
 * A worker's file full screen over the chat on a computer (a passed-up card's Based on): its own history entry on the
 * chat's address, so the browser's Back closes it as Escape does and Forward opens it again (approval
 * "inbox-fullscreen-close"). Tabs beside the chat stay out of Back (paneHistory.ts); a phone has its own screens.
 */
const KEY = 'ibCoordinatorFull';
const session = Math.random().toString(36).slice(2);

function entryOf(chat: string): WorkerTarget | null {
  const entry = window.history.state?.[KEY];
  return entry?.session === session && entry.chat === chat ? entry.target : null;
}

/** Returns the dock's closeFile: from the file's own entry it is the browser's Back, which then closes it. */
export function useFullFileBack(chat: string, on: boolean, target: WorkerTarget | null, show: (next: WorkerTarget) => void, closeFile: (owner: string) => void) {
  const full = on && target?.file?.view === 'full' ? target : null;
  const latest = useRef({ full, show, closeFile });
  latest.current = { full, show, closeFile };
  useEffect(() => {
    if (!full) return;
    const entry = { [KEY]: { session, chat, target: full } };
    // A step inside the full screen swaps its entry; Forward lands on it already.
    if (entryOf(chat)) window.history.replaceState({ ...window.history.state, ...entry }, '');
    else window.history.pushState({ ibFrom: window.location.hash, ...entry }, '');
  }, [full, chat]);
  useEffect(() => {
    if (!on) return;
    const pop = () => {
      const { full, show, closeFile } = latest.current;
      const entry = entryOf(chat);
      if (entry && !full) show(entry);
      else if (!entry && full) closeFile(full.id);
    };
    pop(); // Back from another screen to the file's entry: the chat opens again under it.
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [on, chat]);
  return (owner: string) => {
    if (owner === full?.id && entryOf(chat)) window.history.back();
    else closeFile(owner);
  };
}
