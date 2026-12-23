import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import type { CardState } from './cardState';
import type { BoardLane } from './model';

/** A column's count; In progress also says how many of its cards an agent works on now ("5 · 1 working"), once an agent was given one. */
export function LaneCount({ lane, stateOf }: { lane: Pick<BoardLane, 'column' | 'cards'>; stateOf: (card: InboxCardWire) => CardState | null }) {
  const states = lane.column === 'in_progress' ? lane.cards.map(stateOf) : [];
  const working = states.filter((state) => state?.kind === 'working' && !state.resting).length;
  const given = states.some((state) => state && state.kind !== 'none');
  return (
    <span className="ib-lane-n" data-lane-working={given ? working : undefined}>
      {formatCount(lane.cards.length)}
      {given && ` · ${formatCount(working)} working`}
    </span>
  );
}
