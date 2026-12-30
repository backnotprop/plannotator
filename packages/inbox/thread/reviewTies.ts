import type { InboxThread } from '@plannotator/core/inbox-types';

const untied = new WeakMap<InboxThread, InboxThread>();

/**
 * The thread as Code review's switch shows it. A read always says what ties a thread to a review, so a flip needs no
 * read; off, none of it draws. `undefined` (the settings are not in yet) draws it as read. One object per read, on or off.
 */
export function withReviewTies(thread: InboxThread, codeReview: boolean | undefined): InboxThread {
  if (codeReview !== false || (!thread.pull_keys && !thread.review_started)) return thread;
  const kept = untied.get(thread);
  if (kept) return kept;
  const { pull_keys: _keys, review_started: _started, ...rest } = thread;
  untied.set(thread, rest);
  return rest;
}
