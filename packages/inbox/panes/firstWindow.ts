import type { InboxThread } from '@plannotator/core/inbox-types';
import type { Route } from '../app/route';
import { isCoordinatorChat } from '../coordinator/coordinatorStore';

// The first read can leave out a contiguous part of the first middle fold.
// Index zero is always the real root. A regular read always returns everything.
export function firstWindow(thread: InboxThread & { message_window?: { start: number; total: number } }) {
  return thread.message_window;
}

export function plainChat(route: Route | undefined, id: string) {
  return route?.page === 'inbox' && route.thread === id && isCoordinatorChat(id) &&
    !route.reviews && !route.card && !route.file && !route.ref && !route.artifacts && !route.links &&
    !route.msg && !route.guide && !route.guideAt && !route.stack && !route.layer;
}
