/**
 * The sidebar's entries for coordinators (docs/agent-guides/inbox-coordinator.md), only while the `coordinator` switch
 * is on: New coordinator under Inbox while there is none; one coordinator under Inbox, its entry's "+" New coordinator;
 * two or more in a "Coordinators" group above Agents, whose heading's "+" is New coordinator. Each: its face, its name (or
 * its chat's thread name), and how many of its threads need the person. A press opens the chat as the coordinator screen (CoordinatorScreen.tsx). Small and loaded with the
 * window: off, it draws nothing and asks for nothing; the entries come from the coordinator's chunk.
 */
import { useSyncExternalStore } from 'react';
import { readRoute } from '../app/route';
import { Icon } from '../icons';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { NEW_COORDINATOR, openNewCoordinator } from './coordinatorCompose';
import { CoordinatorBoundary, CoordinatorNavPart } from './coordinatorLazy';

const subscribeHash = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
  };
};

function Entries({ wrap, group }: { wrap: (fn: () => void) => () => void; group: boolean }) {
  const { live } = useCoordinators();
  const current = useSyncExternalStore(subscribeHash, () => readRoute().thread ?? null, () => null);
  return (
    <CoordinatorBoundary retry={CoordinatorNavPart.retry}>
      <CoordinatorNavPart.Part live={live} current={current} wrap={wrap} group={group} />
    </CoordinatorBoundary>
  );
}

/** Whether this open thread is a coordinator's chat: its screen shows, so its entry is the current one and Inbox is not. Off: never. */
export const useCoordinatorChatOpen = (threadId: string | null | undefined): boolean => coordinatorOfChat(useCoordinators(), threadId) !== null;

/**
 * `place`: `inbox` (under Inbox) draws the one coordinator there is, or, with none yet, New coordinator in its place
 * (New message set up to start one: coordinatorCompose.tsx); `group` (above Agents) draws the "Coordinators" group
 * once there are two or more. Each draws nothing otherwise, so a coordinator has one entry in one place.
 */
export function CoordinatorNav({ wrap = (fn) => fn, place = 'inbox' }: { wrap?: (fn: () => void) => () => void; place?: 'inbox' | 'group' }) {
  const { on, live } = useCoordinators();
  if (on && live.length === 0 && place === 'inbox') {
    return (
      <button type="button" className="ib-nav" aria-haspopup="dialog" onClick={wrap(openNewCoordinator)} data-coordinator-new="">
        <Icon name="layers" />
        {NEW_COORDINATOR}
      </button>
    );
  }
  if (!on || live.length === 0 || (place === 'inbox' ? live.length > 1 : live.length < 2)) return null;
  return <Entries wrap={wrap} group={place === 'group'} />;
}
