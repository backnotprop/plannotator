/**
 * A thread's Rename… (its ⋯ menu, its row's menu): `POST /api/inbox/threads/:id/name`, `{ name }`, on the thread's
 * own machine (a linked one through its door and the outbox, mark `thread-name`). The root is written again with the
 * name; the list, the bar and every other window follow from the stream.
 */
import { apiPost } from '../../api';
import { hasMachineMark, inboxUrl, machineOf } from '../../inboxUrl';

export function postThreadName(threadId: string, name: string): Promise<{ thread_id: string; thread_name: string }> {
  return apiPost(inboxUrl(`/threads/${encodeURIComponent(threadId)}/name`, undefined, machineOf(threadId)), { name });
}

/** Whether the thread's machine takes Rename… (this Inbox always; a linked one once its list says `thread-name`). */
export function canRenameThread(threadId: string): boolean {
  return hasMachineMark(machineOf(threadId), 'thread-name');
}
