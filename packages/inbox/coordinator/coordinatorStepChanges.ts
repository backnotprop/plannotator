import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { StepsSubscribe } from '../steps/useThreadSteps';
import type { CoordinatorLines } from './useCoordinatorLines';

type Lines = CoordinatorLines['byId'];

// One subscription per panel. A folded or virtualized row picks up its revision on mount.
// Keep a hidden panel's changes until it shows, without fetching while a worker tab covers it.
function changes() {
  const revisions = new Map<string, number>();
  const pending = new Set<string>();
  const listeners = new Map<string, () => void>();
  let next = 0;
  function change(id: string) {
    revisions.set(id, ++next);
    listeners.get(id)?.();
  }
  return {
    revision: (id: string) => revisions.get(id) ?? 0,
    subscribe(id: string, notify: () => void) {
      listeners.set(id, notify);
      return () => { listeners.delete(id); };
    },
    watch(lines: Lines, visible: boolean, subscribe?: StepsSubscribe) {
      for (const id of revisions.keys()) if (!lines.has(id)) revisions.delete(id);
      for (const id of pending) {
        if (!lines.has(id)) pending.delete(id);
        else if (visible) {
          pending.delete(id);
          change(id);
        }
      }
      return subscribe?.((id) => {
        // Presence and reconnect already have their own paths. Neither should read every worker.
        if (!lines.has(id)) return;
        if (visible) change(id);
        else pending.add(id);
      });
    },
  };
}

export const PanelSteps = createContext<ReturnType<typeof changes> | null>(null);

export function usePanelSteps(lines: Lines, visible: boolean, subscribe?: StepsSubscribe) {
  const [panel] = useState(changes);
  useLayoutEffect(() => panel.watch(lines, visible, subscribe), [lines, panel, visible, subscribe]);
  return panel;
}

export function useStepRevision(id: string) {
  const panel = useContext(PanelSteps);
  const subscribe = useCallback((notify: () => void) => panel?.subscribe(id, notify) ?? (() => {}), [panel, id]);
  return useSyncExternalStore(subscribe, () => panel?.revision(id) ?? 0, () => 0);
}
