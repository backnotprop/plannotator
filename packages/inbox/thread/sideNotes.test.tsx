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
let postedTo: string[] = [];
/** A reply waits for this before it is answered. */
let held: Promise<void> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  sent = [];
  postedTo = [];
  held = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      sent.push(JSON.parse(String(init.body)));
      postedTo.push(path);
      await held;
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

/** Draws the thread, or draws a later read of it over the one before. */
async function render(thread: InboxThread, coordinatorChat = false) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<div className="pn-inbox"><ThreadPane coordinatorChat={coordinatorChat} thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={false} /></div>));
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
const orderIn = (el: HTMLElement) => [...el.querySelectorAll('[data-message-article], [data-side-note]')].map((e) => e.getAttribute('data-message-article') ?? 'note');
/** Reply in the note, these words, and Send. */
const answerNote = async (el: HTMLElement, words: string) => {
  await press(noteIn(el), 'Learn more');
  await press(noteIn(el), 'Reply');
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  act(() => el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')!.click());
  await settle();
  await settle();
};

test.skipIf(!hasDom)('the note stands where it came, after the message before it, and Learn more opens its explanation there', async () => {
  const el = await render(threadOf(FIRST, NEXT));
  expect(orderIn(el)).toEqual([M1, 'note', M2]);
  expect(noteIn(el).textContent).toContain('The import now skips rows without a date.');
  expect(noteIn(el).textContent).not.toContain('says how many');
  await press(noteIn(el), 'Learn more');
  expect(noteIn(el).textContent).toContain('Nothing in the summary says how many.');
});

// Before any test that sends: the single keys rest for a moment after a Send (shortcuts/guards.ts).
test.skipIf(!hasDom)('N puts the focus on a new note, in a thread of one message too', async () => {
  const el = await render(threadOf({ ...FIRST, person_seen_seq: 1 }));
  act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true })));
  expect(document.activeElement).toBe(noteIn(el));
});

test.skipIf(!hasDom)('Reply in the note names the note in the box, and the reply carries it', async () => {
  const el = await render(threadOf(FIRST, NEXT));
  await press(noteIn(el), 'Learn more');
  await press(noteIn(el), 'Reply');
  expect(el.querySelector('[data-reply-quote]')?.textContent).toContain('The import now skips rows without a date.');
  await press(noteIn(el), 'Show less');
  await answerNote(el, 'Add the count.');
  expect(sent).toMatchObject([{ words: 'Add the count.', quote: { of: M1, note: NOTE.id } }]);
});

test.skipIf(!hasDom)('the message a note stands after is not drawn (taken back, or a coordinator chat\'s own): the reply still quotes the note', async () => {
  const el = await render(threadOf({ ...FIRST, side_notes: [{ ...NOTE, after: 'msg_01M4H7CCCCCCCCCCCCCCCCCCCC' }] }, NEXT));
  await answerNote(el, 'Add the count.');
  expect(sent).toMatchObject([{ quote: { of: M1, note: NOTE.id } }]);
});

test.skipIf(!hasDom)('with two agents in the thread, Reply in a note goes to the agent the note is about, not to the one that wrote last', async () => {
  const other = message(M2, 3, 'I checked the totals.', { author: { kind: 'agent', host: 'codex', session: 'ses_b', name: null } });
  const el = await render(threadOf(FIRST, other));
  await answerNote(el, 'Add the count.');
  expect(postedTo).toEqual([expect.stringContaining(`/messages/${M1}/reply`)]);
});

test.skipIf(!hasDom)('an explanation the person opened stays open when the next message comes, and the news says both', async () => {
  const later: InboxSideNote = { ...NOTE, id: 'ses_a:2', seq: 4, after: M2, at: '2026-12-27T10:09:00.000Z', line: 'Two rows had no amount.' };
  const el = await render(threadOf(FIRST));
  await press(noteIn(el), 'Learn more');
  const drawn = noteIn(el);
  await render(threadOf({ ...FIRST, side_notes: [NOTE, later] }, NEXT));
  expect(orderIn(el)).toEqual([M1, 'note', M2, 'note']);
  expect(noteIn(el)).toBe(drawn);
  expect(drawn.textContent).toContain('Nothing in the summary says how many.');
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
  expect(el.querySelector('[data-fold-live]')!.textContent).toBe('New message from Claude Code. New note. Heads up: Two rows had no amount.');
});

test.skipIf(!hasDom)('a reply on its way stands under the note it answers', async () => {
  held = new Promise(() => {});
  const el = await render(threadOf(FIRST));
  await answerNote(el, 'Add the count.');
  const order = orderIn(el);
  expect(order.slice(0, 2)).toEqual([M1, 'note']);
  expect(order).toHaveLength(3);
});

test.skipIf(!hasDom)("a sent reply's quote line puts the focus on the note", async () => {
  const reply = message('msg_01M4H7BBBBBBBBBBBBBBBBBBBB', 4, 'Add the count.', { author: { kind: 'person' }, quote: { of: M1, note: NOTE.id } });
  const el = await render(threadOf(FIRST, NEXT, reply));
  act(() => el.querySelector<HTMLElement>('[data-sent-quote] button, button[data-sent-quote]')!.click());
  await settle();
  expect(document.activeElement).toBe(noteIn(el));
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
