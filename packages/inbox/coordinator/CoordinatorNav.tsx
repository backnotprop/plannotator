/**
 * The sidebar's entries for coordinators (docs/agent-guides/inbox-coordinator.md): one per coordinator chat, under
 * Inbox, only while the `coordinator` switch is on. Its name (or its chat's thread name), and how many of its threads
 * need the person. A press opens the chat as the coordinator screen (CoordinatorScreen.tsx). Small and loaded with the
 * window: off, it draws nothing and asks for nothing; the entries come from the coordinator's chunk.
 */
import { useSyncExternalStore } from 'react';
import { readRoute } from '../app/route';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { CoordinatorBoundary, CoordinatorNavPart } from './coordinatorLazy';

const subscribeHash = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
  };
};

function Entries({ wrap }: { wrap: (fn: () => void) => () => void }) {
  const { live } = useCoordinators();
  const current = useSyncExternalStore(subscribeHash, () => readRoute().thread ?? null, () => null);
  return (
    <CoordinatorBoundary retry={CoordinatorNavPart.retry}>
      <CoordinatorNavPart.Part live={live} current={current} wrap={wrap} />
    </CoordinatorBoundary>
  );
}

/** Whether this open thread is a coordinator's chat: its screen shows, so its entry is the current one and Inbox is not. Off: never. */
export const useCoordinatorChatOpen = (threadId: string | null | undefined): boolean => coordinatorOfChat(useCoordinators(), threadId) !== null;

export function CoordinatorNav({ wrap = (fn) => fn }: { wrap?: (fn: () => void) => () => void }) {
  const { on, live } = useCoordinators();
  if (!on || live.length === 0) return null;
  return <Entries wrap={wrap} />;
}
