/**
 * Super threads' switch in the window (Step 1, hidden): `experimental.super` in config.json or
 * PLANNOTATOR_EXPERIMENTAL=super. The settings read says it (`experimental.super`); App adopts it here
 * (app/experimentalSwitches.ts) and every super thread piece reads it: the rows' look, the sidebar group, the
 * thread's top line, the row menu's items and the dialog. Off, none of them draws, reads or listens, and the
 * window is as it was, even for rows a server still marks with `super`.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { SettingsModel } from '../api';

let on = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** What the Inbox says now (App, from each settings read; tests). */
export function adoptSuperOn(next: boolean): void {
  if (next === on) return;
  on = next;
  for (const listener of [...listeners]) listener();
}

/** The switch now, outside React (the list filter's step-aside). */
export const superOnNow = (): boolean => on;

/** App: the settings read's switch, adopted after the draw. */
export function useSuperOnFromSettings(settings: Pick<SettingsModel, 'experimental'> | null): void {
  const next = settings?.experimental?.super?.on === true;
  useEffect(() => adoptSuperOn(next), [next]);
}

/** Whether Super threads are on, for any piece of the window. */
export function useSuperOn(): boolean {
  return useSyncExternalStore(subscribe, () => on, () => false);
}
