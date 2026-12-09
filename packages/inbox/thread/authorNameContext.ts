/**
 * A message's author as its thread names it (thread/authorNames.tsx), for the parts the thread pane draws through
 * other components (the reply quote, a message's ⋯ menu and its toasts). Null keeps their own name: outside a thread
 * with more than one agent, a person's message, a script's post. A module of its own, so those parts import nothing else.
 */
import { createContext, useContext } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

const AuthorNamesContext = createContext<(message: InboxMessageWire) => string | null>(() => null);
export const AuthorNamesProvider = AuthorNamesContext.Provider;

export function useSharedAuthorName(): (message: InboxMessageWire) => string | null {
  return useContext(AuthorNamesContext);
}
