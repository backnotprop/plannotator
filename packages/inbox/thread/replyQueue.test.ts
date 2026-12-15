import { beforeEach, expect, test } from 'bun:test';
import { clearReplyQueuesForTests, onReplyQueueChange, queueReply, releaseReplyQueue, replyQueueOf, replySendEnded, startNextReply, takeOutReply, type QueuedReply } from './replyQueue';

const T = 'msg_thread';
const reply = (key: string, more: Partial<QueuedReply> = {}): QueuedReply => ({ key, words: `Message ${key}`, quote: null, uploads: [], ...more });
/** Sends what may go now, one after the other, as Send does; `refuse` names the one that does not go. */
const run = (refuse?: string): string[] => {
  const sent: string[] = [];
  for (let next = startNextReply(T); next; next = startNextReply(T)) {
    if (next.key !== refuse) sent.push(next.key);
    replySendEnded(T, next.key !== refuse);
  }
  return sent;
};
beforeEach(clearReplyQueuesForTests);

test('five in a row go in the order written, each with its own quote', () => {
  for (const key of ['1', '2', '3', '4', '5']) queueReply(T, reply(key, { quote: key === '3' ? { of: 'msg_a' } : null }));
  expect(replyQueueOf(T).waiting.map((r) => r.quote?.of ?? null)).toEqual([null, null, 'msg_a', null, null]);
  expect(run()).toEqual(['1', '2', '3', '4', '5']);
});

test('only one is going at a time, and a second press of the same reply adds nothing', () => {
  queueReply(T, reply('1'));
  queueReply(T, reply('1'));
  queueReply(T, reply('2'));
  expect(startNextReply(T)?.key).toBe('1');
  queueReply(T, reply('1'));
  expect([startNextReply(T), replyQueueOf(T).waiting.map((r) => r.key)]).toEqual([null, ['2']]);
});

test('one that does not go holds every later one, until it is sent or thrown away', () => {
  for (const key of ['1', '2', '3']) queueReply(T, reply(key));
  expect(run('1')).toEqual([]);
  expect([startNextReply(T), replyQueueOf(T).waiting.map((r) => r.key), replyQueueOf(T).held]).toEqual([null, ['2', '3'], true]);
  // Written meanwhile: still behind them.
  queueReply(T, reply('4'));
  // Sent again from the box, and it went.
  replySendEnded(T, true);
  expect(run()).toEqual(['2', '3', '4']);

  for (const key of ['5', '6']) queueReply(T, reply(key));
  run('5');
  releaseReplyQueue(T);
  expect(run()).toEqual(['6']);
});

test('a waiting reply taken out never goes, and the others keep their order; one already going cannot be taken out', () => {
  for (const key of ['1', '2', '3']) queueReply(T, reply(key));
  startNextReply(T);
  expect([takeOutReply(T, '1'), takeOutReply(T, '2')?.key]).toEqual([null, '2']);
  replySendEnded(T, true);
  expect(run()).toEqual(['3']);
});

test("another thread's line moves on its own, and the end of a Send with none waiting leaves nothing behind", () => {
  queueReply(T, reply('1'));
  let changes = 0;
  const stop = onReplyQueueChange(() => (changes += 1));
  replySendEnded('msg_other', false);
  expect([changes, replyQueueOf('msg_other').held, replyQueueOf(T).waiting.length]).toEqual([0, false, 1]);
  stop();
});
