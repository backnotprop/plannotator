/**
 * The thumbs-up lives on the message, not the thread's foot (the owner's pick "A · On the message", 2026-12-18), on the
 * real ThreadPane. Failures to catch: a 👍 or a hold left on the foot; the newest message's face not reachable by Tab,
 * unnamed or hidden from a screen reader; Enter not landing on 👍; a keyboard pick or Escape dropping focus to the page;
 * a second 👍 not taking the reaction back.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { resetSavedReactionsForTests } = await import('./reactions');

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing-svc', root: '/work/billing', created_at: '2026-11-07T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const M1 = 'msg_01M6FACEKEYS000000000000001';

const THREAD: InboxThread = {
  thread_id: M1,
  project: PROJECT,
  subject: 'Retry',
  thread_name: null,
  resolved_at: null,
  messages: [
    {
      id: M1,
      project_id: PROJECT.id,
      thread_id: M1,
      reply_to: null,
      author: AGENT,
      subject: 'Retry',
      body: 'The retry now keeps the same key. Tests pass.',
      created_at: '2026-11-07T10:15:00.000Z',
      resolved_at: null,
      idempotency_key: null,
      seq: 1,
    },
  ],
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let acks: unknown[][] = [];

beforeEach(() => {
  if (!hasDom) return;
  acks = [];
  resetSavedReactionsForTests([{ emoji: '🚀', label: 'Ship it' }]);
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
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
  resetSavedReactionsForTests();
  document.body.innerHTML = '';
});

const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

async function render(phone: boolean, thread: InboxThread = THREAD) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ThreadPane
        thread={thread}
        sent={null}
        phone={phone}
        onQuestions={() => {}}
        onChanged={async () => {}}
        onClose={() => {}}
        file={null}
        onOpenFile={() => {}}
        onOpenGuide={() => {}}
        onAck={(id, on, _agent, reaction) => acks.push([id, on, reaction ?? null])}
      />,
    );
  });
  await wait(20);
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const footButtons = () => [...document.querySelectorAll('.ib-pfoot [data-foot-buttons] button')].map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
const face = () => $(`[data-react-face="${M1}"]`) as HTMLButtonElement;
const strip = () => $(`[data-react-strip="${M1}"]`);
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const touch = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType: 'touch', clientX: 20, clientY: 20 });

test.skipIf(!hasDom)('the foot is Reply alone, on a computer and a phone; a phone\'s Reply held is a plain tap that opens the reply box', async () => {
  await render(false);
  expect(footButtons()).toEqual(['Reply']);
  expect($('.ib-pfoot [data-ack]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  await render(true);
  expect(footButtons()).toEqual(['Reply']);
  const reply = $('[data-reply-button]')!;
  await act(async () => void reply.dispatchEvent(touch('pointerdown')));
  await wait(600);
  await act(async () => {
    reply.dispatchEvent(touch('pointerup'));
    reply.click();
  });
  await wait(60);
  expect($('[data-reaction-tray]')).toBeNull();
  expect($('.ib-rbox')).not.toBeNull();
});

test.skipIf(!hasDom)('by keyboard: Tab reaches the face after Reply; Enter puts focus on 👍; Enter reacts and focus is back on the face; again takes it back', async () => {
  await render(false);
  const f = face();
  expect(f.getAttribute('aria-label')).toBe('React');
  expect(f.hasAttribute('aria-hidden')).toBe(false);
  expect(f.tabIndex).toBe(0);
  // Tab order in the head: Reply, then the face, then ⋯.
  const head = [...f.closest('.ib-fl-tm')!.querySelectorAll('button')].filter((b) => b.tabIndex >= 0).map((b) => b.getAttribute('aria-label') ?? b.getAttribute('data-message-more'));
  expect(head.slice(0, 2)).toEqual(['Reply', 'React']);
  expect(f.getAttribute('aria-expanded')).toBe('false');

  await act(async () => f.click());
  await wait(20);
  expect(strip()).not.toBeNull();
  expect(face().getAttribute('aria-expanded')).toBe('true');
  const thumb = strip()!.querySelector<HTMLButtonElement>('button')!;
  expect(thumb.getAttribute('aria-label')).toBe('👍 Looks good');
  expect(thumb.getAttribute('aria-pressed')).toBe('false');
  expectFocusOn(thumb, '👍 in the opened strip');
  // The arrows move along the strip and wrap.
  key(thumb, 'ArrowRight');
  expectFocusOn(strip()!.querySelectorAll('button')[1], 'the saved emoji');
  key(document.activeElement!, 'ArrowLeft');
  expectFocusOn(thumb, '👍 again');

  await act(async () => thumb.click());
  await wait(20);
  expect(acks).toEqual([[M1, true, null]]);
  expect(strip()).toBeNull();
  expectFocusOn(face(), 'the face after the pick');

  // Escape closes the strip and gives focus back to the face.
  await act(async () => face().click());
  await wait(20);
  key(document.activeElement!, 'Escape');
  await wait(20);
  expect(strip()).toBeNull();
  expectFocusOn(face(), 'the face after Escape');

  // Reacted: the 👍 reads as pressed, and pressing it again takes the reaction back.
  const acked: InboxThread = { ...THREAD, messages: [{ ...(THREAD.messages[0] as InboxMessageWire), ack: { label: 'Looks good', at: '2026-11-07T10:16:00.000Z', read_seq: 1, settled_seq: null } as InboxMessageWire['ack'] }] };
  act(() => root?.unmount());
  host?.remove();
  acks = [];
  await render(false, acked);
  await act(async () => face().click());
  await wait(20);
  const pressed = strip()!.querySelector<HTMLButtonElement>('button')!;
  expect(pressed.getAttribute('aria-pressed')).toBe('true');
  await act(async () => pressed.click());
  await wait(20);
  expect(acks).toEqual([[M1, false, null]]);
});
