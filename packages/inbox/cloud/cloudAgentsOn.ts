/**
 * The switch `cloud-agents` (off by default): the person's boat and Conductor accounts. The Inbox sends
 * `experimental.cloud_agents` only while it is on, so with it off nothing offers to link one, and the window asks the Inbox nothing about them.
 */
import { useSyncExternalStore } from 'react';

let on = false;
const heard = new Set<() => void>();

export const cloudAgentsOnOf = (settings: { experimental?: { cloud_agents?: { on: boolean } } | null } | null | undefined): boolean => settings?.experimental?.cloud_agents?.on === true;

/** From the settings read (grid/gridOn.ts `useGridOn`). */
export function setCloudAgentsSwitch(next: boolean): void {
  if (next === on) return;
  on = next;
  for (const listener of heard) listener();
}

const hear = (listener: () => void) => (heard.add(listener), () => void heard.delete(listener));
const now = () => on;
export const useCloudAgentsOn = (): boolean => useSyncExternalStore(hear, now, now);
