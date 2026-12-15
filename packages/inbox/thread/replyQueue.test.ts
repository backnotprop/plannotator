import { expect, test } from 'bun:test';
import { beginReply, queueReply } from './replyQueue';

test('each thread has its own line, and a refused reply releases the next one', async () => {
  const calls: string[] = [];
  const finish = beginReply('one', () => calls.push('first'));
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
