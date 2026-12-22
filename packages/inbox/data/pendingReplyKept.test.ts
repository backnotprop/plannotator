/** A reply on its way outlives the threads' five minutes in memory: it may wait a night for a computer that is asleep. */
import { afterEach, expect, jest, test } from 'bun:test';
import { createInboxQueryClient, THREAD_KEEP_MS } from './client';
import { inboxKeys } from './keys';

afterEach(() => {
  jest.useRealTimers();
});

test('a pending reply is still there long after its thread was dropped from memory', () => {
  jest.useFakeTimers();
  const client = createInboxQueryClient();
  client.setQueryData(inboxKeys.thread('thr_1'), { id: 'thr_1' });
  client.setQueryData(inboxKeys.sendDraw('thr_1'), [{ key: 'k' }]);
  jest.advanceTimersByTime(THREAD_KEEP_MS * 3);
  expect(client.getQueryData(inboxKeys.thread('thr_1'))).toBeUndefined();
  expect(client.getQueryData(inboxKeys.sendDraw('thr_1'))).toEqual([{ key: 'k' }]);
  client.clear();
});
