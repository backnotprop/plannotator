/**
 * Squad's switch in the window (docs/agent-guides/inbox-squad.md): experimental, off by default; Settings → Capabilities
 * → Experimental turns it (one set across linked computers), as do config.json `experimental.squad` and
 * PLANNOTATOR_EXPERIMENTAL=squad. The settings read says it (`experimental.squad`); App adopts it here and every squad
 * piece reads it: New message's other agents and Squad badge, a squad thread's summary row, its Ghost button, its ghost
 * pane and its plan card. Off, none of them draws, and the window is as it was. A turn reads the skill catalog again,
 * which has `/squad` only while it is on (the words Send pastes for the badge).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { reloadSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import type { SettingsModel } from '../api';

let on = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What the Inbox says now (App, from each settings read). */
export function adoptSquadOn(next: boolean): void {
  if (next === on) return;
  on = next;
  reloadSkillCatalog();
  for (const listener of listeners) listener();
}

/** App: the settings read's switch, adopted after the draw. */
export function useSquadOn(settings: Pick<SettingsModel, 'experimental'> | null): boolean {
  const next = settings?.experimental?.squad?.on === true;
  useEffect(() => adoptSquadOn(next), [next]);
  return next;
}

/** Whether Squad is on, for any piece of the window. */
export function useSquadSwitch(): boolean {
  return useSyncExternalStore(subscribe, () => on, () => false);
}
