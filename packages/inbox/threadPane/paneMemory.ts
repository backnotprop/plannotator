import type { ThreadPaneDefaultTab, ThreadPaneTab } from '@plannotator/shared/inbox/thread-pane';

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
 * The tab the header button opens on:
 * - When a fixed default tab is configured (`defaultTab !== 'last'`), that tab when this thread offers it (falling back
 *   to Waiting on you when something waits, else the first offered).
 * - Otherwise (`'last'`), the tab last used in this browser when offered, else Waiting on you when something waits,
 *   else the first offered.
 */
export function paneTabFor(
  tabs: readonly ThreadPaneTab[],
  waiting: number,
  last: ThreadPaneTab | null,
  defaultTab: ThreadPaneDefaultTab = 'last',
): ThreadPaneTab {
  if (defaultTab !== 'last') {
    if (tabs.includes(defaultTab)) return defaultTab;
    if (waiting > 0 && tabs.includes('waiting')) return 'waiting';
    return tabs[0] ?? 'waiting';
  }
  if (last && tabs.includes(last)) return last;
  if (waiting > 0 && tabs.includes('waiting')) return 'waiting';
  return tabs[0] ?? 'waiting';
}
