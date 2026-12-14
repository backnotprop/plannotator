import { useEffect, useState } from 'react';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinator, InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { ASK_STATES } from '../../shared/inbox/coordinator-asks';
import { Icon } from '../icons';
import { passedUpOf, usePassedUpStates } from './passedUpItems';

const labels = { 'in-progress': 'In progress', open: 'Open', complete: 'Complete' };
const icons = { 'in-progress': 'doing', open: 'todo', complete: 'done' } as const;

interface Props {
  coordinator: InboxCoordinator;
  /** `card`: a passed-up item's id, brought into view after its message (null: under no message of the chat). */
  onJump: (message: string | null, card?: string) => void;
}

interface Row {
  id: string;
  state: InboxCoordinatorAsk['state'];
  name: string;
  title: string;
  jump: () => void;
  ask: string | null;
  passedUp: string | null;
}

/**
 * Group by state, keeping log order within each group. These are links to chat, never task toggles. A question or plan
 * passed up to the person is listed after the asks of its state: open while it waits on them, complete once answered.
 */
export function CoordinatorAsks({ coordinator, onJump }: Props) {
  const passed = usePassedUpStates(passedUpOf(coordinator));
  const [selected, select] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  const rows: Row[] = [
    ...(coordinator.asks ?? []).map((ask) => ({ id: `ask:${ask.key}`, state: ask.state, name: ask.name, title: `Go to your message · ${ask.name}`, jump: () => onJump(ask.message_id), ask: ask.key, passedUp: null })),
    ...passed.flatMap(({ item, state }) =>
      state === 'waiting' || state === 'answered'
        ? [{ id: `passed:${item.id}`, state: state === 'waiting' ? ('open' as const) : ('complete' as const), name: item.prompt, title: `Go to the ${item.kind} · ${item.prompt}`, jump: () => onJump(item.from, item.id), ask: null, passedUp: item.id }]
        : [],
    ),
  ];
  if (rows.length === 0) return null;
  return (
    <section className="ib-co-asks" aria-label="Asks">
      <h3>Asks <span className="ib-co-n">{rows.length}</span></h3>
      {ASK_STATES.flatMap((state) => rows.filter((row) => row.state === state).map((row) => (
        <button type="button" key={row.id} data-co-ask={row.ask ?? undefined} data-co-ask-passed-up={row.passedUp ?? undefined} data-state={state}
          data-selected={selected === row.id || undefined}
          title={row.title}
          onClick={() => { select(row.id); row.jump(); }}>
          <StepIcon status={icons[state]} />
          <span dir="auto">{row.name}</span>
          <span className="ib-co-ask-status">{labels[state]}</span>
          <Icon name="arrowUpRight" size={13} />
        </button>
      )))}
    </section>
  );
}
