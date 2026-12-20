import { useLayoutEffect, useRef } from 'react';
import type { Route } from '../app/route';
import { useIsCoordinatorChat } from '../coordinator/coordinatorStore';
import { paneCount } from './layoutModel';
import { MAIN_PANE, singlePane } from './model';
import { useActiveHeld, type WindowPanes } from './useRoutePanes';

export const VISIT_PANE = 'visit';

/**
 * Keep the original pane and read when a late coordinator response identifies
 * the open thread. A visit can borrow a second slot only after the chat has
 * landed. Leaving before then cancels the ordinary open, retries included.
 */
export function useCoordinatorPane(routed: WindowPanes, route: Route) {
  const last = useRef<string | null>(null);
  const thread = route.page === 'inbox' ? route.thread : null;
  const current = useIsCoordinatorChat(thread);
  const live = useIsCoordinatorChat(last.current);
  const single = paneCount(routed.layout) < 2 && !route.reviews && !route.card;
  const visiting = single && !current && live && (route.page === 'artifacts' || !!thread);
  const coordinator = visiting ? last.current : single && current ? thread : null;
  const panes = visiting
    ? { active: VISIT_PANE, panes: [{ id: VISIT_PANE, thread }, { id: MAIN_PANE, thread: coordinator }] }
    : coordinator ? singlePane(coordinator) : routed.panes;
  const openHeld = useActiveHeld(panes, routed.allowed || !!coordinator);
  const ready = !!thread && openHeld?.thread.thread_id === thread;
  // A reload on the wall loses React state. Remember only the presentation of
  // this history entry, never a thread read or authority to open a coordinator.
  const returning = single && !!thread && history.state?.ibCoordinator === thread;
  useLayoutEffect(() => {
    last.current = visiting || ready ? coordinator : null;
    if (current && single && ready && !returning) history.replaceState({ ...history.state, ibCoordinator: thread }, '');
  }, [coordinator, current, ready, returning, single, thread, visiting]);
  const windowPanes = coordinator ? { ...routed, panes, coordinator } : routed;
  return { windowPanes, openHeld, chatPage: single && (current || (returning && !ready)) };
}
