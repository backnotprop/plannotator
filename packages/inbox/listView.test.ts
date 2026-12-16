/**
 * The List view's rows (listView.ts `flatRows`) and the remembered choice.
 *
 * What this catches: List hiding a thread the grouped view shows (Quiet, Sent) or showing a snoozed one outside its
 * band; List not newest first; a row that moves in List while the groups hold it still (its time changed in place:
 * the person's Send in the open thread, Mark read's note, an agent's message held behind "N new"); a sort that never
 * comes (Show, a close) or that moves the open thread beside a refresh; and a choice that is not remembered, or that
 * leaves a cookie behind for Grouped.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection, InboxListGroupId } from '@plannotator/core/inbox-types';
import { resetStorageBackend, setStorageBackend } from '@plannotator/ui/utils/storage';
import { listGroups, refreshHeldRows, settleOwn } from './held';
import { chosenListView, flatRows, LIST_VIEW_COOKIE, readListView, resetListViewForTests, setListStart, shippingPile, writeListView, type ListPlaces } from './listView';
import { countWords } from './components/rowParts';
import { doneBandWords } from './components/DoneEnd';

function row(id: string, last_at: string, section: InboxListRow['section'], extra: Partial<InboxListRow> = {}): InboxListRow {
  return { thread_id: id, project: { id: 'prj_a', name: 'a' }, last_at, last_agent_at: last_at, last_author: 'agent', sent: null, section, ...extra } as InboxListRow;
}

const T = (minute: number) => `2026-11-05T10:${String(minute).padStart(2, '0')}:00Z`;

function groups(byGroup: Partial<Record<InboxListGroupId, InboxListRow[]>>): InboxListSection[] {
  const ids: InboxListGroupId[] = ['stopped', 'holding', 'waiting', 'new', 'sent', 'quiet', 'snoozed'];
  return ids.map((id) => ({ id, label: id, threads: byGroup[id] ?? [] })) as InboxListSection[];
}

const ids = (rows: { row: InboxListRow }[]) => rows.map(({ row }) => row.thread_id);

const LIST = groups({
  stopped: [row('stop', T(1), 'stopped')],
  waiting: [row('wait', T(9), 'waiting')],
  new: [row('new2', T(8), 'new'), row('new1', T(3), 'new')],
  sent: [row('sent', T(7), 'sent', { last_author: 'person' })],
  quiet: [row('q2', T(6), 'quiet'), row('q1', T(2), 'quiet')],
  snoozed: [row('zz', T(5), 'new', { snoozed: { until: '2026-11-06T09:00:00Z', at: T(4) } } as Partial<InboxListRow>)],
});

describe('flatRows', () => {
  test('every thread the groups show, Quiet and Sent included, once each and newest first; the snoozed stay in their band', () => {
    const { rows } = flatRows(LIST, null, { epoch: 0, keep: null });
    expect(ids(rows)).toEqual(['wait', 'new2', 'sent', 'q2', 'new1', 'q1', 'stop']);
    const grouped = LIST.filter((s) => s.id !== 'snoozed').flatMap((s) => s.threads.map((r) => r.thread_id));
    expect([...ids(rows)].sort()).toEqual([...grouped].sort());
    // Each row keeps the group it is drawn in: its actions (Mark read, the row menu) read that.
    expect(rows.find(({ row }) => row.thread_id === 'q2')!.drawn).toBe('quiet');
  });

  test('a time changed in place moves nothing until the list is sorted whole; then it sorts', () => {
    const first = flatRows(LIST, null, { epoch: 1, keep: null });
    // The person replies in the open "q1" (its row shows its state in place, Mark read's note does the same).
    const inPlace = LIST.map((s) => ({ ...s, threads: s.threads.map((r) => (r.thread_id === 'q1' ? { ...r, last_at: T(30) } : r)) }));
    const held = flatRows(inPlace, first.places, { epoch: 1, keep: null });
    expect(ids(held.rows)).toEqual(ids(first.rows));
    // Show, a close, a refresh: the list is sorted whole.
    expect(ids(flatRows(inPlace, held.places, { epoch: 2, keep: null }).rows)[0]).toBe('q1');
  });

  test('agent news held behind "N new" moves no row in List either', () => {
    const shown = listGroups({ sections: LIST.filter((s) => s.id !== 'snoozed'), snoozed: [] });
    const first = flatRows(shown, null, { epoch: 1, keep: null });
    // An agent writes again in the oldest row and starts a new thread: the held list keeps both out.
    const latest = listGroups({
      sections: groups({ ...Object.fromEntries(shown.map((s) => [s.id, s.threads])), new: [row('fresh', T(40), 'new'), row('stop', T(41), 'new'), ...shown.find((s) => s.id === 'new')!.threads] }).filter((s) => s.id !== 'snoozed'),
      snoozed: [],
    });
    const heldList = refreshHeldRows(shown, latest);
    expect(ids(flatRows(heldList, first.places, { epoch: 1, keep: null }).rows)).toEqual(ids(first.rows));
  });

  test('beside a refresh the open thread keeps its place; the rest sort', () => {
    const first = flatRows(LIST, null, { epoch: 1, keep: null });
    const bumped = LIST.map((s) => ({ ...s, threads: s.threads.map((r) => (r.thread_id === 'q1' || r.thread_id === 'stop' ? { ...r, last_at: T(30) } : r)) }));
    const after = ids(flatRows(bumped, first.places, { epoch: 2, keep: 'q1' }).rows);
    expect(after[0]).toBe('stop');
    expect(after.at(-1)).toBe('q1');
  });

  test('a row that settles into another group alone takes its place by its time; the others hold', () => {
    const shown = LIST.filter((s) => s.id !== 'snoozed');
    const first = flatRows(shown, null, { epoch: 1, keep: null });
    // "new1" got the person's Send in place (held), then "q1" alone moves to New with a newer time.
    const moved = shown.map((s) => ({
      ...s,
      threads:
        s.id === 'quiet'
          ? s.threads.filter((r) => r.thread_id !== 'q1')
          : s.id === 'new'
            ? [row('q1', T(50), 'new'), ...s.threads.map((r) => (r.thread_id === 'new1' ? { ...r, last_at: T(45) } : r))]
            : s.threads,
    }));
    const after = ids(flatRows(moved, first.places, { epoch: 1, keep: null }).rows);
    expect(after[0]).toBe('q1');
    expect(after.slice(1)).toEqual(ids(first.rows).filter((id) => id !== 'q1'));
  });

  test('a close settles List as it settles the groups: newest first again', () => {
    const shown = LIST.filter((s) => s.id !== 'snoozed');
    const first = flatRows(shown, null, { epoch: 1, keep: null });
    const latest = shown.map((s) => ({ ...s, threads: s.threads.map((r) => (r.thread_id === 'new1' ? { ...r, last_at: T(55), last_author: 'person' as const, sent: { at: T(55), checked_at: null } } : r)) }));
    const settled = settleOwn(shown, latest);
    const places: ListPlaces = first.places;
    expect(ids(flatRows(settled, places, { epoch: 2, keep: null }).rows)[0]).toBe('new1');
  });
});

describe('Ship it in List', () => {
  const SHIP = { at: T(0), agent: { host: 'claude-code', session: 'ses_a' }, instruction_id: 'ship', stuck: null, shipped: null };
  const done = { at: T(1), how: { kind: 'pulls' as const, merged: ['acme/harbor#1'], closed: [] } };
  const asks = (open: number) => ({ open }) as InboxListRow['questions'];
  const plain = (shipping: InboxListRow | null) =>
    listGroups({ sections: groups({ new: [row('new', T(9), 'new', { unread: true })], quiet: [row('ended', T(2), 'quiet', { done, questions: asks(0) }), ...(shipping?.section === 'quiet' ? [shipping] : [])], waiting: shipping?.section === 'waiting' ? [shipping] : [] }) });
  const world = (shipping: InboxListRow | null) => shippingPile(plain(shipping));
  const band = (sections: readonly InboxListSection[], id: string) => sections.find((s) => s.id === id)?.threads.map((r) => r.thread_id);
  const main = (sections: readonly InboxListSection[]) => ids(flatRows(sections, null, { epoch: 0, keep: null }).rows);
  const shipping = (id: string, at: string) => row(id, at, 'quiet', { ship_it: SHIP, resolved_at: null });

  test('a shipping thread leaves the main list for its own Shipping pile, between Snoozed and Done; the grouped view keeps it in Quiet', () => {
    const sections = shippingPile(listGroups({ sections: groups({ new: [row('new', T(9), 'new', { unread: true })], quiet: [shipping('older', T(5)), shipping('ship', T(8))] }) }));
    expect(main(sections)).toEqual(['new']);
    expect(sections.map((s) => s.id).slice(-3)).toEqual(['snoozed', 'shipping', 'done']);
    expect(band(sections, 'shipping')).toEqual(['ship', 'older']);
    expect(countWords(shipping('ship', T(8)), Date.parse(T(9)))?.full).toBe('Shipping');
    expect(band(listGroups({ sections: groups({ quiet: [shipping('ship', T(8))] }) }), 'quiet')).toEqual(['ship']);
  });

  test('its agent asks the person something, or says it is stuck: back in the main list, no pile', () => {
    for (const asked of [row('ship', T(8), 'waiting', { ship_it: SHIP, questions: asks(1) }), row('ship', T(8), 'waiting', { ship_it: { ...SHIP, stuck: { at: T(7), text: 'Need a key.' } } })]) {
      const sections = world(asked);
      expect(main(sections)).toEqual(['new', 'ship']);
      expect(band(sections, 'shipping')).toBeUndefined();
    }
  });

  test('shipped: archived, so in no pile (the archive holds it), saying "Shipped"', () => {
    const shipped = row('ship', T(8), 'quiet', { ship_it: { ...SHIP, shipped: { at: T(8), text: 'Merged.' } }, resolved_at: T(8) });
    expect(band(world(shipped), 'shipping')).toBeUndefined();
    expect(band(world(shipped), 'done')).toEqual(['ended']);
    expect(countWords(shipped, Date.parse(T(9)))?.full).toBe('Shipped');
  });

  test('nothing shipping: no Shipping pile', () => {
    expect(world(null).map((s) => s.id)).toEqual(plain(null).map((s) => s.id));
    expect(band(world(null), 'shipping')).toBeUndefined();
  });

  test('the Done pile holds and counts only finished threads while something ships', () => {
    const now = new Date(T(9));
    const before = plain(null).find((s) => s.id === 'done')!;
    const after = world(shipping('ship', T(8))).find((s) => s.id === 'done')!;
    expect(after.threads.map((r) => r.thread_id)).toEqual(['ended']);
    expect(doneBandWords(after.threads, true, now)).toBe(doneBandWords(before.threads, true, now));
  });
});

describe('the remembered choice', () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
    resetListViewForTests();
  });
  afterEach(() => {
    resetStorageBackend();
    resetListViewForTests();
  });

  test('an untouched browser is Grouped and carries no cookie', () => {
    expect(readListView()).toBe('grouped');
    expect(stored.size).toBe(0);
  });

  test('List is remembered for the next load; a pick of Grouped is remembered too; only the exact words count', () => {
    writeListView('list');
    expect(stored.get(LIST_VIEW_COOKIE)).toBe('list');
    expect(readListView()).toBe('list');
    writeListView('grouped');
    expect(stored.get(LIST_VIEW_COOKIE)).toBe('grouped');
    stored.set(LIST_VIEW_COOKIE, 'List');
    expect(readListView()).toBe('grouped');
  });

  test("a new Inbox's start view: drawn by a browser that picked nothing, at once and on the next load; a pick wins", () => {
    expect(readListView()).toBe('grouped');
    setListStart('list');
    expect(readListView()).toBe('list');
    expect(chosenListView()).toBeNull();
    resetListViewForTests();
    expect(readListView()).toBe('list');
    // Someone who picked Smart groups keeps it in a new Inbox too.
    writeListView('grouped');
    setListStart('list');
    resetListViewForTests();
    expect(readListView()).toBe('grouped');
  });

  test('Agents is remembered for the next load as List is', () => {
    writeListView('agents');
    expect(stored.get(LIST_VIEW_COOKIE)).toBe('agents');
    resetListViewForTests();
    expect(readListView()).toBe('agents');
  });
});
