import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { placeOf } from '../agents/places';
import { HostMark, Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { useLinkRow, type AskLinks } from './askLinks';
import type { CoordinatorLines } from './useCoordinatorLines';
import { VisibleRows, type RowPlace } from './VisibleRows';

/** Said to a screen reader only: the icon says it on screen (the person, 2026-12-14). */
const labels = { 'in-progress': 'In progress', open: 'Open', complete: 'Complete' };
const icons = { 'in-progress': 'doing', open: 'todo', complete: 'done' } as const;

interface Props {
  asks: readonly InboxCoordinatorAsk[];
  threads: CoordinatorLines['byId'];
  links: AskLinks;
  onJump: (message: string) => void;
}

/** One ask, ending with the agent of the first thread working on it (askLinks.ts lights them). */
const AskRow = memo(function AskRow({ ask, threads, links, selected, onPress, place }: Pick<Props, 'threads' | 'links'> & { ask: InboxCoordinatorAsk; selected: boolean; onPress: (ask: InboxCoordinatorAsk) => void; place: RowPlace }) {
  const row = useRef<HTMLButtonElement>(null);
  const link = useLinkRow(links, 'ask', ask.key, row);
  const workers = (ask.threads ?? []).flatMap((id) => threads.get(id) ?? []);
  const host = workers[0]?.thread.agent?.app ?? workers[0]?.thread.agent?.host;
  const names = workers.map((w) => titleOf(w.row)).join(', ');
  return (
    <li ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}>
      <button ref={row} type="button" className="ib-co-askrow" data-co-ask={ask.key} data-co-link={link} data-state={ask.state}
        data-selected={selected || undefined}
        title={names ? `${ask.name} · ${names}` : ask.name}
        onClick={() => onPress(ask)}>
        <StepIcon status={icons[ask.state]} />
        <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
        <span className="ib-sr">{`, ${labels[ask.state]}`}{names ? `, ${names}` : ''}</span>
        <span className="ib-co-agent">{host && <HostMark host={host} place={placeOf(workers[0]?.thread.agent)} />}</span>
      </button>
    </li>
  );
});

const keyOf = (ask: InboxCoordinatorAsk) => ask.key;

/**
 * Newest first, by when the person asked (the person, 2026-12-14: "top-down, new to old"), whatever the state, so a row
 * keeps its place when its state changes. These are links to chat, never task toggles. Each reads as a worker row
 * above it: one line cut with an ellipsis, its icon and no state word; the heading as Working's, folding on a press as Done does, but open at first: these are the person's own requests.
 */
export function CoordinatorAsks({ asks, threads, links, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  // A message id is `msg_<ulid>`: its order is the order the messages were written. Requests of one message keep log order.
  const newest = useMemo(() => [...asks].sort((a, b) => (a.message_id < b.message_id ? 1 : a.message_id > b.message_id ? -1 : 0)), [asks]);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  const press = useCallback((ask: InboxCoordinatorAsk) => { select(ask); onJump(ask.message_id); }, [onJump]);

  return (
    <section className="ib-co-asks" aria-label="Asks">
      <h3 className="ib-co-gh">
        <button type="button" className="ib-co-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Asks <span className="ib-co-n">{asks.length}</span>
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
        </button>
      </h3>
      {open && (
        <ul>
          <VisibleRows items={newest} idOf={keyOf} listed={links.asksListed}>
            {(ask, place) => <AskRow ask={ask} threads={threads} links={links} selected={selected?.key === ask.key} onPress={press} place={place} />}
          </VisibleRows>
        </ul>
      )}
    </section>
  );
}
