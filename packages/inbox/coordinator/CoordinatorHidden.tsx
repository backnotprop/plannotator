import { useState } from 'react';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { titleOf } from '../components/rowParts';
import { Icon } from '../icons';
import { GoalIcon } from './CoordinatorAsks';
import { CoordinatorMark } from './CoordinatorMark';
import { goalKind } from './goalOrder';
import type { CoordinatorLine } from './useCoordinatorLines';
import { VisibleRows } from './VisibleRows';

export type HiddenItem = { id: string } & ({ line: CoordinatorLine; ask?: undefined } | { ask: InboxCoordinatorAsk; line?: undefined });

const idOf = (item: HiddenItem) => item.id;

interface Props {
  /** Newest hidden first. */
  items: readonly HiddenItem[];
  onOpen: (thread: string) => void;
  onJump?: (message: string, key: string) => void;
  onUnhide: (kind: 'thread' | 'ask', id: string) => void;
}

/** "Hidden 3", last in the panel and folded until pressed; its arrow at the line's right end. */
export function CoordinatorHidden({ items, onOpen, onJump, onUnhide }: Props) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <section className="ib-co-hidden" aria-label="Hidden">
      <h3 className="ib-co-gh">
        <button type="button" className="ib-co-hiddenfold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>Hidden <span className="ib-co-n">{items.length}</span></span>
          <span aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
        </button>
      </h3>
      {open && (
        <ul>
          <VisibleRows items={items} idOf={idOf}>
            {(item, place) => {
              const name = item.line ? titleOf(item.line.row) : item.ask.name;
              const [kind, id] = item.line ? ['thread' as const, item.line.id] : ['ask' as const, item.ask.key];
              return (
                <li key={item.id} ref={place.ref} aria-posinset={place.at} aria-setsize={place.of} className="ib-co-hiddenli">
                  <button type="button" className="ib-co-hiddenrow" data-co-hidden={id} title={name}
                    onClick={() => (item.line ? onOpen(id) : onJump?.(item.ask.message_id, id))}>
                    {item.line ? <CoordinatorMark mark={item.line.place.mark} seed={id} /> : <GoalIcon kind={goalKind(item.ask)} />}
                    <span className="ib-co-askrow-name" dir="auto">{name}</span>
                  </button>
                  <button type="button" className="ib-co-unhide" aria-label={`Unhide: ${name}`} onClick={() => onUnhide(kind, id)}>Unhide</button>
                </li>
              );
            }}
          </VisibleRows>
        </ul>
      )}
    </section>
  );
}
