/**
 * New message's Ship it (core inbox-ship-it.ts): a chip beside the thread's name, drawn as the Board chip is. On, the
 * Send carries `ship_it`: the agent reads the instruction after the person's words, and the thread starts shipping
 * (reminded until it ships, then archived). Off for each new message: it is a choice per thread, never remembered; a
 * draft keeps it (`kept`, its `draft` part) and sends with it.
 */
import { useState, type ReactElement } from 'react';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';

export function useShipItCompose(offered: boolean, kept = false): { chip: ReactElement | null; send: { ship_it?: true }; draft: { ship_it?: true } } {
  const [on, setOn] = useState(kept);
  const chip = offered ? (
    <Tip content={on ? 'The agent ships it, reminded until it does; then the thread is archived' : 'Approve now: the agent ships it without you'}>
      <button type="button" className="ib-cp-board" aria-pressed={on} data-compose-ship-it="" onClick={() => setOn(!on)}>
        <span className="ib-cp-board-box" aria-hidden="true">
          {on && <Icon name="check" size={11} />}
        </span>
        Ship it
      </button>
    </Tip>
  ) : null;
  // Hidden (a pressed Coordinator, a review box), it neither sends nor stays in the draft.
  const ticked = offered && on ? { ship_it: true as const } : {};
  return { chip, send: ticked, draft: ticked };
}
