/**
 * In a coordinator's chat its agent's status mark (agents/rexMark.tsx: working, waiting on the person, stopped…) sits
 * on the chat's top face, the presence's and the header's (CoordinatorPresence.tsx `CoordinatorFace`), not on the
 * marks of its messages (parts/MessageHead.tsx `HeadMark`). The screen (CoordinatorScreen.tsx) gives the pane the
 * agent's sessions, named or not (CoordinatorParts.tsx `useSpeakers`); every other pane gets none, so its marks are as
 * ever. In the window's main bundle.
 */
import { createContext, useContext } from 'react';

export const StatusOnTop = createContext<ReadonlySet<string> | null>(null);

/** Whether this session's status mark is on the chat's top face here, so its messages' marks carry none. */
export function useStatusOnTop(session: string | null | undefined): boolean {
  const sessions = useContext(StatusOnTop);
  return !!session && !!sessions?.has(session);
}
