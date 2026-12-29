/**
 * Where the one-time dialogs of plan review, annotate and code review keep "seen" (#1052). Each keeps its own cookie
 * (its storage key, holding the version seen), and the Plannotator server keeps the same key and version in its
 * machine state (`firstRunSeen` in state.json, through POST /api/config), so a browser that keeps no cookies (a
 * temporary profile such as Glimpse's, a cleared or new browser) never shows a dialog again once it was seen. Either
 * one saying "seen" is enough; neither does nothing.
 *
 * The server's answer arrives with the page's first read (`configStore.init`); the Apps read their gates again right
 * after it, before any dialog may open, and call `shareFirstRunSeen` so a dialog seen before this change, whose only
 * record is the cookie, is kept by the server too.
 */

import { firstRunSeenCovers } from '@plannotator/core/config-types';
import { configStore } from '../config/configStore';
import { storage } from './storage';

/** Every dialog kept this way: its storage key and current version (kept here, so `shareFirstRunSeen` knows them). */
const KNOWN = new Map<string, string>();

/** A dialog's gate: its storage key and the version it shows. */
export function firstRunGate(key: string, version: string): { seen: () => boolean; mark: () => void } {
  KNOWN.set(key, version);
  return {
    // A read writes nothing (`peek` seeds no defaults): before the store is resolved the server has said nothing.
    // The server may keep a higher version, seen by a newer install on this machine: that covers this one.
    seen: () => configStore.peek('managedOffline') === true || storage.getItem(key) === version || firstRunSeenCovers(configStore.peek('firstRunSeen')?.[key], version),
    mark: () => {
      storage.setItem(key, version);
      const kept = configStore.get('firstRunSeen');
      if (!firstRunSeenCovers(kept[key], version)) configStore.set('firstRunSeen', { ...kept, [key]: version });
    },
  };
}

/**
 * The version the server keeps for a key whose seen value is not a counted version (the update toast's
 * `<version>@<ms>` rhythm, the update dot's dismissed version): read once the store is resolved, else undefined,
 * so a read before the server answered says nothing either way.
 */
export function keptFirstRunSeen(key: string): string | undefined {
  return configStore.peek('firstRunSeen')?.[key];
}

/** Keep `version` for `key` on the server (one write), unless the server already keeps that exact value. */
export function keepFirstRunSeen(key: string, version: string): void {
  const kept = configStore.get('firstRunSeen');
  if (kept[key] !== version) configStore.set('firstRunSeen', { ...kept, [key]: version });
}

/**
 * After the server's answer: the dialogs this browser's cookies say were seen and the server does not keep yet go to
 * the server, in one write; nothing when there are none.
 */
export function shareFirstRunSeen(): void {
  const kept = configStore.get('firstRunSeen');
  const missing: Record<string, string> = {};
  for (const [key, version] of KNOWN) {
    if (storage.getItem(key) === version && !firstRunSeenCovers(kept[key], version)) missing[key] = version;
  }
  if (Object.keys(missing).length > 0) configStore.set('firstRunSeen', { ...kept, ...missing });
}
