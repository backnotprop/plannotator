/**
 * Mark unread on a thread marked read whose Inbox is an older linked computer (no `unread-ends-read`): two writes, the
 * end of the Mark read (`/unread`) then the look (`/mark-unread`). With that computer asleep the first is held; the
 * second must still go into the outbox behind it, so both apply there in order when it wakes, never the end of the read
 * alone. A refused first write sends nothing more.
 */
import { afterEach, expect, test } from 'bun:test';
import { InboxApiError, InboxHeldError, inboxApi } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { markUnreadWrite } from './undoMarkUnread';

const OLD = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZZ';
const THREAD = 'msg_old_thread';
const real = { markRead: inboxApi.markRead, markUnread: inboxApi.markUnread };
afterEach(() => {
  Object.assign(inboxApi, real);
  resetMachineRoutes();
});

const held = () => new InboxHeldError({ id: 'out_1', state: 'queued' } as never, { name: 'Mac mini', state: 'asleep' } as never);
const answer = { thread: { thread_id: THREAD } as never, wrote: true, through_seq: 7 };

/** The two writes as that computer's outbox takes them, in the order they were made. */
function stub(first: () => unknown, second: () => unknown): string[] {
  rememberMachine([THREAD], OLD);
  const calls: string[] = [];
  inboxApi.markRead = (async (_id: string, read: boolean) => {
    calls.push(read ? 'read' : 'unread');
    return first();
  }) as typeof inboxApi.markRead;
  inboxApi.markUnread = (async () => {
    calls.push('mark-unread');
    return second();
  }) as typeof inboxApi.markUnread;
  return calls;
}

test('that computer asleep: both writes are queued, in order, and the window is told the write is held', async () => {
  const calls = stub(
    () => {
      throw held();
    },
    () => {
      throw held();
    },
  );
  await expect(markUnreadWrite(THREAD, true)).rejects.toBeInstanceOf(InboxHeldError);
  expect(calls).toEqual(['unread', 'mark-unread']);
});

test('the first write refused: the look is never sent, so nothing applies', async () => {
  const calls = stub(
    () => {
      throw new InboxApiError(409, 'thread_resolved', 'This thread is archived; unarchive it first.');
    },
    () => answer,
  );
  await expect(markUnreadWrite(THREAD, true)).rejects.toBeInstanceOf(InboxApiError);
  expect(calls).toEqual(['unread']);
});

test('both delivered: one Mark unread that wrote', async () => {
  const calls = stub(() => ({ thread: answer.thread }), () => ({ ...answer, wrote: false }));
  expect(await markUnreadWrite(THREAD, true)).toMatchObject({ wrote: true, through_seq: 7 });
  expect(calls).toEqual(['unread', 'mark-unread']);
});
