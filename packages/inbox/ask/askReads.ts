/**
 * One read of a thread's Ask (`GET /api/inbox/threads/:id/ask`) for everything on the page that wants it now.
 *
 * Two parts of a window read the same thread's Ask on each `onAskChange` (askEvents.ts): the Ask window
 * (useInboxAsk) and the review's Ask on selected lines (useCanAsk). Each asked on its own, so one event made a
 * GET each of the same answer. Here, every call
 * made before the read leaves (the same task: one event's listeners, one commit's effects) shares it.
 *
 * A read never waits for another: a call after the read left (a later event, while it is on its way or not)
 * sends its own at once, so it sees any change that came meanwhile, as each reader's own read did before.
 */
import { inboxApi, InboxApiError, type InboxAskModel } from '../api';

export function createAskReader(read: (threadId: string) => Promise<InboxAskModel>): (threadId: string) => Promise<InboxAskModel> {
  /** Each thread's read that has not left yet. */
  const next = new Map<string, Promise<InboxAskModel>>();
  return (threadId) => {
    const waiting = next.get(threadId);
    if (waiting) return waiting;
    // Leaves a microtask later, after the calls of this task.
    const leaving = Promise.resolve().then(() => {
      next.delete(threadId);
      return read(threadId);
    });
    next.set(threadId, leaving);
    return leaving;
  };
}

export const ASK_AGAIN_MS = 1_000;

/**
 * The page's one reader: tests that replace `inboxApi.askRead` still reach it. A read that failed is made once more:
 * the server told this change once and tells no other for it. Not one the server refused.
 */
export const readAsk = createAskReader((threadId) =>
  inboxApi.askRead(threadId).catch(async (cause) => {
    if (cause instanceof InboxApiError && (cause.code === 'machine_offline' || cause.status < 500)) throw cause;
    await new Promise((done) => setTimeout(done, ASK_AGAIN_MS));
    return inboxApi.askRead(threadId);
  }),
);
