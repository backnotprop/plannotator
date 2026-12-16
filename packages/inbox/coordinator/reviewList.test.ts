import { expect, test } from 'bun:test';
import type { InboxLookItem } from '@plannotator/core/inbox-looks';
import { reviewGroups } from './reviewList';

test('only chosen work counts, a held result still waits after viewing, and unseen merges remain discoverable', () => {
  const item = (id: string, change: object = {}) => ({
    id, state: 'finished', seen_at: null, ships: false, pulls: [], list: { choice: 'show' }, ...change,
  }) as InboxLookItem;
  const merged = { list: null, pulls: [{ state: 'merged' }] };
  const groups = reviewGroups([
    item('first'), item('wait', { list: { choice: 'show', holds: true }, ships: true, seen_at: 'yesterday' }),
    item('sent', { state: 'sent_back' }), item('older', { seen_at: undefined }), item('not-chosen', { list: null }),
    item('missed', merged), item('deliberate', { ...merged, list: { choice: 'leave' } }),
    item('as-picked', { ...merged, state: 'picked' }), item('already-seen', { ...merged, seen_at: 'today' }),
  ]);
  expect(groups.waiting.map(i => i.id)).toEqual(['wait']);
  expect(groups.fresh.map(i => i.id)).toEqual(['first']);
  expect(groups.seen.map(i => i.id)).toEqual(['older']);
  expect(groups.other.map(i => i.id)).toEqual(['missed']);
});
