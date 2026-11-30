/**
 * The agent mark the recipient chip, its list and a stack of agents draw: a context part, so every place that draws
 * the chip (a thread's reply box, and a host's own callers outside it) gets the host's mark without passing it down.
 * The Inbox provides its face-aware mark (its `icons.tsx` `HostMark`: the face the person chose for an agent). With no
 * provider, ui draws its own plain mark for the host (`inbox-thread/icons` `HostMark`).
 */
import { createContext, useContext, type ReactNode } from 'react';
import { HostMark } from '../../icons';
import type { HostMarkProps } from '../types';

/** A host's agent mark: `agent` names the one agent it is for, so a host can draw that agent's own face. */
export type RecipientMark = (props: HostMarkProps) => ReactNode;

/** ui's own: the host's plain mark, whatever the agent. */
function PlainMark({ host, big }: HostMarkProps) {
  return <HostMark host={host} big={big} />;
}

export const RecipientMarkContext = createContext<RecipientMark>(PlainMark);

/** The mark to draw: the nearest provider's, else ui's plain one. */
export function useRecipientMark(): RecipientMark {
  return useContext(RecipientMarkContext);
}

/** Draws `children` with `mark` as their agent mark; with none, as they are. */
export function RecipientMarkProvider({ mark, children }: { mark: RecipientMark | undefined; children: ReactNode }) {
  if (!mark) return <>{children}</>;
  return <RecipientMarkContext.Provider value={mark}>{children}</RecipientMarkContext.Provider>;
}
