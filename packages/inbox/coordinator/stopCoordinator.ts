/**
 * Stop coordinator (docs/agent-guides/inbox-coordinator.md, "The person stops it"): the one action behind its page's
 * button, the chat's "…" item and its sidebar entry's "…" item, all three named "Stop coordinator".
 * `POST …/coordinators/:id/end` once; no confirmation and no undo, as the page's button never had one. Small and loaded
 * with the window: the chat's "…" menu draws before the coordinator's chunk may be in.
 */
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorWrites } from './coordinatorStore';
import { closeCoordinatorPage, focusChatMore } from './coordinatorPageOpen';

export const STOP_COORDINATOR = 'Stop coordinator';

/** Coordinators whose end request is on its way: a second press meanwhile sends nothing. */
const ending = new Set<string>();

/** Focus has gone nowhere: on the page itself, or on an element that is no longer drawn (the stopped entry's "…"). */
export const focusLost = (): boolean => {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
};

/** The sidebar entries beside this coordinator's, as drawn now: the one after it, the one before it. */
function neighbours(id: string): (string | null)[] {
  const ids = [...document.querySelectorAll<HTMLElement>('[data-coordinator-nav]')].map((el) => el.getAttribute('data-coordinator-nav'));
  const at = ids.indexOf(id);
  return at < 0 ? [] : [ids[at + 1] ?? null, ids[at - 1] ?? null];
}

/**
 * Ends it. Its page closes; focus goes to the chat's "…" (the page's own after-state). From the sidebar (`sidebar`),
 * where its entry has gone, focus stays in the sidebar on the entry now in its place: the next coordinator's, else the
 * one before, else New coordinator; nothing navigates. Either way only when focus was lost meanwhile: where the person
 * has moved it (the reply box, while the request was on its way) it stays. A refusal changes nothing, as the page's
 * button.
 */
export function stopCoordinator(coordinator: InboxCoordinator, from: 'chat' | 'sidebar' = 'chat'): Promise<void> {
  if (ending.has(coordinator.id)) return Promise.resolve();
  ending.add(coordinator.id);
  const chat = coordinator.thread_id;
  const near = from === 'sidebar' ? neighbours(coordinator.id) : [];
  return coordinatorWrites
    .end(coordinator.id)
    .then(() => {
      closeCoordinatorPage(chat);
      if (from === 'chat') return focusChatMore(chat, focusLost);
      requestAnimationFrame(() => {
        if (!focusLost()) return;
        const place = near.map((id) => id && document.querySelector<HTMLElement>(`[data-coordinator-nav="${CSS.escape(id)}"]`)).find(Boolean);
        (place || document.querySelector<HTMLElement>('button.ib-nav[data-coordinator-new], [data-coordinator-nav]'))?.focus();
      });
    })
    .catch(() => {})
    .finally(() => ending.delete(coordinator.id));
}
