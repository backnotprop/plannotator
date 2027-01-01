/**
 * Move to Inbox: one item and one list for a thread's ⋯, a row's right-click menu, the picked rows and a coordinator's ⋯.
 * The list swaps in as Add tag's does. A swarm is one thread, so it goes whole; a coordinator takes the threads it runs.
 */
import { useLayoutEffect, useRef } from 'react';
import { Menu } from '@base-ui/react/menu';
import { focusAfterSwap } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { plural } from '@plannotator/core/inbox-format';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxDef } from '../../shared/inbox/inbox-set';
import { Icon } from '../icons';
import { coordinatorOfChat, useCoordinatorListIds, useCoordinators } from '../coordinator/coordinatorStore';
import { InboxMark } from './InboxCard';
import { inboxOfRow } from './current';
import { canMove, moveThreads } from './moveThreads';
import { heldRow, useInboxes } from './useInboxes';

/** A thread a coordinator runs goes with its coordinator, never by itself. */
function useMovable(rows: readonly (InboxListRow | undefined)[]): InboxListRow[] {
  const inboxes = useInboxes();
  const held = useCoordinatorListIds();
  const { byChat } = useCoordinators();
  if ((inboxes?.list.length ?? 0) < 2) return [];
  return rows.filter((row): row is InboxListRow => !!row && canMove(row) && (byChat.has(row.thread_id) || !held.has(row.thread_id)));
}

export function MoveToInboxItem({ rows, onOpen }: { rows: readonly (InboxListRow | undefined)[]; onOpen: () => void }) {
  if (useMovable(rows).length === 0) return null;
  return (
    <Menu.Item className="ib-pmi" label="Move to Inbox" closeOnClick={false} onClick={onOpen} data-move-inbox-item="">
      <Icon name="inbox" size={15} />
      Move to Inbox
      <span className="ib-zsub">
        <Icon name="chevR" size={13} />
      </span>
    </Menu.Item>
  );
}

/** `onMoving`: just before the rows leave the list. */
export function MoveToInboxList({ rows: asked, onBack, onMoving }: { rows: readonly (InboxListRow | undefined)[]; onBack: () => void; onMoving?: () => void }) {
  const inboxes = useInboxes();
  const coordinators = useCoordinators();
  const rows = useMovable(asked);
  const back = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => focusAfterSwap(() => back.current), []);
  const homes = new Set(rows.map(inboxOfRow));
  const move = (to: InboxDef) => {
    const runs = rows.flatMap((row) => (coordinatorOfChat(coordinators, row.thread_id)?.managed ?? []).filter((entry) => !entry.released_at).flatMap((entry) => heldRow(entry.thread_id) ?? []));
    const only = rows.length === 1 ? rows[0]! : null;
    const one = only && (coordinators.byChat.has(only.thread_id) ? 'Coordinator moved' : only.swarm ? 'Whole swarm moved' : 'Moved');
    onMoving?.();
    void moveThreads(rows, runs, to, (n) => one || `${plural(n, 'thread')} moved`);
  };
  return (
    <>
      <Menu.Item ref={back} className="ib-pmi ib-zb" label="Move to Inbox" closeOnClick={false} onClick={onBack} data-move-inbox-back="">
        <Icon name="chevL" size={14} />
        Move to Inbox
      </Menu.Item>
      {inboxes?.list.map((inbox) => {
        const here = homes.size === 1 && homes.has(inbox.id);
        return (
          <Menu.Item key={inbox.id} className="ib-pmi ib-ibx-move" label={inbox.name} onClick={() => !here && move(inbox)} aria-current={here || undefined} data-move-inbox={inbox.id}>
            <InboxMark name={inbox.name} colour={inbox.colour} size={16} />
            <span dir="auto">{inbox.name}</span>
            {here && <Icon name="check" size={15} className="ib-pmi-check" />}
          </Menu.Item>
        );
      })}
    </>
  );
}
