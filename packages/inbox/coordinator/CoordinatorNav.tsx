/**
 * The sidebar's entries for coordinators (docs/agent-guides/inbox-coordinator.md): one per coordinator chat, under
 * Inbox, only while the `coordinator` switch is on. Its name, and how many of its threads need the person. A press
 * opens the chat as the coordinator screen (full screen: CoordinatorScreen.tsx).
 */
import { useSyncExternalStore } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { readRoute } from '../app/route';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { openCoordinatorChat } from './CoordinatorScreen';
import { useCoordinators } from './coordinatorStore';
import { useCoordinatorLines } from './useCoordinatorLines';

const subscribeHash = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
  };
};

function Entry({ coordinator, open, wrap }: { coordinator: InboxCoordinator; open: string | null; wrap: (fn: () => void) => () => void }) {
  const lines = useCoordinatorLines(coordinator);
  const waiting = lines.lines.filter((l) => l.place.group === 'needs_you').length;
  const on = open === coordinator.thread_id;
  const go = () => openCoordinatorChat(coordinator.thread_id, () => writeRoute({ page: 'inbox', project: null, thread: coordinator.thread_id }));
  return (
    <button type="button" className={`ib-nav ib-co-nav${on ? ' ib-on' : ''}`} aria-current={on ? 'page' : undefined} onClick={wrap(go)} data-coordinator-nav={coordinator.id}>
      <Icon name="layers" />
      <span className="ib-co-navname" dir="auto">
        {coordinator.name}
      </span>
      {waiting > 0 && <span className="ib-n ib-co-navn">{formatCount(waiting)}</span>}
    </button>
  );
}

export function CoordinatorNav({ wrap = (fn) => fn }: { wrap?: (fn: () => void) => () => void }) {
  const { on, live } = useCoordinators();
  const open = useSyncExternalStore(subscribeHash, () => readRoute().thread ?? null, () => null);
  if (!on || live.length === 0) return null;
  return (
    <>
      {live.map((c) => (
        <Entry key={c.id} coordinator={c} open={open} wrap={wrap} />
      ))}
    </>
  );
}
