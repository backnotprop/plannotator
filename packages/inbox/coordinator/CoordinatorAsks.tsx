import { useEffect, useMemo, useState } from 'react';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { Icon } from '../icons';

/** Said to a screen reader only: the icon says it on screen (the person, 2026-12-14). */
const labels = { 'in-progress': 'In progress', open: 'Open', complete: 'Complete' };
const icons = { 'in-progress': 'doing', open: 'todo', complete: 'done' } as const;

interface Props {
  asks: readonly InboxCoordinatorAsk[];
  onJump: (message: string) => void;
}

/**
 * Newest first, by when the person asked (the person, 2026-12-14: "top-down, new to old"), whatever the state, so a row
 * keeps its place when its state changes. These are links to chat, never task toggles. Each reads as a worker row
 * above it: one line cut with an ellipsis, its icon and no state word; the heading as Working's, folding on a press as Done does, but open at first: these are the person's own requests.
 */
export function CoordinatorAsks({ asks, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  // A message id is `msg_<ulid>`: its order is the order the messages were written. Requests of one message keep log order.
  const newest = useMemo(() => [...asks].sort((a, b) => (a.message_id < b.message_id ? 1 : a.message_id > b.message_id ? -1 : 0)), [asks]);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  return (
    <section className="ib-co-asks" aria-label="Asks">
      <h3 className="ib-co-gh">
        <button type="button" className="ib-co-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Asks <span className="ib-co-n">{asks.length}</span>
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
        </button>
      </h3>
      {open && newest.map((ask) => (
        <button type="button" className="ib-co-askrow" key={ask.key} data-co-ask={ask.key} data-state={ask.state}
          data-selected={selected?.key === ask.key || undefined}
          title={ask.name}
          onClick={() => { select(ask); onJump(ask.message_id); }}>
          <StepIcon status={icons[ask.state]} />
          <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
          <span className="ib-sr">{`, ${labels[ask.state]}`}</span>
        </button>
      ))}
    </section>
  );
}
