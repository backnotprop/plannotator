import { useCallback, useSyncExternalStore } from 'react';
import { storage } from '@plannotator/ui/utils/storage';

/** Whether the coordinator's right panel sits beside its chat on a computer: one choice for the window, remembered. */
export const COORDINATOR_PANEL_OPEN_KEY = 'plannotator-inbox-coordinator-panel-open';

const listeners = new Set<() => void>();
let open = storage.getItem(COORDINATOR_PANEL_OPEN_KEY) !== '0';

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const read = () => open;

export function setCoordinatorPanelOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  storage.setItem(COORDINATOR_PANEL_OPEN_KEY, next ? '1' : '0');
  listeners.forEach((fn) => fn());
}

export function usePanelOpen(): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore(subscribe, read, read);
  return [value, useCallback((next: boolean) => setCoordinatorPanelOpen(next), [])];
}
