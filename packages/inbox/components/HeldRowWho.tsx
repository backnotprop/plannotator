/**
 * Keyboard focus resting on a list row opens what its project opens on hover (LeadLine.tsx). One for the
 * list, so a row pays nothing for it. Only on a row focus was moved to, once it rests there: a key that steps through
 * the rows opens none on the way. A row with a card of its own (rowParts.tsx `rowHasCard`) opens that instead.
 */
import { useEffect, useState } from 'react';
import { noHover } from '@plannotator/ui/utils/textCut';
import { TipOver } from '../agents/AgentTip';
import { readOwedInboxAgents } from '../agentsList';
import { focusMoved } from '../lastInput';
import { useKeyboardHeld } from './keyboardOn';
import type { InboxListProps } from './InboxList';
import { rowAgentsOf } from './LeadLine';
import { RowWhoTip } from './RowAgents';
import { rowHasCard } from './rowParts';

const REST_MS = 600;
const STOPS = ['keydown', 'pointermove', 'pointerdown', 'scroll'] as const;

export function HeldRowWho({ sections, archived, projectNames }: Pick<InboxListProps, 'sections' | 'archived' | 'projectNames'>) {
  const held = useKeyboardHeld();
  const [at, setAt] = useState<Element | null>(null);
  useEffect(() => {
    if (!held?.matches('.ib-lbody [data-thread-id]') || noHover() || !focusMoved()) return;
    const timer = setTimeout(() => {
      readOwedInboxAgents();
      setAt(held);
    }, REST_MS);
    const stop = () => {
      clearTimeout(timer);
      setAt(null);
    };
    for (const event of STOPS) document.addEventListener(event, stop, true);
    return () => {
      stop();
      for (const event of STOPS) document.removeEventListener(event, stop, true);
    };
  }, [held]);
  const project = at === held ? at?.querySelector('.ib-lead-p') : null;
  const id = project && at!.getAttribute('data-thread-id');
  const row = id ? (sections.flatMap((s) => s.threads).find((r) => r.thread_id === id) ?? archived?.rowOf(id)) : null;
  if (!project?.isConnected || !row || rowHasCard(row)) return null;
  return <TipOver el={project} side="bottom" align="start" content={<RowWhoTip {...rowAgentsOf(row, projectNames?.get(row.project.id) ?? row.project.name)} />} />;
}
