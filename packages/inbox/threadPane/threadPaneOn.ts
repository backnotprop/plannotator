/**
 * The thread pane's switch in the window ("Work and decisions", docs/agent-guides/inbox-window.md): experimental, off
 * by default; Settings → Capabilities → Experimental turns it (one set across linked computers), as do config.json
 * `experimental.threadPane` and PLANNOTATOR_EXPERIMENTAL=thread-pane. The settings read says it
 * (`experimental.thread_pane`); App adopts it here and useThreadSidePane reads it. Off, nothing of the pane is drawn or
 * built: no header button, no way in from the foot's popovers or the phone's ⋯ sheet, and a thread is as it was.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { parseThreadPaneDefaultTab, type ThreadPaneDefaultTab } from '@plannotator/shared/inbox/thread-pane';
import type { SettingsModel } from '../api';
import {
  getThreadPaneDefaultTab,
  subscribeThreadPaneTab,
  syncThreadPaneTabFromServer,
} from '../data/actions/threadPaneTab';

let on = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What the Inbox says now (App, from each settings read; a test, to draw the pane). */
export function adoptThreadPaneOn(next: boolean): void {
  if (next === on) return;
  on = next;
  for (const listener of listeners) listener();
}

/** What the Inbox says for the default tab (App, from each settings read; tests). */
export function adoptThreadPaneDefaultTab(next: ThreadPaneDefaultTab): void {
  syncThreadPaneTabFromServer(next);
}

/** App: the settings read's switch and default tab, adopted after the draw. */
export function useThreadPaneOn(settings: (Pick<SettingsModel, 'experimental'> & { thread_pane_tab?: unknown }) | null): boolean {
  const next = settings?.experimental?.thread_pane?.on === true;
  const nextTab = settings ? parseThreadPaneDefaultTab(settings.thread_pane_tab) : null;
  useEffect(() => adoptThreadPaneOn(next), [next]);
  useEffect(() => {
    if (nextTab !== null) syncThreadPaneTabFromServer(nextTab);
  }, [nextTab]);
  return next;
}

/** Whether the thread pane is on, for any piece of the window. */
export function useThreadPaneSwitch(): boolean {
  return useSyncExternalStore(subscribe, () => on, () => false);
}

/** Configured default tab for opening Work and decisions (`"last"` = existing last-used behavior). */
export function useThreadPaneDefaultTab(): ThreadPaneDefaultTab {
  return useSyncExternalStore(subscribeThreadPaneTab, getThreadPaneDefaultTab, () => 'last');
}
