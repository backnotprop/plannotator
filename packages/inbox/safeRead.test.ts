/**
 * Mark read in the Conversations list never closes a question: a thread that needs attention only has its look moved,
 * every other thread is marked read as everywhere else.
 */
import { beforeEach, expect, mock, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const seen: string[] = [];
mock.module('./api', () => ({ inboxApi: { seen: async (id: string) => void seen.push(id) } }));
const { readRow, readRows } = await import('./data/safeRead');

const row = (id: string, over: Record<string, unknown> = {}) =>
  ({ thread_id: id, unread: true, answered_not_sent: false, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null }, ...over }) as unknown as InboxListRow;
const asking = { questions: { open: 2, picked: 0, stopped: false, holds_up: [], prompt: null } };

beforeEach(() => {
  seen.length = 0;
});

test('a row that needs attention only has its look moved: Mark read is not called, no question is closed', () => {
  const marked: string[] = [];
  expect(readRow(row('a', asking), (r) => void marked.push(r.thread_id))).toBeUndefined();
  expect(marked).toEqual([]);
  expect(seen).toEqual(['a']);
});

test('a row with nothing waiting is marked read as everywhere else', () => {
  const marked: string[] = [];
  readRow(row('b'), (r) => void marked.push(r.thread_id));
  expect(marked).toEqual(['b']);
  expect(seen).toEqual([]);
});

test('many rows: the waiting ones only look, the rest are marked read together; a read waiting row is left alone', () => {
  const marked: string[][] = [];
  readRows([row('a', asking), row('b'), row('c', { unread: false, ...asking }), row('d')], (rows) => void marked.push(rows.map((r) => r.thread_id)));
  expect(marked).toEqual([['b', 'd']]);
  expect(seen).toEqual(['a']);
});

test('only waiting rows: nothing is marked read', () => {
  const marked: string[][] = [];
  expect(readRows([row('a', asking)], (rows) => void marked.push(rows.map((r) => r.thread_id)))).toBeUndefined();
  expect(marked).toEqual([]);
});
