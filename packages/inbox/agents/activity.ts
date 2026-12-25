/**
 * What an agent does right now, for its tooltip: the words its thread's working line says (parts/runAction.ts), from the
 * steps this window already holds (data/runSteps.ts). Nothing is asked for, so an agent whose steps are not here has none.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { runSteps } from '../data/runSteps';
import { runAction } from '../parts/runAction';

/** Null: in no turn this window knows of. Empty: in one, and what it does is not known. */
function turnOf(agent: InboxAgent, machine: string | null): string | null {
  const turn = runSteps.of({ launch: agent.launch?.id ?? null, sessions: [agent.session, agent.id, ...(agent.continues ?? [])] }, machine);
  if (!turn || turn.waiting) return null;
  const step = turn.steps.at(-1);
  const words = step && !step.failed ? runAction(step) : 'Working';
  return words === 'Working' ? '' : words;
}

/** The least a phrase stays, as in the thread's line. */
const HOLD_MS = 1150;

export function useAgentTurn(agent: InboxAgent | null, machine: string | null): string | null {
  const now = useSyncExternalStore(runSteps.subscribe, () => (agent ? turnOf(agent, machine) : null), () => null);
  const [shown, setShown] = useState(now);
  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
  }, [shown]);
  useEffect(() => {
    if (now === shown) return;
    const wait = now && shown ? since.current + HOLD_MS - performance.now() : 0;
    if (wait <= 0) return setShown(now);
    const timer = setTimeout(() => setShown(now), wait);
    return () => clearTimeout(timer);
  }, [now, shown]);
  // The turn's end shows at once.
  return now === null ? null : (shown ?? now);
}
