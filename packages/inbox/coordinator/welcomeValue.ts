import { useSyncExternalStore } from 'react';
import type { InboxDraft } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

export type WelcomeValue = Omit<NonNullable<InboxDraft['coordinator_welcome']>, 'folded'>;

export function welcomeOf(c: InboxCoordinator): WelcomeValue {
  return { workers: c.settings?.workers, cloud: c.settings?.cloud, instructions: c.instructions?.text };
}

/**
 * The card in a chat, for that chat's Send. `save` keeps what it says (and settles it); `words`: what the person
 * changed on it, as their message says it, or null when they changed nothing.
 */
export interface PendingWelcome {
  save: () => Promise<void>;
  words: string | null;
}
const pending = new Map<string, PendingWelcome>();
const heard = new Set<() => void>();
export const pendingWelcome = {
  get: (thread: string) => pending.get(thread),
  set(thread: string, one: PendingWelcome) {
    const said = pending.get(thread)?.words;
    pending.set(thread, one);
    if (said !== one.words) for (const tell of heard) tell();
  },
  delete(thread: string) {
    if (pending.delete(thread)) for (const tell of heard) tell();
  },
};
const subscribe = (tell: () => void) => {
  heard.add(tell);
  return () => void heard.delete(tell);
};
/** The changed card's words, or null: while there are any, the chat's Send has something to send. */
export function useWelcomeWords(thread: string): string | null {
  return useSyncExternalStore(subscribe, () => pending.get(thread)?.words ?? null, () => null);
}
