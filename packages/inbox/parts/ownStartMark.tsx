import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { AgentTipHit } from '../agents/AgentTip';
import { LetterMark } from '../letterMarks';

/**
 * The agent a thread's own start began (config.json `inboxStarts`, server inbox-own-start.ts) draws as New message's
 * "Starts in" row does: a letter tile of the entry's name (the same seed, so the same colour), never the cloud mark.
 */
const OwnStartContext = createContext<{ session: string; name: string } | null>(null);

/** The thread's own start, for its message heads: `name` is `run.own.name`, `session` the root's `to.session`. */
export function OwnStartMark({ name, session, children }: { name: string | undefined; session: string | undefined; children: ReactNode }) {
  const value = useMemo(() => (name && session ? { session, name } : null), [name, session]);
  return <OwnStartContext.Provider value={value}>{children}</OwnStartContext.Provider>;
}

/** The entry's name when `session` is the thread's own start's agent, else null. */
export const useOwnStartName = (session: string | null | undefined): string | null => {
  const own = useContext(OwnStartContext);
  return own && session === own.session ? own.name : null;
};

/** The letter tile in a big mark's box (icons.tsx `.ib-mk`). Decorative: the name is in words beside it. */
export function OwnStartTile({ name, session }: { name: string; session: string | null }) {
  return (
    <span className="ib-mk ib-big ib-face ib-pf" data-agent-face="own-start" aria-hidden="true">
      <LetterMark name={name} seed={name} solid className="ib-pf-t" />
      <AgentTipHit id={session} host={null} name={name} />
    </span>
  );
}
