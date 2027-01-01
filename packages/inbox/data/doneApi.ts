/** Done and Not done (server inbox-done-route.ts). `press` names a write for its Undo; `seen_at`: the newest message the list drew. */
import { apiPost } from '../api';
import { bringsBack, bringsBackIf } from '../broughtBack';
import { threadUrl } from '../inboxUrl';
import { notMovedOn } from '../outboxReceipt';

export const postDone = (threadId: string, change: { done: boolean; press: string; seen_at?: string }) =>
  bringsBackIf(!change.done, threadId, apiPost<object>(threadUrl(threadId, '/done'), change).then(notMovedOn));

export const undoDone = (threadId: string, press: string) => bringsBack(threadId, apiPost<object>(threadUrl(threadId, '/done'), { undo: press }));
