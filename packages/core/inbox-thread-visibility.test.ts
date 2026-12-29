import { describe, expect, test } from 'bun:test';
import { filterThreadKinds, type ThreadVisibility } from './inbox-thread-visibility';
import type { InboxListRow, InboxListSection, InboxListGroupId } from './inbox-types';

const row = (thread_id: string, section: InboxListRow['section'], extra: Partial<InboxListRow> = {}): InboxListRow => ({ thread_id, section, resolved_at: null, ...extra } as InboxListRow);
const group = (id: InboxListGroupId, ...threads: InboxListRow[]): InboxListSection => ({ id, label: id, threads });
const ids = (sections: readonly InboxListSection[]) => sections.flatMap((s) => s.threads.map((r) => r.thread_id));
const hidden: ThreadVisibility = { quiet: false, sent: false, snoozed: false, shipping: false, done: false };
const ship_it = { at: '2026-12-25T00:00:00Z', agent: { host: 'claude-code', session: 's' }, instruction_id: 'msg_ship' };
const snoozed = { until: '2026-12-26T00:00:00Z', at: '2026-12-25T00:00:00Z' } as InboxListRow['snoozed'];

describe('Inbox thread kind visibility', () => {
  test('old preferences and all-on preserve the same list; hiding all five leaves new work and questions', () => {
    const list = [group('quiet', row('quiet', 'quiet')), group('new', row('new', 'new')), group('stopped', row('stop', 'stopped')), group('holding', row('hold', 'holding')), group('waiting', row('wait', 'waiting')), group('tagged', row('tagged', 'tagged')), group('sent', row('sent', 'sent')), group('snoozed', row('snoozed', 'new', { snoozed })), group('done', row('done', 'quiet')), group('shipping', row('shipping', 'quiet', { ship_it }))];
    expect(filterThreadKinds(list, {})).toBe(list);
    const filtered = filterThreadKinds(list, hidden);
    expect(ids(filtered)).toEqual(['new', 'stop', 'hold', 'wait', 'tagged']);
    expect(filtered.map(s => s.id)).toEqual(['new', 'stopped', 'holding', 'waiting', 'tagged']);
    expect(ids(list)).toHaveLength(10);
  });
  test('quiet and shipping are independently selectable, both in the Simple band and in the Agents quiet group', () => {
    const quiet = row('quiet', 'quiet');
    const remote = row('remote-ship', 'quiet', { ship_it, machine: 'ibx_remote' });
    for (const list of [[group('quiet', quiet), group('shipping', remote)], [group('quiet', quiet, remote)]]) {
      expect(ids(filterThreadKinds(list, { quiet: false }))).toEqual(['remote-ship']);
      expect(ids(filterThreadKinds(list, { shipping: false }))).toEqual(['quiet']);
    }
  });
  test('a formerly quiet or done thread appears when fresh work lands, even while its old group is held', () => {
    const rowNowWaiting = row('asking', 'waiting');
    const rowNowNew = row('new-work', 'new');
    expect(ids(filterThreadKinds([group('quiet', rowNowWaiting), group('done', rowNowNew)], hidden))).toEqual(['asking', 'new-work']);
  });
  test('a linked checklist waiting on the person stays visible even in a held Quiet or Done band', () => {
    const remote = row('remote-checklist', 'quiet', { machine: 'ibx_remote', steps_waiting: true });
    for (const band of ['quiet', 'done'] as const) {
      expect(ids(filterThreadKinds([group(band, remote)], hidden))).toEqual(['remote-checklist']);
      expect(ids(filterThreadKinds([group(band, { ...remote, steps_waiting: undefined })], hidden))).toEqual([]);
    }
  });
  test('a snoozed unread row can be hidden, and comes back once it returns', () => {
    const sleeping = row('zz', 'waiting', { snoozed });
    expect(ids(filterThreadKinds([group('snoozed', sleeping)], { snoozed: false }))).toEqual([]);
    const awake = { ...sleeping, snoozed: null };
    expect(ids(filterThreadKinds([group('waiting', awake)], { snoozed: false }))).toEqual(['zz']);
  });
});
