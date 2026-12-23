/**
 * Only the questions (thread/QuestionsOnly.tsx): the switch leaves the thread's question cards, all together, in place
 * of its messages. The cards are the thread's own, so a pick there is the thread's draft; the way to a message lands on
 * its card in the thread; turning the view off puts the thread back where it was. (The ways into the thread while it
 * is on: questionsOnlyWays.test.tsx.)
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';
import type { MachineView } from '../api';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { answer, body, hasDom, KEY3, KEYS1, M1, M2, M3, msg, picks, press, PROSE, render, rerender, settle, setUp, tearDown, thread, toggle, view, viewKeys } from './questionsOnly.fixtures';

beforeEach(setUp);
afterEach(tearDown);

test.skipIf(!hasDom)('only the cards remain: the open ones in thread order, the answered ones after them behind one fold', async () => {
  const el = await render(thread());
  expect(body(el).textContent).toContain(PROSE);
  await toggle(el);
  expect(body(el).hidden).toBe(true);
  expect(view(el)!.textContent).not.toContain(PROSE);
  expect(view(el)!.textContent).not.toContain('keep going with the formula');
  expect(viewKeys(el)).toEqual([KEYS1[0], KEY3]);
  // No chevron before its words.
  expect(view(el)!.querySelector('[data-qo-done-fold] button > span')!.firstChild!.nodeType).toBe(Node.TEXT_NODE);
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
  // On while two wait, then both answered and sent (the switch is offered only while one waits: questionsOnlySwitch.test.tsx).
  const el = await render(thread());
  await toggle(el);
  await rerender(thread(true));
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

test.skipIf(!hasDom)("a phone's bar is fitted again when the switch's count changes", async () => {
  const t = thread();
  const el = await render(t, true);
  const head = el.querySelector<HTMLElement>('.ib-phead')!;
  // happy-dom lays nothing out: the bar has a phone's width, so it is fitted (headFit.ts); then a fit to tell from.
  head.getBoundingClientRect = () => new DOMRect(0, 0, 390, 44);
  await rerender(t, true);
  head.setAttribute('data-fit', 'before-the-count-changed');
  // M3's question answered and sent: one open, not two.
  await rerender({ ...t, messages: t.messages.map((m) => (m.id === M3 ? thread(true).messages[2]! : m)) }, true);
  expect(el.querySelector('[data-questions-only-switch]')!.getAttribute('aria-label')).toBe('Only questions, 1 open');
  expect(head.getAttribute('data-fit')).not.toBe('before-the-count-changed');
});

test.skipIf(!hasDom)("a write held for the thread's computer is said where a screen reader hears it while the view is on, once", async () => {
  const LAPTOP = `ibx_01K${'0'.repeat(22)}P`;
  const machine = { id: LAPTOP, name: 'Laptop', self: false, state: 'online', since: '2026-12-08T07:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true } as MachineView;
  const queued = { key: 'k1', machine: LAPTOP, route: `messages/${M1}/resolve`, thread: M1, state: 'queued', queued_at: '2026-12-08T07:50:00.000Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false };
  rememberMachine([M1, M2, M3], LAPTOP);
  answer.post = (path) => (path.endsWith('/resolve') ? Response.json({ outbox: queued, machine }, { status: 202 }) : null);
  try {
    const el = await render(thread(), false, { machine });
    await toggle(el);
    await press(el.querySelector<HTMLElement>('[data-thread-more]'));
    await press(document.querySelector<HTMLElement>('[data-thread-archive-item]'));
    const said = [...document.querySelectorAll<HTMLElement>('[data-foot-held-live]')];
    expect(said.map((one) => one.textContent)).toEqual(['Sending to Laptop: this applies once Laptop confirms.']);
    expect(said[0]!.closest('[hidden]')).toBeNull();
    expect(view(el)!.contains(said[0]!)).toBe(true);
    // Off again: said in the thread's own place, still once.
    await toggle(el);
    expect([...document.querySelectorAll<HTMLElement>('[data-foot-held-live]')].map((one) => [one.textContent, body(el).contains(one)])).toEqual([[said[0]!.textContent, true]]);
  } finally {
    resetMachineRoutes();
  }
});

test.skipIf(!hasDom)('a thread where no agent asked anything has no switch', async () => {
  const plain: InboxThread = { ...thread(), messages: [msg(M1, PROSE, '2026-12-08T07:00:00.000Z')] };
  const el = await render(plain);
  expect(el.querySelector('[data-questions-only-switch]')).toBeNull();
});
