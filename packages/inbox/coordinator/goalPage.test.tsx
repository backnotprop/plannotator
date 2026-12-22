/**
 * A goal's page (GoalPage.tsx), rendered on its own. What this catches: a link whose thread is gone, a pull request of a
 * shared thread credited to a goal nobody linked it to, a state or release that is not known said as if it were, a
 * release named while part of the work is in none, and a picture that cannot be read still offered.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxThread, InboxThreadPullState } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorAskDetails } from '../../shared/inbox/coordinator-types';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  globalThis.fetch = realFetch;
  (await import('./goalPulls')).resetGoalPullsForTest();
});

const key = (n: number) => `github.com/backnotprop/plannotator#${n}`;
const url = (n: number) => `https://github.com/backnotprop/plannotator/pull/${n}`;
const row = (id: string, name: string, pulls: [number, InboxThreadPullState][] = []) => {
  const items = pulls.map(([n, state]) => ({ key: key(n), state }));
  return { thread_id: id, thread_name: name, subject: name, ...(items.length ? { pulls: { count: items.length, headline: items[0], items } } : {}) } as unknown as InboxListRow;
};
const line = (r: InboxListRow) => ({ id: r.thread_id, row: r, entry: { thread_id: r.thread_id }, machine: null, place: { group: 'working' },
  thread: { agent: { key: r.thread_id, name: 'Claude Code', host: 'claude-code' } } }) as unknown as CoordinatorLine;
const chat = { thread_id: 'msg_chat', messages: [{ id: 'msg_said', thread_id: 'msg_chat', author: { kind: 'person' }, body: 'Give me three sizes. And fill the width.', created_at: new Date().toISOString() }] } as unknown as InboxThread;
const base: InboxCoordinatorAsk = { key: 'grid', name: 'Three sizes', state: 'complete', message_id: 'msg_said' };

async function page(goal: Partial<InboxCoordinatorAsk>, rows: InboxListRow[], others: InboxCoordinatorAsk[] = [], releases: Record<number, string> = {}, lineOf: Record<string, object> = {}, note?: InboxCoordinatorAskDetails) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { GoalPage } = await import('./GoalPage');
  const client = new QueryClient();
  client.setQueryData(['inbox', 'list'], { sections: [{ threads: rows }] });
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    if (String(input).includes('/asks?')) return Response.json({ details: note ? { grid: note } : {} });
    const id = /threads\/(\w+)\/pulls/.exec(String(input))?.[1];
    const items = rows.find((r) => r.thread_id === id)?.pulls?.items ?? [];
    return Response.json({ pulls: items.map((pull) => {
      const n = Number(pull.key.split('#')[1]);
      return { pull: pull.key, url: url(n), label: `#${n}`, title: `Change ${n}`, state: pull.state, release: releases[n] };
    }) });
  }, { preconnect: realFetch.preconnect });
  const ask = { ...base, ...goal };
  const jumped: string[] = [];
  const opened: unknown[] = [];
  const byId = new Map(rows.filter((r) => r.thread_id !== 'msg_chat').map((r) => [r.thread_id, { ...line(r), ...lineOf[r.thread_id] } as CoordinatorLine]));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}>
    <GoalPage coordinator={{ id: 'co', managed: [], asks: [ask, ...others] } as unknown as InboxCoordinator} goal={ask} chat={chat} lines={{ byId } as unknown as CoordinatorLines} active
      jump={(id) => jumped.push(id)} open={(target) => opened.push(target)} />
  </QueryClientProvider>));
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return { jumped, opened, text: () => host!.textContent!, links: () => [...host!.querySelectorAll<HTMLElement>('.ib-goal-link')] };
}

test.skipIf(!hasDom)('a finished goal: their words lead to the chat, its own pull requests are named with the release they are in', async () => {
  const p = await page({ quote: 'three sizes', result: { text: 'The grid has three sizes.', media: [] }, threads: ['msg_grid'] },
    [row('msg_grid', 'Grid sizes', [[12, 'merged'], [14, 'merged'], [13, 'closed']])], [], { 12: 'v0.29.9', 14: 'v0.29.10' });
  expect(p.text()).toContain('The grid has three sizes.');
  expect(p.text()).not.toContain('fill the width');
  expect(p.links().map((a) => a.textContent)).toEqual(['#12 Change 12In 0.29.9', '#14 Change 14In 0.29.10', 'Claude CodeGrid sizesClaude Code · Working']);
  // The release that has all of it.
  expect(host!.querySelector<HTMLAnchorElement>('.ib-goal-release')!.href).toBe('https://github.com/backnotprop/plannotator/releases/tag/v0.29.10');
  act(() => host!.querySelector<HTMLButtonElement>('[data-goal-source]')!.click());
  act(() => p.links()[2]!.click());
  expect([p.jumped, p.opened]).toEqual([['msg_said'], [{ id: 'msg_grid' }]]);
});

test.skipIf(!hasDom)('what is gone or not known is left out: a thread, its file, a state, a release, another goal’s pull request', async () => {
  const p = await page({
    threads: ['msg_both', 'msg_gone'],
    links: [
      { kind: 'file', thread_id: 'msg_gone', message_id: 'msg_x', attachment_id: 'att_1', name: 'Gone page', page: true },
      { kind: 'message', thread_id: 'msg_chat', message_id: 'msg_never', name: 'Gone message' },
      { kind: 'file', thread_id: 'msg_both', message_id: 'msg_y', attachment_id: 'att_2', name: 'Size comparison', page: true },
      { kind: 'pull', pull: key(12), url: url(12) },
      { kind: 'pull', pull: key(99), url: url(99), name: 'On no thread' },
    ],
  }, [row('msg_both', 'Two goals', [[12, 'merged'], [20, 'merged']])], [{ ...base, key: 'other', threads: ['msg_both'] }], { 12: 'v0.29.9' });
  expect(p.links().map((a) => a.textContent)).toEqual(['Size comparison', '#12 Change 12In 0.29.9', '#99 On no thread', 'Claude CodeTwo goalsClaude Code · Working']);
  expect(p.text()).not.toMatch(/unknown|not known|unavailable|What was done|Out in/i);
});

test.skipIf(!hasDom)('an unfinished goal says where it stands, and where each of its threads is: an idle one is not said to be at work', async () => {
  const p = await page({ state: 'in-progress', now: { text: 'Two sizes work.', at: '' }, threads: ['msg_grid', 'msg_rest', 'msg_in'] },
    [row('msg_grid', 'Grid sizes'), row('msg_rest', 'Research'), row('msg_in', 'Words')], [], {}, { msg_rest: { entry: { quiet_at: 'x' } }, msg_in: { place: { group: 'merged' } } });
  expect(p.text()).toContain('Two sizes work.');
  expect(p.links().map((a) => a.querySelector('em')!.textContent)).toEqual(['Claude Code · Working', 'Claude Code · Quiet', 'Claude Code · Done']);
  expect(p.text()).not.toContain('is on it');
  act(() => root!.unmount());
  const open = await page({ state: 'open' }, []);
  expect(open.text()).toContain('No one is on it yet');
  expect(open.links()).toEqual([]);
  act(() => root!.unmount());
  const paused = await page({ state: 'open', paused: { why: 'After team accounts.', at: '' }, now: { text: 'Two sizes work.', at: '' } }, []);
  expect(paused.text()).toContain('PausedAfter team accounts.NowTwo sizes work.');
  expect(paused.text()).not.toContain('No one is on it');
});

test.skipIf(!hasDom)('the conversation in short: each statement leads to the messages it comes from, never shows an id, drops one whose thread is gone, and says their words once', async () => {
  const at = new Date().toISOString();
  const text = 'You want three sizes. [msg_said]\n\n- Mini was held back until it scrolled well. [msg_said, msg_slow, msg_also, msg_fast, msg_lost]\nLeft: the phone.';
  const from = [
    { message_id: 'msg_said', thread_id: 'msg_chat', at },
    { message_id: 'msg_slow', thread_id: 'msg_grid', at, who: 'Codex' },
    { message_id: 'msg_also', thread_id: 'msg_grid', at, who: 'Codex' },
    { message_id: 'msg_fast', thread_id: 'msg_grid', at, who: 'Coordinator' },
    { message_id: 'msg_lost', thread_id: 'msg_gone', at, who: 'Codex' },
  ];
  const said = () => [...host!.querySelectorAll('.ib-goal-line')].map((line) => [line.querySelector('.ib-goal-lead')?.textContent ?? '', line.querySelector('[dir]')!.textContent,
    [...line.querySelectorAll('button')].map((b) => /: (\w+),/.exec(b.textContent!)![1])]);
  const p = await page({ state: 'in-progress', details_at: at, threads: ['msg_grid'] }, [row('msg_grid', 'Grid sizes')], [], {}, {}, { text, at, from });
  // Their words are on the page, so the line that only says them again is not.
  expect(said()).toEqual([['', 'Mini was held back until it scrolled well.', ['You', 'Codex', 'Coordinator']], ['Left', 'The phone.', []]]);
  expect(p.text().match(/three sizes/g)).toHaveLength(1);
  expect(p.text()).not.toContain('msg_');
  act(() => host!.querySelector<HTMLButtonElement>('[data-goal-from="msg_said"]')!.click());
  act(() => host!.querySelector<HTMLButtonElement>('[data-goal-from="msg_fast"]')!.click());
  expect([p.jumped, p.opened]).toEqual([['msg_said'], [{ id: 'msg_grid', messageId: 'msg_fast' }]]);
  act(() => root!.unmount());
  // Without their message here, the line stays.
  await page({ state: 'in-progress', details_at: at, message_id: 'msg_elsewhere', threads: ['msg_grid'] }, [row('msg_grid', 'Grid sizes')], [], {}, {}, { text, at, from });
  expect(said()[0]![1]).toBe('You want three sizes.');
});

test.skipIf(!hasDom)('pictures: a finished goal opens on how it is now, and one that cannot be read is not offered', async () => {
  const shot = (id: string, name: string) => ({ id, name, kind: 'image' as const, thread_id: 'msg_chat' });
  // No picture loads here; only the one below is lost.
  const unread = (event: Event) => { if (event.target !== lost) event.stopPropagation(); };
  let lost: Element | null = null;
  window.addEventListener('error', unread, true);
  await page({ pictures: [shot('att_a', 'Before'), shot('att_b', 'Now'), shot('att_c', 'Mini')] }, []);
  const names = () => [...host!.querySelectorAll('.ib-goal-switch button')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''));
  expect(names()).toEqual(['Before', 'Now*', 'Mini']);
  act(() => host!.querySelectorAll<HTMLButtonElement>('.ib-goal-switch button')[2]!.click());
  expect(host!.querySelector('img')!.src).toContain('/attachments/att_c/image');
  lost = host!.querySelector('img');
  act(() => { lost!.dispatchEvent(new Event('error')); });
  expect(names()).toEqual(['Before', 'Now*']);
  window.removeEventListener('error', unread, true);
});

test.skipIf(!hasDom)('a picture drawn by its kept bytes opens in a new tab by the file’s address, never the hash kept for good', async () => {
  const { GoalPicture } = await import('./GoalResult');
  const drawn = `/api/inbox/attachments/att_c/image?version=sent&h=${'a'.repeat(64)}`;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<GoalPicture src={drawn} alt="Now" />));
  expect(host.querySelector('img')!.getAttribute('src')).toBe(drawn);
  expect(host.querySelector('a')!.getAttribute('href')).toBe('/api/inbox/attachments/att_c/image?version=sent');
});
