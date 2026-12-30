import { expect, test } from 'bun:test';
import { beginReply, queueReply } from './replyQueue';

test('each thread has its own line, and a refused reply releases the next one', async () => {
  const calls: string[] = [];
  const { finish } = beginReply('one', () => calls.push('first'));
  const failed = queueReply('one', async () => {
    calls.push('second');
    throw new Error('refused');
  });
  const last = queueReply('one', async () => { calls.push('third'); });
  await queueReply('other', async () => { calls.push('other'); });
  expect(calls).toEqual(['other']);
  finish();
  await expect(failed).rejects.toThrow('refused');
  await last;
  expect(calls).toEqual(['other', 'first', 'second', 'third']);
});

test('a linked write releases the next reply before the first refresh ends', async () => {
  const calls: string[] = [];
  const first = beginReply('slow link', () => calls.push('refreshed'));
  const second = queueReply('slow link', async () => { calls.push('sent'); });
  await Promise.resolve();
  expect(calls).toEqual([]);
  first.written();
  await second;
  expect(calls).toEqual(['sent']);
  first.finish();
  expect(calls).toEqual(['sent', 'refreshed']);
});
