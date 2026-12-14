import { useEffect, useState } from 'react';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { ASK_STATES } from '../../shared/inbox/coordinator-asks';
import { Icon } from '../icons';

const labels = { 'in-progress': 'In progress', open: 'Open', complete: 'Complete' };
const icons = { 'in-progress': 'doing', open: 'todo', complete: 'done' } as const;

interface Props {
  asks: readonly InboxCoordinatorAsk[];
  onJump: (message: string) => void;
}

/** Group by state, keeping log order within each group. These are links to chat, never task toggles. */
export function CoordinatorAsks({ asks, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  return (
    <section className="ib-co-asks" aria-label="Asks">
      <h3>Asks <span className="ib-co-n">{asks.length}</span></h3>
      {ASK_STATES.flatMap((state) => asks.filter((ask) => ask.state === state).map((ask) => (
        <button type="button" key={ask.key} data-co-ask={ask.key} data-state={state}
          data-selected={selected?.key === ask.key || undefined}
          title={`Go to your message · ${ask.name}`}
          onClick={() => { select(ask); onJump(ask.message_id); }}>
          <StepIcon status={icons[state]} />
          <span dir="auto">{ask.name}</span>
          <span className="ib-co-ask-status">{labels[state]}</span>
          <Icon name="arrowUpRight" size={13} />
        </button>
      )))}
    </section>
  );
}
