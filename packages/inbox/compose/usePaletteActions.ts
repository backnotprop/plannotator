import { useCallback, type RefObject } from 'react';
import { composeActions, composeTargets, type ComposeAction } from './model';
import { useComposeSessions } from './useComposeSessions';
import { useLinkedAgents } from './useLinkedAgents';

/** The palette's Actions for the typed words: the live sessions here and on linked computers, read while it is open. */
export function usePaletteActions(open: boolean, lastSent: RefObject<string | null>, reviews: boolean): (q: string) => ComposeAction[] {
  const { model } = useComposeSessions(open);
  const { agents } = useLinkedAgents(open);
  return useCallback(
    (q: string) => composeActions(q, [...composeTargets(model?.projects ?? []), ...agents.map((a) => ({ ...a.target, machine_name: a.machineName }))], lastSent.current, reviews),
    [model, agents, lastSent, reviews],
  );
}
