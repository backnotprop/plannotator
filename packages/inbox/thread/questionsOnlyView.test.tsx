/**
 * Only the questions (thread/QuestionsOnly.tsx): the switch leaves the thread's question cards, all together, in place
 * of its messages. The cards are the thread's own, so a pick there is the thread's draft; the way to a message lands on
 * its card in the thread; turning the view off puts the thread back where it was.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-08T06:00:00.000Z' };
const AGENT = { kind: 'agent' as const, host: 'claude-code', session: 'harbor-release-notes', name: null };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DP1';
const M2 = 'msg_01M4H6G73M9H3Z32T859E72DP2';
const M3 = 'msg_01M4H6G73M9H3Z32T859E72DP3';
const PROSE = 'The nightly build is green on all four platforms.';
const ask = (prompt: string, a: string, b: string) => [':::question', prompt, '', `- [ ] ${a}`, `- [ ] ${b}`, ':::'].join('\n');
const BODY1 = [PROSE, '', ask('Ship the changelog change in 0.9?', 'Ship it in 0.9', 'Hold it for 0.10'), '', ask('Sign with the studio key?', 'Studio key', 'Laptop key')].join('\n');
const BODY3 = ['The Homebrew formula is ready for review.', '', ask('Rename the export flag?', 'Rename it', 'Keep the old name')].join('\n');

function records(body: string, message: string, sent: readonly number[] = []): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map((q, i) => ({
    key: q.key,
    position: q.position,
    kind: q.kind,
    prompt: q.prompt,
    context: q.parsed.context,
    choices: q.parsed.choices,
    recommendation: null,
    suggested_text: null,
    stopped: q.stopped,
    holds_up: q.holds_up,
    asked_by_agent_id: AGENT.session,
    orphaned: false,
    state: sent.includes(i) ? 'sent' : 'open',
    answer: sent.includes(i) ? { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [q.parsed.choices[0]!.label] } : null,
    revision: sent.includes(i) ? 1 : 0,
    sent_revision: sent.includes(i) ? 1 : 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: sent.includes(i) ? M2 : null,
    message_id: message,
    superseded_by: null,
  })) as InboxQuestion[];
}
const KEYS1 = records(BODY1, M1).map((q) => q.key);
const KEY3 = records(BODY3, M3)[0]!.key;

function msg(id: string, body: string, at: string, author: InboxMessageWire['author'] = AGENT, questions: InboxQuestion[] = []): InboxMessageWire {
  return { id, project_id: PROJECT.id, thread_id: M1, reply_to: id === M1 ? null : M1, author, subject: id === M1 ? 'Harbor 0.9 release notes' : null, body, created_at: at, resolved_at: null, idempotency_key: null, seq: 1, questions } as unknown as InboxMessageWire;
}

/** M1 asks two questions (the second answered and sent), the person replies, M3 asks one more. `allSent`: every one sent. */
function thread(allSent = false): InboxThread {
  return {
    thread_id: M1,
    project: PROJECT,
    subject: 'Harbor 0.9 release notes',
    thread_name: null,
    resolved_at: null,
    messages: [
      msg(M1, BODY1, '2026-12-08T07:00:00.000Z', AGENT, records(BODY1, M1, allSent ? [0, 1] : [1])),
      msg(M2, 'Thanks, keep going with the formula.', '2026-12-08T07:10:00.000Z', { kind: 'person' } as InboxMessageWire['author']),
      msg(M3, BODY3, '2026-12-08T07:20:00.000Z', AGENT, records(BODY3, M3, allSent ? [0] : [])),
    ],
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let picks: { url: string; body: { questions: { key: string; answer: { selected: string[] } | null }[] } }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  picks = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.endsWith('/picks') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      picks.push({ url: path, body });
      // The store's answer: the message's questions, this one picked (a draft, not sent).
      const [message, own] = path.includes(M3) ? [M3, BODY3] : [M1, BODY1];
      const saved = records(own, message, message === M1 ? [1] : []).map((q) => (q.key === body.questions[0].key ? { ...q, state: 'picked', answer: body.questions[0].answer, revision: 1 } : q));
      return Response.json({ message_id: message, questions: saved, reply: null });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

async function render(t: InboxThread, phone = false) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ThreadPane thread={t} phone={phone} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  });
  await settle();
  return host;
}

const body = (el: HTMLElement) => el.querySelector<HTMLElement>('.ib-pbody:not([data-questions-only])')!;
const view = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-questions-only]');
const viewKeys = (el: HTMLElement) => [...view(el)!.querySelectorAll('[data-question-key]')].map((card) => card.getAttribute('data-question-key'));
async function press(target: HTMLElement | null) {
  await act(async () => target!.click());
  await settle();
}
const toggle = (el: HTMLElement) => press(el.querySelector<HTMLElement>('[data-questions-only-switch]'));

test.skipIf(!hasDom)('only the cards remain: the open ones in thread order, the answered ones after them behind one fold', async () => {
  const el = await render(thread());
  expect(body(el).textContent).toContain(PROSE);
  await toggle(el);
  expect(body(el).hidden).toBe(true);
  expect(view(el)!.textContent).not.toContain(PROSE);
  expect(view(el)!.textContent).not.toContain('keep going with the formula');
  expect(viewKeys(el)).toEqual([KEYS1[0], KEY3]);
  await press(view(el)!.querySelector('[data-qo-done-fold] button'));
  expect(viewKeys(el)).toEqual([KEYS1[0], KEY3, KEYS1[1]]);
  // The thread's header and foot stay.
  expect(el.querySelector('[data-reply-button]')).not.toBeNull();
  await toggle(el);
  expect(view(el)).toBeNull();
  expect(body(el).hidden).toBe(false);
});

test.skipIf(!hasDom)('a pick in the view is the thread draft: the same pick saved, the thread card holds it', async () => {
  const el = await render(thread());
  await toggle(el);
  const row = [...view(el)!.querySelectorAll<HTMLElement>('[data-question-option]')].find((r) => r.textContent?.includes('Rename it'))!;
  await press(row.querySelector<HTMLInputElement>('input'));
  expect(picks.map((p) => [p.url, p.body.questions[0]!.key, p.body.questions[0]!.answer?.selected])).toEqual([[`/api/inbox/messages/${M3}/picks`, KEY3, ['Rename it']]]);
  await toggle(el);
  const card = body(el).querySelector(`[data-message-id="${M3}"] [data-question-key="${KEY3}"]`)!;
  expect(card.querySelector<HTMLInputElement>('input:checked')?.closest('[data-question-option]')?.textContent).toContain('Rename it');
});

test.skipIf(!hasDom)('Show in thread turns the view off and lands on that card in the thread', async () => {
  const el = await render(thread());
  await toggle(el);
  await press(view(el)!.querySelector<HTMLElement>(`[data-qo-message="${M3}"] [data-qo-jump]`));
  await settle();
  expect(view(el)).toBeNull();
  expectFocusOn(body(el).querySelector(`[data-message-id="${M3}"] [data-question-key="${KEY3}"]`), 'the card in the thread');
});

test.skipIf(!hasDom)('turning the view off puts the thread back at the scroll it had', async () => {
  const el = await render(thread());
  const scroller = body(el);
  // happy-dom lays nothing out: keep the scroll as a browser would, and forget it while hidden as WebKit does.
  let top = 0;
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = v) });
  top = 640;
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  await toggle(el);
  top = 0;
  await toggle(el);
  expect(top).toBe(640);
});

test.skipIf(!hasDom)('nothing waits: the view says so, the answered ones one fold away', async () => {
  const el = await render(thread(true));
  await toggle(el);
  expect(view(el)!.querySelector('[data-qo-empty]')).not.toBeNull();
  expect(viewKeys(el)).toEqual([]);
  await press(view(el)!.querySelector('[data-qo-done-fold] button'));
  expect(viewKeys(el)).toEqual([...KEYS1, KEY3]);
});

test.skipIf(!hasDom)('on a phone: the switch is in the bar, the cards answer, the way back and the foot stay', async () => {
  const el = await render(thread(), true);
  expect(el.querySelector('.ib-phead [data-questions-only-switch]')).not.toBeNull();
  await toggle(el);
  expect(viewKeys(el)).toEqual([KEYS1[0], KEY3]);
  expect(el.querySelector('[data-phone-back]')).not.toBeNull();
  expect(el.querySelector('[data-reply-button]')).not.toBeNull();
  const row = [...view(el)!.querySelectorAll<HTMLElement>('[data-question-option]')].find((r) => r.textContent?.includes('Ship it in 0.9'))!;
  await press(row.querySelector<HTMLInputElement>('input'));
  expect(picks.map((p) => p.body.questions[0]!.key)).toEqual([KEYS1[0]]);
});

test.skipIf(!hasDom)('a thread where no agent asked anything has no switch', async () => {
  const plain: InboxThread = { ...thread(), messages: [msg(M1, PROSE, '2026-12-08T07:00:00.000Z')] };
  const el = await render(plain);
  expect(el.querySelector('[data-questions-only-switch]')).toBeNull();
});
