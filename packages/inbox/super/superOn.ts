/**
 * Super threads' switch in the window (Settings → Capabilities, on unless turned off): `experimental.super` in
 * config.json or PLANNOTATOR_EXPERIMENTAL. The settings read says it (`experimental.super`); App adopts it here
 * (app/experimentalSwitches.ts) and every super thread piece reads it: the rows' look, the sidebar group, the
 * thread's top line, the row menu's items and the dialog. Off, none of them draws, reads or listens, and the
 * window is as it was, even for rows a server still marks with `super`.
 */
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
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

/** App: the settings read's switch, adopted after the draw; and whether this page reached the Inbox over the tailnet. */
export function useSuperOnFromSettings(settings: Pick<SettingsModel, 'experimental' | 'via'> | null): void {
  const next = settings?.experimental?.super?.on === true;
  // Before paint: the Routines slot draws the group, never a frame of the Routines row.
  useLayoutEffect(() => adoptSuperOn(next), [next]);
  const far = settings?.via === 'tailnet';
  useEffect(() => adoptSuperTailnet(far), [far]);
}

// The page reached the Inbox over the tailnet: another computer than the one its terminal would open on (signIn.ts).
let tailnet = false;
const tailnetListeners = new Set<() => void>();
const subscribeTailnet = (listener: () => void) => {
  tailnetListeners.add(listener);
  return () => void tailnetListeners.delete(listener);
};

/** What the settings read says (App; tests). */
export function adoptSuperTailnet(next: boolean): void {
  if (next === tailnet) return;
  tailnet = next;
  for (const listener of [...tailnetListeners]) listener();
}

/** Whether this page reached the Inbox over the tailnet. */
export function useSuperTailnet(): boolean {
  return useSyncExternalStore(subscribeTailnet, () => tailnet, () => false);
}

/** Whether Super threads are on, for any piece of the window. */
export function useSuperOn(): boolean {
  return useSyncExternalStore(subscribe, () => on, () => false);
}
