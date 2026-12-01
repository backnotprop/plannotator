/**
 * A squad thread's read, shared with what draws inside its messages (the plan card in the body of the agent reply that
 * `squad propose` wrote, squad/SquadPlanCard.tsx). A message's body is drawn by a memoized view from its own data only
 * (parts/MessageView.tsx), so the squad reaches it here instead: `useThreadSquad` puts each read in, before paint, and
 * the card reads it by its thread's id, so it follows every read (an agent joining, a line changed) on its own.
 */
import { useSyncExternalStore } from 'react';
import type { InboxThreadSquad } from '@plannotator/core/inbox-squad-types';

export interface SharedThreadSquad {
  squad: InboxThreadSquad;
  /** Opens the thread's ghost pane. */
  openGhost: () => void;
  phone: boolean;
}

const shared = new Map<string, SharedThreadSquad>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The thread pane's latest read of `threadId`'s squad; null while Squad is off, or the thread is not a squad. */
export function shareThreadSquad(threadId: string, value: SharedThreadSquad | null): void {
  const was = shared.get(threadId) ?? null;
  if (was === value) return;
  if (value) shared.set(threadId, value);
  else shared.delete(threadId);
  for (const listener of listeners) listener();
}

/** What the thread pane shares of `threadId`'s squad, or null. */
export function useSharedThreadSquad(threadId: string): SharedThreadSquad | null {
  return useSyncExternalStore(
    subscribe,
    () => shared.get(threadId) ?? null,
    () => null,
  );
}
