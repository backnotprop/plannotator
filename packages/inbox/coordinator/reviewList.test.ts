import { expect, test } from 'bun:test';
import type { InboxLookItem } from '@plannotator/core/inbox-looks';
import { reviewGroups } from './reviewList';

test('only chosen work counts, a held result still waits after viewing, and unseen merges remain discoverable', () => {
  const at = '2026-12-15T21:00:00Z';
  const list = { coordinator: 'co', choice: 'show', why: 'The result changed', at } as const;
  const item = (id: string, change: Partial<InboxLookItem> = {}): InboxLookItem => ({
    id, key: id, title: id, at, state: 'finished', seen_at: null, ships: false, pulls: [], list,
    asked: null, looked: null, line: null, word: null, goal: null, earlier: [], views: [],
    thread: { id, subject: null, thread_name: null, project: { id: 'app', name: 'App' } },
    agent: { host: null, name: null, session: null }, ...change,
  });
  const merged: Partial<InboxLookItem> = { list: null, pulls: [{ ref: '#1', url: '', state: 'merged' }] };
  const groups = reviewGroups([
    item('first'), item('wait', { list: { ...list, holds: true }, ships: true, seen_at: 'yesterday' }),
    item('sent', { state: 'sent_back' }), item('older', { seen_at: undefined }), item('not-chosen', { list: null }),
    item('missed', merged), item('deliberate', { ...merged, list: { ...list, choice: 'leave' } }),
    item('as-picked', { ...merged, state: 'picked' }), item('already-seen', { ...merged, seen_at: 'today' }),
  ]);
  expect(groups.waiting.map(i => i.id)).toEqual(['wait']);
  expect(groups.fresh.map(i => i.id)).toEqual(['first']);
  expect(groups.seen.map(i => i.id)).toEqual(['older']);
  expect(groups.other.map(i => i.id)).toEqual(['missed']);
});
