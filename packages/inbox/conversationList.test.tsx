/**
 * The unified conversation list's window parts: the filter bar, a row's count and attention chip, the end of the list,
 * and the paging hook (pages, dedupe, refresh in place, a stale answer dropped).
 *
 *  - unread and attention are separate marks: a read row with an open question keeps its chip, an unread row with none
 *    has no chip, and the count shows from two messages;
 *  - every filter shows its own count over the whole set, the active one is pressed, Clear appears only when needed;
 *  - the end of the list says what is shown of how many, loads more, names an empty filter and offers to clear it;
 *  - the hook never repeats a conversation, keeps the loaded pages while it refreshes, and ignores an old filter's answer.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, mock, test } from 'bun:test';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxConversationCounts } from '@plannotator/core/inbox-conversations';

const hasDom = typeof document !== 'undefined';

interface PageShape {
  conversations: InboxListRow[];
  next_cursor: string | null;
  total: number;
  counts: InboxConversationCounts;
}
let answers: Array<(query: { filter: string; cursor?: string | null; limit: number }) => Promise<PageShape> | PageShape> = [];
const asked: Array<{ filter: string; cursor?: string | null; limit: number }> = [];
if (hasDom) {
  mock.module('./data/conversationsApi', () => ({
    readConversations: async (query: { filter: string; cursor?: string | null; limit: number }) => {
      asked.push(query);
      const next = answers.shift();
      if (!next) throw new Error('no answer scripted');
      return next(query);
    },
  }));
}
const { ConversationBar } = (hasDom ? await import('./parts/ConversationBar') : {}) as typeof import('./parts/ConversationBar');
const { ConversationMore } = (hasDom ? await import('./parts/ConversationMore') : {}) as typeof import('./parts/ConversationMore');
const { ConversationMeta, ConversationRowsContext } = (hasDom ? await import('./parts/ConversationMeta') : {}) as typeof import('./parts/ConversationMeta');
const { useConversations } = (hasDom ? await import('./app/useConversations') : {}) as typeof import('./app/useConversations');

let container: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = root = null;
  answers = [];
  asked.length = 0;
});
function draw(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(node));
}
const $ = (selector: string) => container!.querySelector<HTMLElement>(selector);

const COUNTS: InboxConversationCounts = { all: 95, unread: 7, attention: 3, projects: [{ id: 'prj_a', name: 'alpha', count: 60 }], agents: [{ host: 'claude-code', count: 95 }] };
const row = (id: string, over: Record<string, unknown> = {}) =>
  ({ thread_id: id, subject: id, last_at: '2026-12-01T10:00:00Z', unread: false, message_count: 1, answered_not_sent: false, section: 'quiet', questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null }, ...over }) as unknown as InboxListRow;
const page = (rows: InboxListRow[], next: string | null = null, total = rows.length): PageShape => ({ conversations: rows, next_cursor: next, total, counts: COUNTS });

test.if(hasDom)('a row: the count shows from two messages, a read row with an open question keeps its chip, an unread row with none has no chip', () => {
  const open = (n: number) => ({ questions: { open: n, picked: 0, stopped: false, holds_up: [], prompt: null } });
  draw(
    createElement(ConversationRowsContext.Provider, { value: true }, [
      createElement('div', { key: 'a', 'data-row': 'a' }, createElement(ConversationMeta, { row: row('a', { message_count: 8, unread: false, ...open(1) }) })),
      createElement('div', { key: 'b', 'data-row': 'b' }, createElement(ConversationMeta, { row: row('b', { message_count: 3, unread: true }) })),
      createElement('div', { key: 'c', 'data-row': 'c' }, createElement(ConversationMeta, { row: row('c', { message_count: 1, ...open(3) }) })),
      createElement('div', { key: 'd', 'data-row': 'd' }, createElement(ConversationMeta, { row: row('d') })),
    ]),
  );
  const of = (id: string) => $(`[data-row="${id}"]`)!;
  expect(of('a').querySelector('[data-conv-count] [aria-hidden]')?.textContent).toBe('8');
  expect(of('a').querySelector('[data-conv-count]')?.textContent).toContain('8 messages');
  expect(of('a').querySelector('[data-conv-attention]')?.textContent).toBe('Needs attention');
  expect(of('a').textContent).not.toContain('Unread');
  expect(of('b').querySelector('[data-conv-attention]')).toBeNull();
  expect(of('b').textContent).toContain('Unread');
  expect(of('b').querySelector('[data-conv-count]')?.textContent).toContain('3 messages');
  expect(of('c').querySelector('[data-conv-count]')).toBeNull();
  expect(of('c').querySelector('[data-conv-attention]')?.textContent).toBe('3 decisions pending');
  expect(of('d').innerHTML).toBe('');
});

test.if(hasDom)('outside the unified list a row draws nothing extra', () => {
  draw(createElement(ConversationMeta, { row: row('a', { message_count: 8, unread: true }) }));
  expect(container!.innerHTML).toBe('');
});

test.if(hasDom)('the filter bar: each filter shows its own count, the active one is pressed, a pick filters and Clear appears only with a filter on', () => {
  const picks: string[] = [];
  const bar = (filter: 'all' | 'unread' | 'attention', project: string | null) =>
    createElement(ConversationBar, { filter, onFilter: (f) => picks.push(f), counts: COUNTS, project, onProject: () => {}, agent: null, onAgent: () => {} });
  draw(bar('all', null));
  expect($('[data-conv-filter="unread"]')!.textContent).toContain('7');
  expect($('[data-conv-filter="attention"]')!.textContent).toContain('3');
  expect($('[data-conv-filter="all"]')!.getAttribute('aria-pressed')).toBe('true');
  expect($('[data-conv-clear]')).toBeNull();
  act(() => $('[data-conv-filter="attention"]')!.click());
  expect(picks).toEqual(['attention']);
  act(() => root!.render(bar('unread', null)));
  expect($('[data-conv-filter="unread"]')!.getAttribute('aria-pressed')).toBe('true');
  expect($('[data-conv-clear]')).not.toBeNull();
  act(() => root!.render(bar('all', 'prj_a')));
  expect($('[data-conv-clear]')).not.toBeNull();
  expect($('[role="toolbar"]')!.getAttribute('aria-label')).toBe('Filter conversations');
});

test.if(hasDom)('the end of the list: loading placeholders, what is shown of how many with Load more, the last page, an empty filter, a failed read', () => {
  const base = { loaded: 40, total: 95, hasMore: true, loading: false, loadingMore: false, error: null as string | null, filtered: false, filter: 'all' as const, onClear: () => {}, onRetry: () => {} };
  let more = 0;
  draw(createElement(ConversationMore, { ...base, loaded: 0, loading: true, onMore: () => more++ }));
  expect($('[data-conv-loading]')).not.toBeNull();
  act(() => root!.render(createElement(ConversationMore, { ...base, onMore: () => more++ })));
  expect($('[data-conv-shown]')!.textContent).toBe('Showing 40 of 95 conversations');
  act(() => $('[data-conv-load-more]')!.click());
  expect(more).toBe(1);
  act(() => root!.render(createElement(ConversationMore, { ...base, loaded: 95, hasMore: false, onMore: () => {} })));
  expect($('[data-conv-shown]')!.textContent).toBe('95 conversations');
  expect($('[data-conv-load-more]')).toBeNull();
  let cleared = 0;
  act(() => root!.render(createElement(ConversationMore, { ...base, loaded: 0, total: 0, hasMore: false, filtered: true, filter: 'attention', onMore: () => {}, onClear: () => cleared++ })));
  expect($('[data-conv-empty]')!.textContent).toContain('Nothing needs your attention.');
  act(() => $('[data-conv-empty] button')!.click());
  expect(cleared).toBe(1);
  let retried = 0;
  act(() => root!.render(createElement(ConversationMore, { ...base, error: 'The list could not be read.', onMore: () => (more += 10), onRetry: () => retried++ })));
  expect($('[data-conv-error]')!.textContent).toContain('could not be read');
  // Try again reads the list again (a failed first read has no next page to ask for), and does not ask for more.
  act(() => $('[data-conv-error] button')!.click());
  expect([retried, more]).toEqual([1, 1]);
});

/** The hook's state, written to the DOM for the assertions. */
function Probe(props: { filter: 'all' | 'unread' | 'attention'; tick: number; bridge: { current: import('./app/useConversations').ConversationsState | null } }) {
  const state = useConversations({ on: true, filter: props.filter, project: null, agent: null, tick: props.tick, pageSize: 2 });
  props.bridge.current = state;
  useEffect(() => {
    document.title = state.rows.map((r) => r.thread_id).join(',');
  });
  return null;
}
const settle = async () => {
  // Longer than the hook's burst delay (150 ms), so a refresh has run.
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 40)));
};

test.if(hasDom)('the hook: a page, more on request without a repeat, the loaded pages read again in place when the Inbox changes', async () => {
  const bridge: { current: import('./app/useConversations').ConversationsState | null } = { current: null };
  answers = [
    () => page([row('t1'), row('t2')], 'c1', 4),
    () => page([row('t3'), row('t4')], null, 4),
    // The Inbox changed: t4 got a message and is on top; the loaded pages (4 rows) are read again from the top.
    () => page([row('t4'), row('t1')], 'c2', 4),
    () => page([row('t2'), row('t3')], null, 4),
  ];
  draw(createElement(Probe, { filter: 'all', tick: 1, bridge }));
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['t1', 't2']);
  expect(bridge.current!.hasMore).toBe(true);
  expect(bridge.current!.counts?.all).toBe(95);
  act(() => bridge.current!.loadMore());
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['t1', 't2', 't3', 't4']);
  expect(bridge.current!.hasMore).toBe(false);
  act(() => root!.render(createElement(Probe, { filter: 'all', tick: 2, bridge })));
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['t4', 't1', 't2', 't3']);
  expect(new Set(bridge.current!.rows.map((r) => r.thread_id)).size).toBe(4);
  expect(asked.at(-1)!.cursor).toBe('c2');
});

test.if(hasDom)('the hook: a new filter starts from the top, and the answer for the old one is dropped', async () => {
  const bridge: { current: import('./app/useConversations').ConversationsState | null } = { current: null };
  let release: (value: PageShape) => void = () => {};
  answers = [() => new Promise<PageShape>((resolve) => (release = resolve)), () => page([row('u1')], null, 1)];
  draw(createElement(Probe, { filter: 'all', tick: 1, bridge }));
  await settle();
  expect(bridge.current!.loading).toBe(true);
  act(() => root!.render(createElement(Probe, { filter: 'unread', tick: 1, bridge })));
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['u1']);
  expect(asked.map((q) => q.filter)).toEqual(['all', 'unread']);
  // The old filter's answer lands late: it changes nothing.
  release(page([row('old1'), row('old2')], null, 2));
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['u1']);
});

test.if(hasDom)('the hook: a page asked for behind rows that a refresh has since moved is dropped, so no row is skipped', async () => {
  const bridge: { current: import('./app/useConversations').ConversationsState | null } = { current: null };
  let releaseMore: (value: PageShape) => void = () => {};
  answers = [
    () => page([row('t1'), row('t2')], 'c1', 4),
    () => new Promise<PageShape>((resolve) => (releaseMore = resolve)),
    // The refresh: a message put t3 on top, so the list is t3, t1 (cursor c9).
    () => page([row('t3'), row('t1')], 'c9', 4),
  ];
  draw(createElement(Probe, { filter: 'all', tick: 1, bridge }));
  await settle();
  act(() => bridge.current!.loadMore());
  act(() => root!.render(createElement(Probe, { filter: 'all', tick: 2, bridge })));
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['t3', 't1']);
  // The page asked behind the old cursor lands now: it starts after t2, which the refreshed list no longer holds.
  releaseMore(page([row('t3'), row('t4')], null, 4));
  await settle();
  expect(bridge.current!.rows.map((r) => r.thread_id)).toEqual(['t3', 't1']);
  expect(bridge.current!.hasMore).toBe(true);
  expect(bridge.current!.loadingMore).toBe(false);
});
