/**
 * The `[[` thread picker's rules (issue #4102): when typing opens it, which threads a query keeps, and their order.
 * What regresses: `[[` in the middle of a word, a digit or a space after it, or a closed `]]` opening the list; a
 * query that skips letters or words not matching; this project's threads not coming first; an archived thread above
 * an open one; the thread being replied in, or one already mentioned, being offered.
 */
import { expect, test } from 'bun:test';
import { INBOX_REPLY_MENTIONS_MAX } from '@plannotator/core/inbox-thread-mention';
import { findThreadTrigger, fuzzyTitleScore, pickableThreads, replyThreadTrigger, type PickableThread } from './threadPicker';

const at = (text: string) => findThreadTrigger(text, text.length);

test('`[[` and a letter open it: at a word start, after opening punctuation, in any script', () => {
  expect(at('[[S')).toEqual({ start: 0, query: 'S' });
  expect(at('see [[Ship')).toEqual({ start: 4, query: 'Ship' });
  expect(at('(see [[Ship')?.query).toBe('Ship');
  expect(at('> [[Ship')?.query).toBe('Ship');
  expect(at('_[[Ship')?.query).toBe('Ship');
  expect(at('「[[Ship')?.query).toBe('Ship');
  expect(at('[[Ü')?.query).toBe('Ü');
  expect(at('[[ж')?.query).toBe('ж');
});

test('nothing opens it in a word, after a digit or a space, on a bare `[[`, or past a closing `]]` or a line end', () => {
  expect(at('a[[Ship')).toBeNull();
  expect(at('[[1')).toBeNull();
  expect(at('[[ Ship')).toBeNull();
  expect(at('[[')).toBeNull();
  expect(at('[[Ship]] and')).toBeNull();
  expect(at('[[Ship\nnext')).toBeNull();
  // A third bracket: the run's first `[` is not where a trigger starts.
  expect(at('[[[Ship')).toBeNull();
});

test('the query runs through spaces, up to the caret', () => {
  expect(at('see [[inbox auto')).toEqual({ start: 4, query: 'inbox auto' });
  const text = 'see [[inbox auto and more';
  expect(findThreadTrigger(text, 'see [[inbox'.length)).toEqual({ start: 4, query: 'inbox' });
});

test('a title matches when the query letters appear in it in order, spaces in the query skipped', () => {
  const title = 'Plannotator-Inbox: Thread-autocompletion';
  expect(fuzzyTitleScore(title, 'inbox')).not.toBeNull();
  expect(fuzzyTitleScore(title, 'thread auto')).not.toBeNull();
  expect(fuzzyTitleScore(title, 'THRAUT')).not.toBeNull();
  expect(fuzzyTitleScore(title, 'auto thread')).toBeNull();
  expect(fuzzyTitleScore(title, 'xyz')).toBeNull();
});

test('a tighter match scores higher: whole words and word starts before scattered letters', () => {
  const word = fuzzyTitleScore('Release notes', 'rel')!;
  const scattered = fuzzyTitleScore('Fix the parser leak', 'rel')!;
  expect(word).toBeGreaterThan(scattered);
  const start = fuzzyTitleScore('Ship the docs', 'ship')!;
  const inside = fuzzyTitleScore('Membership docs', 'ship')!;
  expect(start).toBeGreaterThan(inside);
  // A word later in the title counts when it matches better than the first place the letters appear.
  expect(fuzzyTitleScore('Prerelease Release', 'rel')!).toBeGreaterThan(fuzzyTitleScore('Prerelease', 'rel')!);
});

const thread = (id: string, title: string, over: Partial<PickableThread> = {}): PickableThread => ({
  id,
  title,
  project: 'web',
  projectId: 'prj_web',
  archived: false,
  at: '2026-11-20T10:00:00.000Z',
  ...over,
});

test('this project first, then other projects, then archived; best match first in each, newer first on a tie', () => {
  const rows = [
    thread('msg_a', 'Shipping notes', { archived: true }),
    thread('msg_b', 'Shipping plan', { project: 'api', projectId: 'prj_api' }),
    thread('msg_c', 'Shipping plan', { at: '2026-11-25T10:00:00.000Z' }),
    thread('msg_d', 'Shipping plan', { at: '2026-11-21T10:00:00.000Z' }),
    thread('msg_e', 'Fix the membership hip', {}),
  ];
  const picked = pickableThreads(rows, { query: 'ship', replyThread: 'msg_reply', replyProjectId: 'prj_web', mentioned: new Set() });
  expect(picked.map((p) => [p.thread.id, p.group])).toEqual([
    ['msg_c', 'here'],
    ['msg_d', 'here'],
    ['msg_e', 'here'],
    ['msg_b', 'elsewhere'],
    ['msg_a', 'archived'],
  ]);
});

test('a tie goes to the newer thread by its time, however a machine wrote it', () => {
  const rows = [thread('msg_old', 'Ship', { at: '2026-11-20T10:00:00.000Z' }), thread('msg_new', 'Ship', { at: '2026-11-21T09:00:00+01:00' })];
  const picked = pickableThreads(rows, { query: 'ship', replyThread: 'msg_reply', replyProjectId: 'prj_web', mentioned: new Set() });
  expect(picked.map((p) => p.thread.id)).toEqual(['msg_new', 'msg_old']);
});

test('the thread replied in and the threads already mentioned are never offered; a row named twice shows once', () => {
  const rows = [thread('msg_reply', 'Ship it'), thread('msg_x', 'Ship docs'), thread('msg_y', 'Ship tests'), thread('msg_y', 'Ship tests')];
  const picked = pickableThreads(rows, { query: 'ship', replyThread: 'msg_reply', replyProjectId: 'prj_web', mentioned: new Set(['msg_x']) });
  expect(picked.map((p) => p.thread.id)).toEqual(['msg_y']);
});

test('a reply with no known project puts every open thread in one group', () => {
  const rows = [thread('msg_a', 'Ship', { project: 'api', projectId: 'prj_api' }), thread('msg_b', 'Ship', { project: null, projectId: null })];
  const picked = pickableThreads(rows, { query: 's', replyThread: 'msg_reply', replyProjectId: null, mentioned: new Set() });
  expect(new Set(picked.map((p) => p.group))).toEqual(new Set(['elsewhere']));
});

test("in a reply: no trigger inside a standing mention's label, and none once the reply holds the most mentions", () => {
  const label = 'Review [[Rate draft';
  const text = `See ${label} x`;
  const standing = [{ at: 4, label }];
  // Typing on after a chip whose title holds `[[`: the label's own `[[` is no query.
  expect(findThreadTrigger(text, text.length)).not.toBeNull();
  expect(replyThreadTrigger(text, text.length, standing)).toBeNull();
  // A fresh `[[` after the chip is a query as ever.
  const fresh = `${text} [[ship`;
  expect(replyThreadTrigger(fresh, fresh.length, standing)?.query).toBe('ship');
  const full = Array.from({ length: INBOX_REPLY_MENTIONS_MAX }, (_, i) => ({ at: 1000 + i * 10, label: `T${i}` }));
  expect(replyThreadTrigger('see [[ship', 10, full)).toBeNull();
  expect(replyThreadTrigger('see [[ship', 10, full.slice(1))?.query).toBe('ship');
});

test('two projects that share a name are told apart by their id: only the reply\'s own is "this project"', () => {
  const rows = [thread('msg_mine', 'Ship notes'), thread('msg_other', 'Ship notes too', { projectId: 'prj_web_elsewhere' })];
  const picked = pickableThreads(rows, { query: 'ship', replyThread: 'msg_reply', replyProjectId: 'prj_web', mentioned: new Set() });
  expect(picked.map((p) => [p.thread.id, p.group])).toEqual([
    ['msg_mine', 'here'],
    ['msg_other', 'elsewhere'],
  ]);
});
