import { useLayoutEffect, useRef } from 'react';
import type { Route } from '../app/route';
import { useIsCoordinatorChat } from '../coordinator/coordinatorStore';
import { paneCount } from './layoutModel';
import type { WindowPanes } from './useRoutePanes';

export const CHAT_PANE = 'coordinator';

/**
 * A coordinator takes the whole workspace. Keep just that pane while visiting Artifacts
 * or another thread. Giving it a stable id in the read set keeps its open, look and
 * stream invalidations together, without putting it in the person's saved split layout.
 */
export function useCoordinatorPane(windowPanes: WindowPanes, route: Route): WindowPanes {
  const last = useRef<string | null>(null);
  const thread = route.page === 'inbox' ? route.thread : null;
  const current = useIsCoordinatorChat(thread);
  const live = useIsCoordinatorChat(last.current);
  const away = route.page === 'artifacts' || !!thread;
  const chat = paneCount(windowPanes.layout) > 1 || route.reviews || route.card ? null
    : current ? thread : away && live ? last.current : null;
  useLayoutEffect(() => { last.current = chat; }, [chat]);
  if (!chat) return windowPanes;
  const pane = { id: CHAT_PANE, thread: chat };
  const { panes } = windowPanes;
  return {
    ...windowPanes, coordinator: chat,
    panes: current ? { active: CHAT_PANE, panes: [pane] } : { ...panes, panes: [...panes.panes, pane] },
  };
}
