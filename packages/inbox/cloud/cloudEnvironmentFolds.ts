/** Which cloud environments the sidebar folds: this browser's choice, shared by every sidebar on the page. */
import { useSyncExternalStore } from 'react';
import { storage } from '@plannotator/ui/utils/storage';

export const CLOUD_ENVS_CLOSED_COOKIE = 'plannotator-inbox-cloud-envs-closed';

/** At most this many folded environments are kept: past it, the oldest fold goes first. */
export const CLOUD_ENVS_CLOSED_MAX = 40;

const ENV_ID = /^cloud\.[0-9a-f]{1,32}$/;

/** The cookie's value, environment ids separated by commas. */
export function parseClosedEnvironments(raw: string | null): readonly string[] {
  return [...new Set((raw ?? '').split(',').filter((id) => ENV_ID.test(id)))];
}

const listeners = new Set<() => void>();
const read = () => storage.getItem(CLOUD_ENVS_CLOSED_COOKIE) ?? '';
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function setCloudEnvironmentOpen(id: string, open: boolean): void {
  if (!ENV_ID.test(id)) return;
  const closed = parseClosedEnvironments(read()).filter((known) => known !== id);
  if (!open) closed.push(id);
  const value = closed.slice(-CLOUD_ENVS_CLOSED_MAX).join(',');
  if (value) storage.setItem(CLOUD_ENVS_CLOSED_COOKIE, value);
  else storage.removeItem(CLOUD_ENVS_CLOSED_COOKIE);
  for (const listener of [...listeners]) listener();
}

export function useCloudEnvironmentFolds(): { closed: (id: string) => boolean; toggle: (id: string) => void } {
  const closed = new Set(parseClosedEnvironments(useSyncExternalStore(subscribe, read, () => '')));
  return { closed: (id) => closed.has(id), toggle: (id) => setCloudEnvironmentOpen(id, closed.has(id)) };
}
