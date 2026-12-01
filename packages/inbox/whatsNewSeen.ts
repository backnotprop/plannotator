/**
 * The newest release whose What's new page this person has looked at (the owner, 2026-11-30: "there seems to be a
 * persistent like little dot that I can't get rid of ... I clicked and clicked on the new version and it's still just a
 * purple little dot"). After an update the Help menu's "?" and its What's new row carry a dot (components/HelpMenu.tsx);
 * once the What's new page has shown that release (however it was opened: the menu's row, the "What's new in X" notice,
 * Settings → About, a `#whats-new=X` link), both dots go, and a newer release brings them back. The notice itself stays
 * for the run, a plain link with no dot (Updates.tsx UpdateButton).
 *
 * Kept in the browser's Plannotator storage (`@plannotator/ui/utils/storage`: cookies, scoped by host and not port, so
 * every window and tab of this browser and every restart of the Inbox read the same value). Only the newest release is
 * kept: looking at an older release's notes later never brings a dot back. Other windows read it again when they come
 * to the front.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { getItem, setItem } from '@plannotator/ui/utils/storage';
import { compareVersions } from './whatsNew';

export const WHATS_NEW_SEEN_KEY = 'plannotator-inbox-whats-new-seen';

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window may have looked meanwhile: read again when this one comes to the front.
  if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('focus', changed);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('focus', changed);
  };
}

/** True once `version`'s What's new was looked at here (or a newer release's). */
export function whatsNewSeen(version: string): boolean {
  const at = getItem(WHATS_NEW_SEEN_KEY);
  return at !== null && (at === version || compareVersions(at, version) > 0);
}

/** The What's new page showed `version`: remember it, unless a newer release was already looked at. */
export function markWhatsNewSeen(version: string): void {
  if (whatsNewSeen(version)) return;
  setItem(WHATS_NEW_SEEN_KEY, version);
  changed();
}

/** Whether `version`'s notes were looked at, redrawn when that changes. False for no release. */
export function useWhatsNewSeen(version: string | null): boolean {
  return useSyncExternalStore(subscribe, () => (version ? whatsNewSeen(version) : false), () => false);
}

/** The What's new page: marks the release it shows as looked at. */
export function useMarkWhatsNewSeen(version: string | null | undefined): void {
  useEffect(() => {
    if (version) markWhatsNewSeen(version);
  }, [version]);
}
