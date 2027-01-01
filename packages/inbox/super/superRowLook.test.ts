/**
 * Super threads' row look and the list filter's Super thread picks (super/rowLook.tsx, listFilter.ts).
 * What this catches: a super row that loses its mark or name while the switch is on, or keeps one while it is off; a
 * look that scans a list per row (the owner's one hard rule: "can't bottleneck the UI"); the sidebar's counts going
 * wrong; a remembered Super thread pick that hides threads while the switch is off; the dialog sending the wrong
 * payload for what it shows.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { superLook, superOf, superRowStats } from './rowLook';
import { adoptSuperOn } from './superOn';
import { appliedFilter, NO_LIST_FILTER, rowMatches } from '../listFilter';
import { superInputOf } from './superInput';

const row = (id: string, extra: Partial<InboxListRow> = {}): InboxListRow =>
  ({ thread_id: id, project: { id: 'prj_1', name: 'scratch' }, last_at: new Date().toISOString(), unread: false, thread_name: null, ...extra }) as InboxListRow;
const harbor = { id: 'sch_H', name: 'harbor PRs', source: 'github' as const, event_count: 1 };
const fern = { id: 'sch_F', name: 'fern-api PRs', source: 'github' as const, event_count: 3 };

afterEach(() => adoptSuperOn(false));

describe('the row look', () => {
  test('off: a row a server marks with `super` is drawn as it was', () => {
    const r = row('msg_1', { super: harbor });
    expect(superLook(r, false)).toBe(r);
    expect(superOf(superLook(r, false))).toBeUndefined();
  });

  test('on: the drawn row names its super thread; the same row draws the same object again', () => {
    const r = row('msg_1', { super: harbor });
    const look = superLook(r, true);
    expect(superOf(look)).toEqual(harbor);
    expect(superLook(r, true)).toBe(look);
    // A row the look did not mark (a plain row, or the server's own object) names none.
    expect(superOf(r)).toBeUndefined();
    const plain = row('msg_2');
    expect(superLook(plain, true)).toEqual({ ...plain });
  });

  test('1,000 rows: the look reads each row alone, never a list', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => row(`msg_${i}`, i % 2 ? { super: i % 4 === 1 ? harbor : fern } : {}));
    const scans = { n: 0 };
    const methods = ['find', 'filter', 'some', 'findIndex', 'includes', 'indexOf'] as const;
    const saved = methods.map((m) => Array.prototype[m]);
    methods.forEach((m, i) => {
      (Array.prototype as unknown as Record<string, unknown>)[m] = function (this: unknown[], ...args: unknown[]) {
        scans.n += 1;
        return (saved[i] as (...a: unknown[]) => unknown).apply(this, args);
      };
    });
    let marked = 0;
    try {
      for (const r of rows) if (superOf(superLook(r, true))) marked += 1;
    } finally {
      methods.forEach((m, i) => ((Array.prototype as unknown as Record<string, unknown>)[m] = saved[i]));
    }
    expect(marked).toBe(500);
    expect(scans.n).toBe(0);
  });
});

describe('the sidebar counts', () => {
  test('per super thread: its rows not seen, and its events today', () => {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const yesterday = new Date(midnight.getTime() - 3_600_000).toISOString();
    const stats = superRowStats(
      [row('a', { super: harbor, unread: true }), row('b', { super: harbor, unread: true, last_at: yesterday }), row('c', { super: fern }), row('d', { unread: true })],
      midnight.getTime(),
    );
    expect(stats.get('sch_H')).toMatchObject({ name: 'harbor PRs', unread: 2, today: 1 });
    expect(stats.get('sch_F')).toMatchObject({ unread: 0, today: 3 });
    expect(stats.size).toBe(2);
  });
});

describe('the list filter', () => {
  test('a Super thread pick keeps only its rows while the switch is on, and steps aside while it is off', () => {
    const filter = { ...NO_LIST_FILTER, supers: ['sch_H'] };
    const rows = [row('a', { super: harbor }), row('b', { super: fern }), row('c')];
    const on = appliedFilter(filter, false, false, false, true);
    expect(rows.filter((r) => rowMatches(r, on, Date.now())).map((r) => r.thread_id)).toEqual(['a']);
    const off = appliedFilter(filter, false, false, false, false);
    expect(rows.filter((r) => rowMatches(r, off, Date.now())).map((r) => r.thread_id)).toEqual(['a', 'b', 'c']);
  });
});

describe('the dialog payload', () => {
  test('repos split on commas and spaces; no reason picked sends none (every notification); GitHub mark sends no icon', () => {
    expect(superInputOf({ name: '  harbor PRs ', repos: 'acme/harbor, acme/fern-api  acme/harbor', reasons: [], grouping: 'rolling', icon: 'github' })).toEqual({
      name: 'harbor PRs',
      triggers: [{ kind: 'github', repos: ['acme/harbor', 'acme/fern-api'] }],
      reach: 'every',
      grouping: 'rolling',
    });
    expect(superInputOf({ name: '', repos: '', reasons: ['mention'], grouping: 'per_item', icon: 'bell' })).toEqual({
      name: 'GitHub',
      triggers: [{ kind: 'github', reasons: ['mention'] }],
      reach: 'every',
      grouping: 'per_item',
      icon: 'bell',
    });
  });
});
