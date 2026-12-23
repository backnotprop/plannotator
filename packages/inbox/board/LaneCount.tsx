import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import type { CardState } from './cardState';
import type { BoardLane } from './model';

/** A column's count; In progress also says how many of its cards an agent works on now ("5 · 1 working"), where there is room for it. */
export function LaneCount({ lane, stateOf }: { lane: Pick<BoardLane, 'column' | 'cards'>; stateOf: (card: InboxCardWire) => CardState | null }) {
  const working = lane.column !== 'in_progress' ? 0 : lane.cards.map(stateOf).filter((state) => state?.kind === 'working' && !state.resting).length;
  return (
    <>
      <span className="ib-lane-n">{formatCount(lane.cards.length)}</span>
      {working > 0 && (
        <span className="ib-lane-n ib-lane-w" data-lane-working={working}>
          <span>{`· ${formatCount(working)} working`}</span>
        </span>
      )}
    </>
  );
}
