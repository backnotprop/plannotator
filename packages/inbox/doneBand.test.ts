/**
 * The Done pile in the window's list (held.ts `listGroups`, listView.ts `flatRows`, DoneEnd.tsx): a done row leaves
 * its group for the Done band under the Snoozed band, the latest to end first; a held row drawn there stays while the
 * person reads; a row that came back returns to its group; Simple list's run leaves Done rows out; the band's words.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxRowDone } from '@plannotator/core/inbox-types';
import type { InboxListRow, InboxListSection, InboxSectionId } from '@plannotator/core/inbox-types';
import { listGroups, settleOwn, settlesOnBack } from './held';
import { flatRows } from './listView';
import { doneBandWords, doneEndWords } from './components/DoneEnd';

const T = '2026-12-09T10:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();
const merged = (n: number, end = T): InboxRowDone => ({ at: end, how: { kind: 'pulls', merged: [`github.com/acme/harbor#${n}`], closed: [] } });

function row(id: string, section: InboxSectionId, extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project: { id: 'prj_1', name: 'harbor' },
    section,
    last_at: at(-90),
    last_agent_at: at(-90),
    last_author: 'agent',
    sent: null,
    unseen: 0,
    unread: false,
    answered_not_sent: false,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    priority: null,
    snoozed: null,
    resolved_at: null,
    ...extra,
  } as InboxListRow;
}
const model = (rows: InboxListRow[], snoozed: InboxListRow[] = []) => ({
  sections: (['new', 'sent', 'quiet'] as const).map((id) => ({ id, label: id, threads: rows.filter((r) => r.section === id) })),
  snoozed,
});
const ids = (groups: InboxListSection[], id: string) => groups.find((g) => g.id === id)?.threads.map((r) => r.thread_id);

describe('listGroups: the Done band', () => {
  test('done rows leave Quiet and Sent for the band under Snoozed, the latest to end first', () => {
    const groups = listGroups(
      model(
        [row('a', 'quiet', { done: merged(1, at(-60)) }), row('b', 'sent', { done: merged(2) }), row('c', 'quiet'), row('d', 'new', { unread: true, unseen: 1, done: merged(3) })],
        [row('z', 'quiet', { snoozed: { until: at(600), at: T } })],
      ),
    );
    expect(groups.map((g) => g.id)).toEqual(['priority', 'new', 'sent', 'quiet', 'snoozed', 'done']);
    expect(ids(groups, 'done')).toEqual(['b', 'a']);
    expect(ids(groups, 'quiet')).toEqual(['c']);
    expect(ids(groups, 'sent')).toEqual([]);
    // News wins: the unread row stays in New, done or not.
    expect(ids(groups, 'new')).toEqual(['d']);
  });

  test('a row that came back (someone wrote after the end) is in its own group', () => {
    const groups = listGroups(model([row('a', 'quiet', { done: { ...merged(1), back: true } })]));
    expect(ids(groups, 'quiet')).toEqual(['a']);
    expect(ids(groups, 'done')).toEqual([]);
  });

  test('a held row drawn in Done stays there while the person reads; Back moves one that came back', () => {
    const shown = listGroups(model([row('a', 'quiet', { done: merged(1) })]));
    // The person's own read elsewhere settles the list: the row the read still shows done stays in the band.
    expect(ids(settleOwn(shown, listGroups(model([row('a', 'quiet', { done: merged(1) })]))), 'done')).toEqual(['a']);
    const back = row('a', 'sent', { done: { ...merged(1), back: true }, last_author: 'person', last_at: at(5) });
    expect(ids(settleOwn(shown, listGroups(model([back]))), 'sent')).toEqual(['a']);
    expect(settlesOnBack(shown, back)).toBe(true);
  });
});

describe("Simple list's run", () => {
  test('leaves the Done band out, as the Snoozed band', () => {
    const groups = listGroups(model([row('a', 'quiet', { done: merged(1) }), row('c', 'quiet')], [row('z', 'quiet', { snoozed: { until: at(600), at: T } })]));
    expect(flatRows(groups, null, { epoch: 0, keep: null }).rows.map((r) => r.row.thread_id)).toEqual(['c']);
  });
});

describe('the words', () => {
  const now = new Date(2026, 11, 9, 15, 0);
  const ended = (day: number, hour: number) => ({ done: merged(1, new Date(2026, 11, day, hour).toISOString()) });
  test('the band: today and this week; Simple list: this week; nothing this week: how many', () => {
    const rows = [ended(9, 14), ended(9, 9), ended(7, 10), ended(1, 10)];
    expect(doneBandWords(rows, false, now)).toBe('2 today · 3 this week');
    expect(doneBandWords(rows, true, now)).toBe('3 this week');
    expect(doneBandWords([ended(7, 10)], false, now)).toBe('1 this week');
    expect(doneBandWords([ended(1, 10)], false, now)).toBe('1');
  });

  test('how a row ended', () => {
    expect(doneEndWords({ kind: 'pulls', merged: ['github.com/acme/ledger#401', 'github.com/acme/ledger#403'], closed: [] })).toBe('Merged #401, #403');
    expect(doneEndWords({ kind: 'pulls', merged: [], closed: ['github.com/acme/harbor#219'] })).toBe('Closed #219');
    expect(doneEndWords({ kind: 'steps', done: 3, total: 3 })).toBe('3 of 3 steps');
  });
});
