/**
 * The thread pane's switch in the window ("Work and decisions", docs/agent-guides/inbox-window.md): experimental, off
 * by default; Settings → Capabilities → Experimental turns it (one set across linked computers), as do config.json
 * `experimental.threadPane` and PLANNOTATOR_EXPERIMENTAL=thread-pane. The settings read says it
 * (`experimental.thread_pane`); App adopts it here and useThreadSidePane reads it. Off, nothing of the pane is drawn or
 * built: no header button, no way in from the foot's popovers or the phone's ⋯ sheet, and a thread is as it was.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { SettingsModel } from '../api';

let on = false;
/** The switch as the last settings read said it, from the render that read it; null before the first read (thread/phoneFace.ts). */
let read: boolean | null = null;
export const threadPaneRead = () => read;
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

/** App: the settings read's switch, adopted after the draw. */
export function useThreadPaneOn(settings: Pick<SettingsModel, 'experimental'> | null): boolean {
  const next = settings?.experimental?.thread_pane?.on === true;
  if (settings) read = next;
  useEffect(() => adoptThreadPaneOn(next), [next]);
  return next;
}

/** Whether the thread pane is on, for any piece of the window. */
export function useThreadPaneSwitch(): boolean {
  return useSyncExternalStore(subscribe, () => on, () => false);
}
