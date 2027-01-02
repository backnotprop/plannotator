/** Done on a thread it cannot hold: refused in words before anything is written, never "Moved to Done" on a thread that stays. */
import { expect, test } from 'bun:test';
import { inboxRowInDone, inboxRowMovedToDone, type InboxListRow } from '@plannotator/core/inbox-types';
import { keepMoved } from './archiveLeave';
import { doneRefusal } from './doneWrites';

const AT = '2026-12-09T10:00:00.000Z';
const row = (extra: Partial<InboxListRow>) =>
  ({ thread_id: 'msg_1', section: 'new', unread: true, unseen: 1, resolved_at: null, snoozed: null, sent: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null }, ...extra }) as unknown as InboxListRow;
const reply = (state: string, kind = 'reply') => ({ delivery: { kind, state, reason: 'no_turn', send_now: false, message_id: 'msg_9', at: null, host: 'claude-code', name: null } }) as Partial<InboxListRow>;

test('its agent stopped at a prompt, or a reply that did not reach it: it stays, and says why', () => {
  expect(doneRefusal('msg_1', row({ section: 'stopped' }))).toContain('waits at a prompt');
  const failed = row(reply('undelivered'));
  expect(doneRefusal('msg_1', failed)).toContain('did not reach');
  expect(inboxRowInDone(inboxRowMovedToDone(failed, AT))).toBe(false);
});

test('a question that stops the agent, a reply still on its way and a 👍 that failed all go to Done', () => {
  const stopped = row({ section: 'stopped', questions: { open: 1, picked: 0, stopped: true, holds_up: [], prompt: 'Which port?' } });
  for (const one of [stopped, row(reply('queued')), row(reply('undelivered', 'ack'))]) {
    expect(doneRefusal('msg_1', one)).toBeNull();
    expect(inboxRowInDone(inboxRowMovedToDone(one, AT))).toBe(true);
  }
});

test('a list read while Done is being written: the row stays in Done, and comes back with a message newer than the press', () => {
  const moved = new Map([['msg_1', { done: true, at: AT, last_at: '2026-12-09T09:59:00.000Z' }]]);
  const read = (last_at: string) => [{ id: 'new', label: 'New', threads: [row({ last_at })] }, { id: 'done', label: 'Done', threads: [] }] as unknown as Parameters<typeof keepMoved>[0];
  const inDone = (last_at: string) => keepMoved(read(last_at), moved)!.flatMap((section) => section.threads).map(inboxRowInDone);
  expect(inDone('2026-12-09T09:59:00.000Z')).toEqual([true]);
  const news = keepMoved(read('2026-12-09T10:00:00.500Z'), moved)!;
  expect(news.find((section) => section.id === 'new')!.threads).toMatchObject([{ unread: true, unseen: 1 }]);
});
