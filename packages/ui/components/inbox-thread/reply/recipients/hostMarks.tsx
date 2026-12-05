/**
 * The host's face marks as a React context (the contract's `HostMarkContextValue`): every place that draws the
 * recipient chip, its list and a stack of agents (a thread's reply box, and a host's own callers outside it) gets the
 * host's marks without passing them down. The Inbox provides its face-aware mark (its `icons.tsx` `HostMark`: the face
 * the person chose for an agent). With no provider, ui draws its own plain mark (`inbox-thread/icons` `HostMark`).
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { HostMark } from '../../icons';
import type { HostMarkContextValue, HostMarkProps } from '../types';

/** A host's agent mark: `agent` names the one agent it is for, so a host can draw that agent's own face. */
export type RecipientMark = (props: HostMarkProps) => ReactNode;

/** ui's own: the host's plain mark, whatever the agent. */
function PlainMark({ host, big }: HostMarkProps) {
  return <HostMark host={host} big={big} />;
}

export const HostMarkContext = createContext<HostMarkContextValue>({});

/** The agent mark to draw: the nearest provider's, else ui's plain one. */
export function useHostMark(): RecipientMark {
  const { HostMark: given } = useContext(HostMarkContext);
  return given ?? PlainMark;
}

/**
 * Draws `children` with `marks` over the nearest provider's (a mark `marks` lacks stays the outer one's); with no
 * mark given, as they are. The value keeps its identity while the marks do.
 */
export function HostMarkProvider({ marks, children }: { marks: HostMarkContextValue | undefined; children: ReactNode }) {
  const outer = useContext(HostMarkContext);
  const host = marks?.HostMark;
  const author = marks?.AuthorMark;
  const value = useMemo<HostMarkContextValue>(() => ({ HostMark: host ?? outer.HostMark, AuthorMark: author ?? outer.AuthorMark }), [outer, host, author]);
  if (!host && !author) return <>{children}</>;
  return <HostMarkContext.Provider value={value}>{children}</HostMarkContext.Provider>;
}
