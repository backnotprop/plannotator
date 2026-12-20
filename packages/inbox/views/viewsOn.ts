/**
 * The hidden experimental switch `views` (server inbox-artifact-actions.ts, #4904), adopted from each settings read
 * (app/experimentalSwitches.ts): on, an agent's html block in a message sends the person's clicks to its thread.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { SettingsModel } from '../api';

let on = false;
const listeners = new Set<() => void>();

export function useViewsOnFromSettings(settings: Pick<SettingsModel, 'experimental'> | null): void {
  const next = (settings?.experimental as { views?: { on?: boolean } } | null | undefined)?.views?.on === true;
  useEffect(() => {
    if (next === on) return;
    on = next;
    for (const listener of listeners) listener();
  }, [next]);
}

export function useViewsOn(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => on,
  );
}
