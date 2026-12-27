/**
 * Claude Code's "You should know" notes in the open thread (issue #6574). What regresses: the note out of its place in
 * the conversation, its explanation unreachable, a Reply that does not say which note it answers, and a note on screen
 * that never stops being new (or stops before the person was shown it).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxSideNote } from '@plannotator/core/inbox-folding';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { resetLoneInboxQueryClientForTests } from '../data/client';
import { latestAgentSeq, lookThrough, unseenArrivals } from '../seenOnSight';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing', root: '/work/billing', created_at: '2026-12-27T10:00:00.000Z' };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_a', name: null };
const NOTE: InboxSideNote = {
  id: 'ses_a:1798408619213', seq: 2, at: '2026-12-27T10:05:00.000Z', after: M1, host: 'claude-code', session: 'ses_a',
  label: 'Heads up', line: 'The import now skips rows without a date.', explanation: 'Nothing in the **summary** says how many.',
};
const message = (id: string, seq: number, body: string, extra: Partial<InboxMessageWire> = {}): InboxMessageWire => ({
  id, seq, project_id: PROJECT.id, thread_id: M1, reply_to: id === M1 ? null : M1, author: CLAUDE, subject: id === M1 ? 'The import' : null, body,
  created_at: `2026-12-27T10:0${seq}:00.000Z`, resolved_at: null, idempotency_key: null, wakes: true, ...extra,
});
const FIRST = message(M1, 1, 'Started on the import.', { side_notes: [NOTE], person_seen_seq: 9 });
const NEXT = message(M2, 3, 'The import is done.');
const threadOf = (...messages: InboxMessageWire[]): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'The import', thread_name: null, resolved_at: null, messages });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let sent: Record<string, unknown>[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ reply: {}, questions: [], replayed: false });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: null, sessions: [] });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  resetLoneInboxQueryClientForTests();
  root = host = null;
  globalThis.fetch = savedFetch;
});

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function render(thread: InboxThread, coordinatorChat = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<div className="pn-inbox"><ThreadPane coordinatorChat={coordinatorChat} thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={false} /></div>);
  });
  await settle();
  await settle();
  return host;
}

const press = async (el: Element, text: string) => {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  act(() => found.click());
  await settle();
};
const noteIn = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-side-note]')!;

test.skipIf(!hasDom)('the note stands where it came, after the message before it, and Learn more opens its explanation there', async () => {
  const el = await render(threadOf(FIRST, NEXT));
  const order = [...el.querySelectorAll('[data-message-article], [data-side-note]')].map((e) => e.getAttribute('data-message-article') ?? 'note');
  expect(order).toEqual([M1, 'note', M2]);
  expect(noteIn(el).textContent).toContain('The import now skips rows without a date.');
  expect(noteIn(el).textContent).not.toContain('says how many');
  await press(noteIn(el), 'Learn more');
  expect(noteIn(el).textContent).toContain('Nothing in the summary says how many.');
});

test.skipIf(!hasDom)('Reply in the note names the note in the box, and the reply carries it', async () => {
  const el = await render(threadOf(FIRST, NEXT));
  await press(noteIn(el), 'Learn more');
  await press(noteIn(el), 'Reply');
  expect(el.querySelector('[data-reply-quote]')?.textContent).toContain('The import now skips rows without a date.');
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Add the count.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  act(() => el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')!.click());
  await settle();
  await settle();
  expect(sent).toMatchObject([{ words: 'Add the count.', quote: { of: M1, note: NOTE.id } }]);
});

for (const chat of [false, true]) test.skipIf(!hasDom)(`a sent reply to a note shows the note, not the message it stood after${chat ? ', in a coordinator chat' : ''}`, async () => {
  const reply = message('msg_01M4H7BBBBBBBBBBBBBBBBBBBB', 4, 'Add the count.', { author: { kind: 'person' }, quote: { of: M1, note: NOTE.id } });
  const line = (await render(threadOf(FIRST, NEXT, reply), chat)).querySelector('[data-sent-quote]');
  expect(line?.textContent).toContain('The import now skips rows without a date.');
  expect(line?.textContent).not.toContain('Started on the import.');
});

test('a look covers the notes it showed, and never a note or a message the person was not shown', () => {
  expect(latestAgentSeq({ messages: [FIRST] })).toBe(2);
  const waiting = unseenArrivals([FIRST, NEXT], 1);
  expect(waiting.map((one) => one.id)).toEqual([NOTE.id, M2]);
  expect(lookThrough(waiting, new Set([M2]))).toBeNull();
  expect(lookThrough(waiting, new Set([NOTE.id]))).toBe(2);
  expect(unseenArrivals([FIRST, NEXT], 3)).toEqual([]);
});
