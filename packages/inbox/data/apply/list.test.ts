import { describe, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxEvent, ListModel } from '../../api';
import { createListReader } from '../../listRead';
import { listCursorOf, takeListRead } from '../queries/list';
import { applyListRecord, withConfirmedRows } from './list';

const row = (id: string, over: Partial<InboxListRow> = {}) => ({ thread_id: id, thread_name: null, resolved_at: null, ...over }) as InboxListRow;
const list = (rows: InboxListRow[], snoozed?: InboxListRow[], cursor = 10): ListModel =>
  ({ serverSession: 's1', cursor, sections: [{ id: 'new', label: 'New', threads: rows }], ...(snoozed ? { snoozed } : {}) }) as unknown as ListModel;
const rootLine = (id: string, seq: number, over: Record<string, unknown> = {}) =>
  ({ seq, kind: 'message', id, first: false, message: { id, thread_id: id, resolved_at: null, thread_name: null, author: { kind: 'agent' }, ...over } }) as unknown as InboxEvent;

test('a late list cannot undo a linked reply, and the next agent message is unread', () => {
  const before = row('a', { machine: 'other', last_at: '10:00', message_count: 1, unread: true, unseen: 1 });
  const sent = row('a', { last_at: '10:01', last_author: 'person', message_count: 2, latest_preview: 'You: OK', unread: false, unseen: 0 });
  const pending = new Map([['a', sent]]);
  const delayed = list([before]);
  const drawn = withConfirmedRows(delayed, pending);
  expect(drawn.sections[0]!.threads[0]).toMatchObject({ machine: 'other', last_at: '10:01', latest_preview: 'You: OK', unread: false });
  expect(delayed.sections[0]!.threads[0]!.unread).toBe(true);
  const arrival = list([{ ...before, last_at: '10:02', message_count: 3, latest_preview: 'Another question' }]);
  expect(withConfirmedRows(arrival, pending)).toBe(arrival);
});

describe('applyListRecord', () => {
  test('a thread archived elsewhere leaves the list, from its section or the snoozed', () => {
    const held = list([row('a'), row('b')], [row('c')]);
    const next = applyListRecord(held, rootLine('a', 11, { resolved_at: '2026-11-11T10:00:00Z' }))!;
    expect(next.sections[0]!.threads.map((r) => r.thread_id)).toEqual(['b']);
    expect(next.cursor).toBe(11);
    const snoozed = applyListRecord(held, rootLine('c', 12, { resolved_at: '2026-11-11T10:00:00Z' }))!;
    expect(snoozed.snoozed!.map((r) => r.thread_id)).toEqual([]);
  });

  test('a thread whose only message was taken back leaves the list, the snoozed and the pins at once', () => {
    const held = { ...list([row('a'), row('b')], [row('a')]), pins: [row('a')] } as ListModel;
    const next = applyListRecord(held, rootLine('a', 11, { author: { kind: 'person' }, taken_back_at: '2026-11-14T10:00:00Z' }))!;
    expect(next.sections[0]!.threads.map((r) => r.thread_id)).toEqual(['b']);
    expect(next.snoozed).toEqual([]);
    expect(next.pins).toEqual([]);
    expect(next.cursor).toBe(11);
  });

  test('a later line of a thread back after an archive (the same archive time) moves nothing', () => {
    const held = list([row('a', { resolved_at: '2026-11-10T09:00:00Z' })]);
    expect(applyListRecord(held, rootLine('a', 11, { resolved_at: '2026-11-10T09:00:00Z' }))).toBeNull();
  });

  test('a rename shows on the row; the same name changes nothing', () => {
    const held = list([row('a'), row('b')]);
    const next = applyListRecord(held, rootLine('a', 11, { thread_name: 'Billing' }))!;
    expect(next.sections[0]!.threads[0]!.thread_name).toBe('Billing');
    expect(next.sections[0]!.threads[1]).toBe(held.sections[0]!.threads[1]);
    expect(applyListRecord(held, rootLine('a', 11))).toBeNull();
  });

  test('a rename shows on the pinned row with the list row, and on a pinned thread the filter leaves out', () => {
    const held = { ...list([row('a')]), pins: [row('a'), row('p')] } as ListModel;
    const next = applyListRecord(held, rootLine('a', 11, { thread_name: 'Billing' }))!;
    expect(next.sections[0]!.threads[0]!.thread_name).toBe('Billing');
    expect(next.pins!.map((r) => r.thread_name)).toEqual(['Billing', null]);
    const away = applyListRecord(held, rootLine('p', 12, { thread_name: 'Away' }))!;
    expect(away.pins![1]!.thread_name).toBe('Away');
  });

  test("what the list cannot take in place waits for the read: a new message, a reply's line, a replay, a thread not listed", () => {
    const held = list([row('a')]);
    expect(applyListRecord(held, { ...rootLine('a', 11, { resolved_at: 'x' }), first: true } as InboxEvent)).toBeNull();
    expect(applyListRecord(held, { seq: 11, kind: 'message', id: 'm2', first: false, message: { id: 'm2', thread_id: 'a', resolved_at: 'x' } } as unknown as InboxEvent)).toBeNull();
    expect(applyListRecord(held, rootLine('a', 10, { resolved_at: 'x' }))).toBeNull();
    expect(applyListRecord(held, rootLine('z', 11, { resolved_at: 'x' }))).toBeNull();
  });

  test('a list read that left before the archive is the older one: the row does not come back', () => {
    const held = applyListRecord(list([row('a'), row('b')]), rootLine('a', 11, { resolved_at: 'x' }))!;
    const slow = list([row('a'), row('b')], undefined, 10);
    expect(takeListRead(held, slow, { session: 's1', cursor: 10 }, { firstDone: true, adopt: false, settings: false })).toBe('older');
    const after = list([row('b')], undefined, 11);
    expect(takeListRead(held, after, { session: 's1', cursor: 10 }, { firstDone: true, adopt: false, settings: false })).not.toBe('older');
  });

  test('two reads at one cursor (a pin, a tag, a deletion moves none): the one that started first is the older, whichever lands last', async () => {
    const answers: ((list: ListModel) => void)[] = [];
    const reader = createListReader<ListModel>(() => new Promise((answer) => answers.push(answer)));
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const slow = reader.read();
    await tick();
    const fast = reader.read();
    await tick();
    answers[1]!({ ...list([row('a')]), pins: [row('a')] } as ListModel);
    const pinned = await fast;
    answers[0]!(list([row('a')]));
    const late = await slow;
    const options = { firstDone: true, adopt: false, settings: false };
    expect(takeListRead(pinned, late, { session: 's1', cursor: 10 }, options)).toBe('older');
    // The list held was changed in place since (an archive's record): which read it came from is kept beside its cursor.
    const changed = { ...pinned };
    expect(takeListRead(changed, late, listCursorOf(pinned), options)).toBe('older');
    // In the order they started, the later one is taken; so is a late one that knows a newer record.
    expect(takeListRead(late, pinned, listCursorOf(late), options)).toBe('new');
    late.cursor = 11;
    expect(takeListRead(pinned, late, { session: 's1', cursor: 10 }, options)).toBe('new');
  });

  test('a refresh the person asked for that lands older than an archive record is read again, never thrown away', () => {
    const held = applyListRecord(list([row('a'), row('b')]), rootLine('a', 11, { resolved_at: 'x' }))!;
    const slow = list([row('a'), row('b')], undefined, 10);
    expect(takeListRead(held, slow, { session: 's1', cursor: 10 }, { firstDone: true, adopt: true, settings: false })).toBe('again');
    expect(takeListRead(held, slow, { session: 's1', cursor: 10 }, { firstDone: true, adopt: true, settings: false, again: true })).toBe('older');
  });
});
