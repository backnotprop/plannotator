import { expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { decisionRowsKey } from './decisions/useDecisionQueue';
import { createListReader } from './listRead';
import { readableList, readableRow } from './listReadable';
import { flatRows } from './listView';

const AT = '2026-12-22T10:00:00.000Z';
const row = (id: string, over: object = {}) =>
  ({ thread_id: id, subject: id, created_at: AT, last_at: AT, resolved_at: null, sent: null, section: 'new', author: { kind: 'person' }, project: { id: 'prj_a', name: 'harbour' }, questions: { open: 2, picked: 0, stopped: false, holds_up: ['the release'], prompt: 'Which?' }, ...over }) as unknown as InboxListRow;
const good = row('t_ok');
const listOf = (bad: InboxListRow) => ({ sections: [{ id: 'new', label: 'New', threads: [bad, good] }], pins: [bad], snoozed: [bad], coordinator_rows: [bad] }) as unknown as Parameters<typeof readableList>[0];

test('one field that cannot be read never takes the list down, and costs no other row anything', () => {
  for (const field of ['questions', 'last_at', 'created_at', 'author', 'project', 'tags', 'participants', 'snoozed', 'section', 'resolved_at'])
    for (const value of [null, undefined, 5, {}, [null]]) {
      const list = readableList(listOf(row('t_bad', { [field]: value })));
      const rows = list.sections[0]!.threads;
      expect(rows.map((one) => one.thread_id)).toEqual(['t_bad', 't_ok']);
      expect(rows[1]).toBe(good);
      expect(flatRows(list.sections, null, { epoch: 0, keep: null }).rows).toHaveLength(2);
      expect(decisionRowsKey(new Map(rows.map((one) => [one.thread_id, one])))).toContain('t_ok/');
      for (const one of [...rows, ...list.pins!, ...list.snoozed!, ...list.coordinator_rows!]) {
        expect([one.author.kind, one.project.id, one.project.name, one.last_at, one.created_at, one.section].every((each) => typeof each === 'string')).toBe(true);
        expect([...(one.tags ?? []), ...(one.participants ?? []), ...one.questions.holds_up]).not.toContain(null);
      }
    }
});

test('a row without a thread id is left out: nothing could open it', () => {
  for (const id of [null, 5, {}]) expect(readableList(listOf(row('x', { thread_id: id }))).sections[0]!.threads).toEqual([good]);
  expect(readableList(listOf(null as never)).sections[0]!.threads).toEqual([good]);
});

test('what reads well stays the same object: nothing draws again', () => {
  const full = row('t_full', { tags: ['ini_a'], participants: [{ host: 'pi', session: 'ses_a' }], snoozed: { until: AT, at: AT } });
  expect(readableRow(full)).toBe(full);
  const list = listOf(full);
  expect(readableList(list)).toBe(list);
});

test("the window's list read gives the readable list", async () => {
  const read = await createListReader(async () => listOf(row('t_bad', { questions: null }))).read();
  expect(read.sections[0]!.threads[0]!.questions).toMatchObject({ open: 0, picked: 0, holds_up: [] });
});

test('a row repaired later is whole again at the next change, with no whole read in between', async () => {
  const model = { sections: [{ id: 'new', label: 'New', threads: [row('t_bad', { questions: null, author: null }), good] }] };
  const asked: string[] = [];
  const reader = createListReader(async (since) => {
    asked.push(since);
    if (!since) return { ...model, list_version: 'v1' } as never;
    return { list_version: 'v2', delta: { since: 'v1', rows: [row('t_bad')], sections: [{ id: 'new', label: 'New', threads: ['t_bad', 't_ok'] }], lists: {} } } as never;
  });
  const before = (await reader.read()) as unknown as typeof model;
  expect(before.sections[0]!.threads[0]!.questions.open).toBe(0);
  const after = (await reader.read()) as unknown as typeof model;
  expect(asked).toEqual(['', 'v1']);
  expect(after.sections[0]!.threads[0]).toEqual(row('t_bad'));
  expect(after.sections[0]!.threads[1]).toBe(good);
});

test('a waiting thread whose place cannot be read stays with those that wait, and a stopped one with the stopped', () => {
  for (const section of [null, undefined, 5, 'garbage']) {
    expect(readableRow(row('t', { section, unseen: 1, questions: { open: 1, picked: 0, stopped: false, holds_up: [] } }))!.section).toBe('waiting');
    expect(readableRow(row('t', { section, unseen: 1, questions: { open: 1, picked: 0, stopped: true, holds_up: [] } }))!.section).toBe('stopped');
    expect(readableRow(row('t', { section, unseen: 0, sent: null, questions: { open: 0, picked: 0, holds_up: [] } }))!.section).toBe('quiet');
    expect(readableRow(row('t', { section, sent: undefined, resolved_at: undefined, unseen: 1, questions: null }))!.section).toBe('new');
  }
});

test('a row without the field that says it is archived is not archived, and keeps its place in the list', () => {
  for (const resolved_at of [undefined, null, 5, {}]) expect(readableRow(row('t', { resolved_at }))).toMatchObject({ resolved_at: null, section: 'new' });
});

test('a row left out costs no whole read: the next change still fits', async () => {
  const asked: string[] = [];
  const reader = createListReader(async (since) => {
    asked.push(since);
    const sections = [{ id: 'new', label: 'New', threads: [row('x', { thread_id: 5 }), good] }];
    if (!since) return { sections, list_version: 'v1' } as never;
    return { list_version: `v${asked.length}`, delta: { since, rows: [], sections: [{ id: 'new', label: 'New', threads: [5, 't_ok'] }], lists: {} } } as never;
  });
  for (let i = 0; i < 3; i += 1) expect(((await reader.read()) as unknown as ReturnType<typeof listOf>).sections[0]!.threads).toEqual([good]);
  expect(asked).toEqual(['', 'v1', 'v2']);
});
