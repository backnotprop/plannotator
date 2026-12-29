/** Priority as the window draws it over what a linked computer from before 2026-12-24 still sends: marks count for nothing. */
import { expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection, InboxRankedThread } from '@plannotator/core/inbox-types';
import type { ListModel } from './api';
import { listGroups } from './held';
import { createListReader, listReadOrder } from './listRead';
import { priorityAction, withoutMarks } from './priority';
import { entriesOf, priorityInfos, priorityKeys, prioritySections } from './priorityView/model';
import { broughtSections } from './super/quietList';

const T = (n: number) => `2026-11-26T10:${String(n).padStart(2, '0')}:00.000Z`;
const MARK = { priority: { person: true, at: T(1), ask: null } };
const row = (id: string, at: number, section = 'waiting', more: object = {}): InboxListRow =>
  ({ thread_id: id, project: { id: 'p', name: 'harbor' }, subject: id, last_at: T(at), last_agent_at: T(at), last_author: 'agent', section, unread: false, unseen: 0, questions: { open: section === 'waiting' ? 1 : 0, picked: 0, stopped: false, holds_up: [], prompt: null }, resolved_at: null, priority: null, ...more }) as unknown as InboxListRow;
const item = (id: string, urgency: InboxRankedThread['urgency'], more: object = {}): InboxRankedThread => ({ thread_id: id, name: id, project: 'harbor', since: T(0), why: 'holds up the deploy', urgency, blocks: [], blocked_by: [], ...more });
const mark = (id: string) => item(id, null, { pinned: true, by_person: true, why: null });

const model = (rows: InboxListRow[], ranking?: InboxRankedThread[]) =>
  ({ sections: ['stopped', 'waiting', 'new', 'quiet'].map((id) => ({ id, label: id, threads: rows.filter((r) => r.section === id) })) as InboxListSection[], snoozed: [], projects: [], ...(ranking ? { ranking } : {}) }) as unknown as ListModel;
function view(read: ListModel) {
  const now = entriesOf(read.ranking);
  const key = priorityKeys(now);
  const infos = priorityInfos(prioritySections(read.sections, now, now), key, (id) => now.get(id)!, (r) => r.thread_id, { thread: () => null, agent: () => null });
  return [...infos].map(([id, info]) => [info.place, id, info.lead]);
}

const inIt = (r: InboxListRow) => priorityAction(r) === 'priority-remove';
const waits = [row('late', 9), row('early', 2), row('stop', 8, 'stopped')];

test('0.29.53 and before: marked rows and no ranking: none is in the view, waiting or not', () => {
  const marked = withoutMarks(model([waits[0]!, { ...waits[1]!, ...MARK }, waits[2]!, row('news', 5, 'new', MARK)]));
  expect(view(marked)).toEqual([]);
  expect(marked.sections.flatMap((s) => s.threads).map((r) => r.thread_id)).toContain('news');
  expect(marked.sections.flatMap((s) => s.threads).some(inIt)).toBe(false);
});

test('a ranking with marks in it: a mark alone ranks nothing, a marked item is an ordinary one in its own place', () => {
  const read = withoutMarks(model([{ ...waits[0]!, ...MARK, ranked: true } as InboxListRow, row('news', 5, 'new', { ...MARK, ranked: true }), { ...waits[1]!, ranked: true } as InboxListRow, row('both', 6, 'quiet', { ...MARK, ranked: true })], [mark('late'), mark('news'), item('both', 'low', { pinned: true, by_person: true }), item('early', 'urgent')]));
  expect(view(read)).toEqual([[1, 'early', 'Decision needed'], [2, 'both', null]]);
  expect(read.sections.flatMap((s) => s.threads).filter(inIt).map((r) => r.thread_id).sort()).toEqual(['both', 'early']);
});

test('a marked thread is grouped, and read, as any other: Done and the list take nothing from a mark', () => {
  const rows = [row('read', 3, 'quiet', { read_at: T(4) }), row('snooze', 3, 'quiet')];
  const marked = withoutMarks({ ...model(rows.map((r) => ({ ...r, ...MARK }))), snoozed: [row('z', 1, 'quiet', MARK)] } as ListModel);
  expect(listGroups(marked)).toEqual(listGroups(withoutMarks({ ...model(rows), snoozed: [row('z', 1, 'quiet')] } as ListModel)));
});

test('a list with no marks is the same object', () => {
  const read = model([row('a', 1), row('b', 2, 'waiting', { ranked: true })], [item('b', 'high')]);
  expect(withoutMarks(read)).toBe(read);
});

test('every list the window reads is clean, and still known as the read it was', async () => {
  const read = await createListReader(async () => model([row('news', 5, 'new', { ...MARK, ranked: true })], [mark('news')])).read();
  expect(read.sections.flatMap((s) => s.threads).map((r) => [r.thread_id, r.priority, r.ranked])).toEqual([['news', null, undefined]]);
  expect(read.ranking).toEqual([]);
  expect(listReadOrder(read)).toBeGreaterThan(0);
});

test('an older linked computer’s mark that an event’s frame carries draws none, nor does the frame after it', async () => {
  const plain = [row('a', 1), row('b', 2, 'new')];
  const reader = createListReader<ListModel>(async () => ({ ...model(plain, [item('a', 'high')]), list_version: 'a.1.1' }) as ListModel);
  const first = await reader.read();
  const frame = (n: number, rows: InboxListRow[], ranking: InboxRankedThread[]) =>
    reader.take({ asked: '', cursor: n, list_version: `a.1.${n}`, projects: [], ranking, delta: { since: `a.1.${n - 1}`, rows, sections: first.sections.map((s) => ({ id: s.id, label: s.label, threads: s.threads.map((r) => r.thread_id) })), lists: { snoozed: [] } } } as never) as ListModel;
  const marks = (list: ListModel) => list.sections.flatMap((s) => s.threads).filter((r) => r.priority).map((r) => r.thread_id);
  for (const list of [frame(2, [{ ...plain[1]!, ...MARK }], [item('a', 'high'), mark('b')]), frame(3, [{ ...plain[0]!, unseen: 1 }], [item('a', 'high'), mark('b')])]) {
    expect(marks(list)).toEqual([]);
    expect(list.ranking!.map((entry) => entry.thread_id)).toEqual(['a']);
    expect(view(list)).toEqual(view(first));
    expect(listReadOrder(list)).toBeGreaterThan(listReadOrder(first));
  }
});

test('what only waits on the person is in the folded band under Priority, never among the ranked: a question, a checklist step, an answer picked and not sent', () => {
  const rows = [row('asks', 9), row('step', 4, 'quiet', { steps_waiting: true }), row('picked', 3, 'waiting', { answered_not_sent: true })];
  const drawn = (now: ReturnType<typeof entriesOf>, band: boolean) => prioritySections(model(rows).sections, now, now).filter((s) => (s.id === 'waits') === band).flatMap((s) => s.threads).map((r) => r.thread_id);
  expect(drawn(new Map(), false)).toEqual([]);
  expect(drawn(new Map(), true)).toEqual(['asks', 'step', 'picked']);
  expect(drawn(entriesOf([item('step', 'high')]), false)).toEqual(['step']);
  expect(drawn(entriesOf([item('step', 'high')]), true)).toEqual(['asks', 'picked']);
  // A curated super thread's list folds the groups into one; the band stays apart, as its rows have no place in the ranking.
  const now = entriesOf([item('step', 'high')]);
  const curated = broughtSections(prioritySections(model(rows).sections, now, now));
  expect(curated.map((s) => [s.id, s.threads.map((r) => r.thread_id)])).toEqual([['new', ['step']], ['waits', ['asks', 'picked']]]);
});

test('answered, a thread leaves Priority at once, though the held list still has it among what waits', () => {
  const answered = { ...row('late', 9), section: 'sent' } as InboxListRow;
  const held = [{ id: 'waiting', label: 'waiting', threads: [answered] }] as InboxListSection[];
  expect(prioritySections(held, new Map(), entriesOf([item('late', 'high')])).flatMap((s) => s.threads).map((r) => r.thread_id)).toEqual([]);
});
