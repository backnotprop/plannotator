import type { ThreadPaneTab } from '@plannotator/shared/inbox/thread-pane';

/**
 * Whether the window offers the thread pane ("Work and decisions") at all. Shown to everyone for now (the button only
 * on a thread the model offers). To put it behind a switch, make this one line read it.
 */
export const THREAD_PANE_SHOWN = true;

/** The tab the person last used, kept in this browser across threads and reloads. Whether the pane is open is not kept. */
const TAB_KEY = 'plannotator-inbox-thread-pane-tab';
const TABS: readonly ThreadPaneTab[] = ['working', 'waiting', 'decided'];

export function readPaneTab(): ThreadPaneTab | null {
  try {
    const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(TAB_KEY);
    return TABS.find((tab) => tab === saved) ?? null;
  } catch {
    return null;
  }
}

export function keepPaneTab(tab: ThreadPaneTab): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(TAB_KEY, tab);
  } catch {
    // A browser that keeps nothing: the pane opens on its default tab next time.
  }
}

/**
 * The tab the header button opens on: the one last used when this thread offers it, else Waiting on you when
 * something waits, else the first offered.
 */
export function paneTabFor(tabs: readonly ThreadPaneTab[], waiting: number, last: ThreadPaneTab | null): ThreadPaneTab {
  if (last && tabs.includes(last)) return last;
  if (waiting > 0 && tabs.includes('waiting')) return 'waiting';
  return tabs[0] ?? 'waiting';
}
