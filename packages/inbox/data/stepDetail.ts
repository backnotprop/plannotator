import { useEffect, useState } from 'react';
import { readInboxRunSteps, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';

type Detail = Pick<InboxRunStep, 'output' | 'diff' | 'text'>;

/** The turn with each step's detail, read with `?detail=1` while `on`, again when a step ends or one is added. */
export function useStepDetail(turn: InboxRunSteps | null, machine: string | null, on: boolean): InboxRunSteps | null {
  const version = turn ? `${turn.turn_at}:${turn.count}:${turn.steps.filter((s) => s.end !== undefined).length}` : '';
  const [held, setHeld] = useState<{ version: string; turnAt: number; byN: Map<number, Detail> }>({ version: '', turnAt: 0, byN: new Map() });
  const launchId = turn?.launch_id;
  useEffect(() => {
    if (!on || !launchId || held.version === version) return;
    let live = true;
    void apiGet<{ steps: unknown }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`, 'detail=1', machine)).then((answer) => {
      const read = readInboxRunSteps(answer.steps);
      if (!live || !read) return;
      setHeld({ version, turnAt: read.turn_at, byN: new Map(read.steps.map((step) => [step.n, { output: step.output, diff: step.diff, text: step.text }])) });
    }).catch(() => {});
    return () => { live = false; };
  }, [launchId, machine, on, version, held.version]);
  if (!turn || held.turnAt !== turn.turn_at || !held.byN.size) return turn;
  return { ...turn, steps: turn.steps.map((step) => ({ ...step, ...held.byN.get(step.n) })) };
}
