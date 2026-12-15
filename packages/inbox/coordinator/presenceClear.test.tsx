/**
 * The person clears the coordinator's "since you were last here" lines (PresenceLines.tsx, coordinatorStore.ts
 * `coordinatorWrites.clear`), no server: the record set as a read would leave it, the route answered by hand. What this
 * catches: a line without its × (or one that is not a real, named, focusable button), "Clear" missing with two lines or
 * shown for one, a line that waits for the server before it goes (or does not come back with a toast when refused),
 * the greeting's "Since you were last here" tail left with no line under it, a cleared line drawn again when the
 * coordinator writes the same words, and focus dropped to the page after a key press removed a line.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { InboxToastModel } from '../components/Toast';
import type { CoordinatorLines } from './useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}
const store = (hasDom ? await import('./coordinatorStore') : {}) as typeof import('./coordinatorStore');
const ID = 'coo_01KBZ0000000000000000000C1';
const SUMMARY = ['Merged: harbor docs links, #212', 'Stuck: ledger rounding, tests red', 'Waiting on you: fern-api schema question', 'quill-docs: draft ready for a look', 'Bob Tully asked about the Studio build'];
const NO_LINES: CoordinatorLines = { lines: [], groups: [], byId: new Map() };

let root: Root | null = null;
const realFetch = globalThis.fetch;
beforeEach(() => {
  if (!hasDom) return;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  store.resetCoordinatorsForTest();
});

const coordinator = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({
  id: ID, thread_id: 'msg_chat_c1', name: 'Release week', created_at: new Date(Date.now() - 86_400_000).toISOString(), managed: [],
  summary: { text: SUMMARY.join('\n'), at: new Date(Date.now() - 3_600_000).toISOString() }, ...over,
});
const chatThread = { thread_id: 'msg_chat_c1', thread_name: 'Release week', messages: [{ id: 'msg_chat_c1', author: { kind: 'user' }, launch: { agent: 'claude-code' } }] } as unknown as InboxThread;

/** The presence as the chat draws it: the coordinator from the window's record, so a write's change shows. */
async function render(toasts: Omit<InboxToastModel, 'id'>[] = []): Promise<HTMLElement> {
  const { CoordinatorPresence } = await import('./CoordinatorPresence');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  function Live() {
    const c = store.useCoordinators().live.find((x) => x.id === ID);
    return c ? <CoordinatorPresence coordinator={c} thread={chatThread} lines={NO_LINES} onOpen={() => {}} onToast={(t) => toasts.push(t)} /> : null;
  }
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const node: ReactNode = <QueryClientProvider client={new QueryClient()}><Live /></QueryClientProvider>;
  await act(async () => root!.render(node));
  return host;
}

/** The route, answered when the test says: each write's path and lines, and a way to answer it. */
function holdWrites() {
  const sent: { path: string; lines: string[]; answer: (ok: boolean) => void }[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { lines: string[] };
      sent.push({
        path: String(input),
        lines: body.lines,
        answer: (ok) => {
          const c = coordinator({ cleared: body.lines.map((text) => ({ text, at: new Date().toISOString() })) });
          resolve(ok ? Response.json({ serverSession: 's', ok: true, coordinator: c }) : Response.json({ error: 'That coordinator has ended.', code: 'coordinator_ended' }, { status: 409 }));
        },
      });
    })) as typeof fetch;
  return sent;
}

const shownLines = (host: HTMLElement) => [...host.querySelectorAll('.ib-co-since-t')].map((el) => el.textContent);
const greeting = (host: HTMLElement) => host.querySelector('[data-co-greeting]')?.textContent ?? '';
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

test.skipIf(!hasDom)('each line has a real × button named "Clear this line", reachable by Tab; "Clear" follows two lines or more, not one', async () => {
  store.setCoordinatorsForTest(true, [coordinator()]);
  const host = await render();
  const xs = [...host.querySelectorAll<HTMLButtonElement>('.ib-co-since-l > button.ib-co-x')];
  expect(xs).toHaveLength(5);
  for (const x of xs) {
    expect(x.getAttribute('type')).toBe('button');
    expect(x.getAttribute('aria-label')).toBe('Clear this line');
    expect(x.tabIndex).toBe(0);
  }
  xs[2]!.focus();
  expectFocusOn(xs[2]!, 'the third line\'s clear button');
  // "Clear" is after the last line, inside the lines' block.
  const all = host.querySelector<HTMLButtonElement>('button.ib-co-clearall');
  expect(all?.textContent).toBe('Clear');
  expect(all?.previousElementSibling).toBe(host.querySelectorAll('.ib-co-since-l')[4]!);

  await act(async () => store.setCoordinatorsForTest(true, [coordinator({ summary: { text: SUMMARY[0]!, at: new Date().toISOString() } })]));
  expect(host.querySelectorAll('button.ib-co-x')).toHaveLength(1);
  expect(host.querySelector('button.ib-co-clearall')).toBeNull();
});

test.skipIf(!hasDom)('×: the line goes at once, before the route answers; the route is told its words; focus moves to the line now in its place', async () => {
  store.setCoordinatorsForTest(true, [coordinator()]);
  const sent = holdWrites();
  const host = await render();
  const third = host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[2]!;
  third.focus();
  // A key press (Enter or Space on a button) is a click with no pointer detail.
  await act(async () => third.click());
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[1], SUMMARY[3], SUMMARY[4]]);
  expect(sent.map((s) => [s.path, s.lines])).toEqual([[`/api/inbox/coordinators/${ID}/clear`, [SUMMARY[2]]]]);
  expectFocusOn(host.querySelectorAll('button.ib-co-x')[2]!, 'the next line\'s clear button');
  expect(document.activeElement?.closest('.ib-co-since-l')?.textContent).toContain(SUMMARY[3]!);
  await act(async () => sent[0]!.answer(true));
  await settle();
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[1], SUMMARY[3], SUMMARY[4]]);
});

test.skipIf(!hasDom)('refused: the line comes back, with the Inbox toast saying why', async () => {
  store.setCoordinatorsForTest(true, [coordinator()]);
  const sent = holdWrites();
  const toasts: Omit<InboxToastModel, 'id'>[] = [];
  const host = await render(toasts);
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[1]!.click());
  expect(shownLines(host)).not.toContain(SUMMARY[1]);
  await act(async () => sent[0]!.answer(false));
  await settle();
  expect(shownLines(host)).toEqual(SUMMARY);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatchObject({ icon: 'warn' });
  expect(`${toasts[0]!.lead} ${toasts[0]!.detail ?? ''}`).toContain('That coordinator has ended.');
});

test.skipIf(!hasDom)('two quick clears, the first refused: only its line comes back; the second stays gone, and stays once it is written', async () => {
  store.setCoordinatorsForTest(true, [coordinator()]);
  const sent = holdWrites();
  const host = await render();
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[1]!.click());
  // The fourth line is third now.
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[2]!.click());
  expect(sent.map((s) => s.lines)).toEqual([[SUMMARY[1]], [SUMMARY[3]]]);
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[2], SUMMARY[4]]);
  await act(async () => sent[0]!.answer(false));
  await settle();
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[1], SUMMARY[2], SUMMARY[4]]);
  await act(async () => sent[1]!.answer(true));
  await settle();
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[1], SUMMARY[2], SUMMARY[4]]);
});

test.skipIf(!hasDom)('a read that came while a clear was out keeps what it brought when that clear is refused', async () => {
  store.setCoordinatorsForTest(true, [coordinator()]);
  const sent = holdWrites();
  const host = await render();
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[1]!.click());
  // Meanwhile a read: another window cleared the last line.
  const at = new Date().toISOString();
  await act(async () => store.setCoordinatorsForTest(true, [coordinator({ cleared: [{ text: SUMMARY[4]!, at }] })]));
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[1], SUMMARY[2], SUMMARY[3]]);
  await act(async () => sent[0]!.answer(false));
  await settle();
  expect(shownLines(host)).toEqual([SUMMARY[0], SUMMARY[1], SUMMARY[2], SUMMARY[3]]);
});

test.skipIf(!hasDom)('"Clear": every line goes; the block is the face, the name and the greeting, without "Since you were last here"', async () => {
  store.setCoordinatorsForTest(true, [coordinator()]);
  const sent = holdWrites();
  const host = await render();
  expect(greeting(host)).toContain('Since you were last here');
  const all = host.querySelector<HTMLButtonElement>('button.ib-co-clearall')!;
  all.focus();
  await act(async () => all.click());
  expect(sent[0]!.lines).toEqual(SUMMARY);
  expect(host.querySelector('.ib-co-pres-lines')).toBeNull();
  expect(greeting(host)).toBe('Nothing needs you.');
  expect(host.querySelector('[data-co-presence]')?.getAttribute('aria-label')).toBe('Release week');
  expect(host.querySelector('.ib-co-face')).toBeNull();
  // Focus stays in the block, not dropped to the page.
  expectFocusOn(host.querySelector('[data-co-presence]'), 'the presence block');
});

test.skipIf(!hasDom)('stays cleared: the coordinator writes the same words again (another case and spacing) and the line is not drawn; new words are', async () => {
  const cleared = [{ text: 'Stuck: ledger rounding, tests red', at: new Date().toISOString() }];
  store.setCoordinatorsForTest(true, [coordinator({ cleared, summary: { text: 'stuck:  Ledger rounding, TESTS red\nStuck: ledger rounding, tests green again', at: new Date().toISOString() } })]);
  const host = await render();
  expect(shownLines(host)).toEqual(['Stuck: ledger rounding, tests green again']);
  // Only cleared lines in the summary: nothing under the greeting, and no tail.
  await act(async () => store.setCoordinatorsForTest(true, [coordinator({ cleared, summary: { text: 'Stuck: ledger rounding, tests red', at: new Date().toISOString() } })]));
  expect(host.querySelector('.ib-co-pres-lines')).toBeNull();
  expect(greeting(host)).not.toContain('Since you were last here');
});

test.skipIf(!hasDom)("only the agent’s list items draw markers and a clear still follows the words without a marker", async () => {
  const text = ['- Merged: harbor docs links, #212', '* Stuck: ledger rounding, tests red', '1. Waiting on you: fern-api schema question'].join('\n');
  const cleared = [{ text: 'Waiting on you: fern-api schema question', at: new Date().toISOString() }];
  store.setCoordinatorsForTest(true, [coordinator({ cleared, summary: { text, at: new Date().toISOString() } })]);
  const sent = holdWrites();
  const host = await render();
  expect(host.querySelectorAll('.ib-co-since-t [data-rich-list-level]')).toHaveLength(2);
  expect(shownLines(host)[0]).toContain('Merged: harbor docs links, #212');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[0]!.click());
  expect(shownLines(host)).toHaveLength(1);
  expect(shownLines(host)[0]).toContain('Stuck: ledger rounding, tests red');
  // The summary still holds the marker; the line stays hidden once the record has the clear the route was sent.
  await act(async () => store.setCoordinatorsForTest(true, [coordinator({ cleared: [...cleared, { text: sent[0]!.lines[0]!, at: new Date().toISOString() }], summary: { text, at: new Date().toISOString() } })]));
  expect(shownLines(host)).toHaveLength(1);
  expect(shownLines(host)[0]).toContain('Stuck: ledger rounding, tests red');
});

test.skipIf(!hasDom)('Recap renders Markdown safely and keeps plain lines separate without decorating them', async () => {
  const text = '**Build failed**\nSee [the log](https://example.org/log) and `ci`\n[unsafe](javascript:alert(1))';
  store.setCoordinatorsForTest(true, [coordinator({ summary: { text, at: new Date().toISOString() } })]);
  const host = await render();
  expect(shownLines(host)).toHaveLength(3);
  expect(host.querySelector('.ib-co-since-t strong')?.textContent).toBe('Build failed');
  expect(host.querySelector('.ib-co-since-t code')?.textContent).toBe('ci');
  expect(host.querySelector('.ib-co-since-t a')?.getAttribute('href')).toBe('https://example.org/log');
  expect(host.querySelector('a[href^="javascript:"], .ib-co-dot, .ib-co-since-t [data-rich-list-level]')).toBeNull();
});

test.skipIf(!hasDom)('a Markdown table stays together and clearing it leaves the plain update above', async () => {
  const rows = ['| Project | State |', '| --- | --- |', '| Harbor | Ready |'];
  const text = ['Builds', ...rows].join('\n');
  store.setCoordinatorsForTest(true, [coordinator({ summary: { text, at: new Date().toISOString() } })]);
  const sent = holdWrites();
  const host = await render();
  expect(host.querySelector('.ib-co-since-t table')?.textContent).toContain('Harbor');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[1]!.click());
  expect(sent[0]!.lines).toEqual(rows);
  expect(shownLines(host)).toEqual(['Builds']);
});

test.skipIf(!hasDom)('numbered items share the Markdown sequence and clear by their original source', async () => {
  const text = '1. Check the build\n1. Ship it';
  store.setCoordinatorsForTest(true, [coordinator({ summary: { text, at: new Date().toISOString() } })]);
  const sent = holdWrites();
  const host = await render();
  expect(shownLines(host)[1]).toContain('2.');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button.ib-co-x')[1]!.click());
  expect(sent[0]!.lines).toEqual(['1. Ship it']);
  expect(shownLines(host)).toHaveLength(1);
});

test.skipIf(!hasDom)('Markdown references resolve across blank lines in the summary', async () => {
  const text = 'See [the log][build]\n\n[build]: https://example.org/build';
  store.setCoordinatorsForTest(true, [coordinator({ summary: { text, at: new Date().toISOString() } })]);
  const host = await render();
  expect(host.querySelector('.ib-co-since-t a')?.getAttribute('href')).toBe('https://example.org/build');
});
