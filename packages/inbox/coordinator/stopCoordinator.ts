/**
 * Stop coordinator (docs/agent-guides/inbox-coordinator.md, "The person stops it"): the one action behind its page's
 * "Stop being a coordinator", the chat's "…" item and its sidebar entry's "…" item. `POST …/coordinators/:id/end`
 * once; no confirmation and no undo, as the page's button never had one. Small and loaded with the window: the chat's
 * "…" menu draws before the coordinator's chunk may be in.
 */
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorWrites } from './coordinatorStore';
import { closeCoordinatorPage, focusChatMore } from './coordinatorPageOpen';

export const STOP_COORDINATOR = 'Stop coordinator';

/**
 * Ends it. Its page closes; focus goes to the chat's "…" (the page's own after-state). From the sidebar (`sidebar`),
 * where its entry has gone, focus stays in the sidebar: on the entry now in its place (another coordinator's, or New
 * coordinator); nothing navigates. A refusal changes nothing, as the page's button.
 */
export function stopCoordinator(coordinator: InboxCoordinator, from: 'chat' | 'sidebar' = 'chat'): Promise<void> {
  const chat = coordinator.thread_id;
  return coordinatorWrites
    .end(coordinator.id)
    .then(() => {
      closeCoordinatorPage(chat);
      if (from === 'chat') return focusChatMore(chat);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-coordinator-nav], button.ib-nav[data-coordinator-new]')?.focus());
    })
    .catch(() => {});
}
