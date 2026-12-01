/**
 * The newest release whose What's new page this person has looked at (the owner, 2026-11-30: "there seems to be a
 * persistent like little dot that I can't get rid of ... I clicked and clicked on the new version and it's still just a
 * purple little dot"). After an update the Help menu's "?" and its What's new row carry a dot (components/HelpMenu.tsx);
 * once the What's new page has shown that release (however it was opened: the menu's row, the "What's new in X" notice,
 * Settings → About, a `#whats-new=X` link), both dots go, and a newer release brings them back. The notice itself stays
 * for the run, a plain link with no dot (Updates.tsx UpdateButton).
 *
 * Kept by the Inbox (update-state.json `whatsNewSeen`, packages/server/inbox-whats-new-seen.ts), so looking once clears
 * the dot in every window of this Inbox: the phone's, another computer's browser, another tab. The window learns it
 * from the list read and from `event: status` (live: another open window loses its dot without a reload), and marks it
 * with `POST /api/inbox/whats-new/seen`. Also kept in this browser's Plannotator storage (`@plannotator/ui/utils/storage`,
 * cookies by host), which is all an older Inbox has: its window still loses the dot here, and the failed write is
 * dropped without a word. Either one saying "looked at" is enough. Only the newest release is kept: looking at an older
 * release's notes later never brings a dot back.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { getItem, setItem } from '@plannotator/ui/utils/storage';
import { compareVersions } from './whatsNew';
import { inboxUrl } from './inboxUrl';

export const WHATS_NEW_SEEN_KEY = 'plannotator-inbox-whats-new-seen';

/** What the Inbox said (`whats_new_seen`); undefined until it says anything (an older Inbox never does). */
let server: string | null | undefined;

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of this browser may have looked meanwhile (an older Inbox): read again when this one comes to the front.
  if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('focus', changed);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('focus', changed);
  };
}

const covers = (at: string | null | undefined, version: string) => !!at && (at === version || compareVersions(at, version) > 0);

/** True once `version`'s What's new was looked at (or a newer release's), on any window of this Inbox or in this browser. */
export function whatsNewSeen(version: string): boolean {
  return covers(server, version) || covers(getItem(WHATS_NEW_SEEN_KEY), version);
}

/** The Inbox's `whats_new_seen` (the list read, `event: status`); a model without the field (an older Inbox) changes nothing. */
export function learnWhatsNewSeen(model: { whats_new_seen?: string | null }): void {
  if (!('whats_new_seen' in model)) return;
  const next = typeof model.whats_new_seen === 'string' ? model.whats_new_seen : null;
  if (next === server) return;
  server = next;
  changed();
}

/** The What's new page showed `version`: remembered in this browser at once, and by the Inbox for its other windows. */
export function markWhatsNewSeen(version: string): void {
  if (!covers(getItem(WHATS_NEW_SEEN_KEY), version)) {
    setItem(WHATS_NEW_SEEN_KEY, version);
    changed();
  }
  if (covers(server, version)) return;
  // Loaded when first needed: api.ts reads this file for the list's `whats_new_seen`.
  void import('./api')
    .then(({ apiPost }) => apiPost<{ whats_new_seen?: string | null }>(inboxUrl('/whats-new/seen'), { version }))
    .then((answer) => learnWhatsNewSeen(answer ?? {}))
    // An older Inbox (no such route) or a refusal: this browser's copy above still clears the dot here.
    .catch(() => {});
}

/** Whether `version`'s notes were looked at, redrawn when that changes. False for no release. */
export function useWhatsNewSeen(version: string | null): boolean {
  return useSyncExternalStore(subscribe, () => (version ? whatsNewSeen(version) : false), () => false);
}

/** The What's new page: marks the release it shows as looked at (null while nothing is shown). */
export function useMarkWhatsNewSeen(version: string | null | undefined): void {
  useEffect(() => {
    if (version) markWhatsNewSeen(version);
  }, [version]);
}

/** Tests only: forget what the Inbox said, as a fresh page has heard nothing yet. */
export function resetWhatsNewSeenForTests(): void {
  server = undefined;
}
