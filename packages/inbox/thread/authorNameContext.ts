/**
 * A message's author as its thread names it (thread/authorNames.tsx), for the parts the thread pane draws through
 * other components (the reply quote, a message's ⋯ menu and its toasts). Null keeps their own name: outside a thread
 * with more than one agent, a person's message, a script's post. A module of its own, so those parts import nothing else.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

export type NameOf = (message: InboxMessageWire) => string | null;
const NONE: NameOf = () => null;

const AuthorNamesContext = createContext<NameOf>(NONE);
export const AuthorNamesContextProvider = AuthorNamesContext.Provider;

export function useSharedAuthorName(): NameOf {
  return useContext(AuthorNamesContext);
}

/** A session's name as the thread gives it, asked for as a message's author. */
export const nameOfSession = (nameOf: NameOf, host: string | null, session: string): string | null => nameOf({ author: { kind: 'agent', host, session, name: null } } as InboxMessageWire);

/**
 * The names an open thread pane gives its messages, by thread, for what draws a message of that thread outside the
 * pane (the review screen, the swarm's ghost thread). The pane publishes while it is open; nothing else is kept.
 */
const published = new Map<string, NameOf>();
const listeners = new Set<() => void>();

export function publishAuthorNames(threadId: string, nameOf: NameOf): () => void {
  published.set(threadId, nameOf);
  for (const listener of listeners) listener();
  return () => {
    if (published.get(threadId) !== nameOf) return;
    published.delete(threadId);
    for (const listener of listeners) listener();
  };
}

/** The names the thread's open pane gives, now (a copy made outside the pane). */
export function authorNamesOf(threadId: string): NameOf {
  return published.get(threadId) ?? NONE;
}

/** A message's author as the thread's open pane names it, else null (then the caller's own name). */
export function useThreadAuthorName(threadId: string): NameOf {
  return useSyncExternalStore(subscribe, () => published.get(threadId) ?? NONE, () => NONE);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
