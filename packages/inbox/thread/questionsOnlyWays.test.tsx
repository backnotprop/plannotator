/**
 * The ways into a thread while its questions view is on (thread/QuestionsOnly.tsx `land`, `leave`): a landing on a
 * card the view draws rings it there, anything else turns the view off and lands in the thread; the phone's new pill
 * turns it off and jumps. Not kept across threads. A phone's bar short of room gives the switch to the ⋯ sheet. The
 * view names who asked as the thread does (thread/speaker.ts).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { AGENT, body, hasDom, KEY3, M2, M3, MB, otherThread, press, render, rerender, settle, setUp, tearDown, thread, toggle, view } from './questionsOnly.fixtures';

beforeEach(setUp);
afterEach(tearDown);

test.skipIf(!hasDom)('a landing on a question while the view is on rings its card in the view, its prompt focused when asked; the view stays', async () => {
  let landed = 0;
  const t = thread();
  const el = await render(t);
  await toggle(el);
  // Decision mode's way back (focus: 'prompt'), a notification or a link to the question.
  await rerender(t, false, { landing: { messageId: M3, terms: [], questionKey: KEY3, focus: 'prompt' }, onLanded: () => landed++ });
  expect(view(el)).not.toBeNull();
  expect(body(el).hidden).toBe(true);
  const card = view(el)!.querySelector<HTMLElement>(`[data-qo-message="${M3}"] [data-question-key="${KEY3}"]`)!;
  expect(card.classList.contains('ib-q-target')).toBe(true);
  expectFocusOn(card.querySelector(`#${CSS.escape(card.getAttribute('aria-labelledby')!)}`), "the view's card's prompt");
  expect(landed).toBe(1);
});

test.skipIf(!hasDom)('a landing on a plain message while the view is on turns the view off and lands on it in the thread', async () => {
  let landed = 0;
  const t = thread();
  const el = await render(t);
  await toggle(el);
  await rerender(t, false, { landing: { messageId: M2, terms: [], questionKey: null }, onLanded: () => landed++ });
  expect(view(el)).toBeNull();
  expect(body(el).hidden).toBe(false);
  expectFocusOn(body(el).querySelector(`[data-message-article="${M2}"]`), 'the message in the thread');
  expect(landed).toBe(1);
});

test.skipIf(!hasDom)("the phone's new pill while the view is on turns the view off and jumps: never a control that does nothing", async () => {
  // The person's reply (seq 2) is their look: the agent's message after it (seq 3) is new.
  const t = thread();
  const el = await render({ ...t, messages: t.messages.map((m, i) => ({ ...m, seq: i + 1 })) }, true, { lookSeq: 0 });
  await toggle(el);
  const pill = el.querySelector<HTMLElement>('[data-new-pill]');
  expect(pill).not.toBeNull();
  await press(pill);
  expect(view(el)).toBeNull();
  expect(body(el).hidden).toBe(false);
});

test.skipIf(!hasDom)("not kept across threads: on in A, then B, then A again: off in both, and A's kept scroll is never put on B", async () => {
  const a = thread();
  const el = await render(a);
  const scroller = body(el);
  // happy-dom lays nothing out: keep the scroll as a browser would, and forget it while hidden as WebKit does.
  let top = 0;
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = v) });
  top = 640;
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  await toggle(el);
  expect(view(el)).not.toBeNull();
  top = 0;
  await rerender(otherThread());
  expect(el.querySelector('section.ib-pane')?.getAttribute('data-thread-id')).toBe(MB);
  expect(view(el)).toBeNull();
  expect(body(el).hidden).toBe(false);
  expect(top).toBe(0);
  await rerender(a);
  expect(view(el)).toBeNull();
  expect(el.querySelector<HTMLElement>('[data-questions-only-switch]')!.getAttribute('aria-pressed')).toBe('false');
});

test.skipIf(!hasDom)("a phone's bar short of room gives the switch to the ⋯ sheet: a checkbox item named as the switch, checked while the view is on", async () => {
  const el = await render(thread(), true);
  const head = el.querySelector<HTMLElement>('.ib-phead')!;
  const more = () => el.querySelector<HTMLElement>('[data-thread-more]');
  const item = () => document.querySelector<HTMLElement>('[data-questions-only-menu-item]');
  // The bar with its switch: the sheet has no item for it.
  await press(more());
  expect(document.querySelector('[data-thread-menu]')).not.toBeNull();
  expect(item()).toBeNull();
  await act(async () => void document.querySelector('[data-thread-menu]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  // The bar gave it away (headFit.ts `questions`; happy-dom lays nothing out, so the step is set by hand).
  head.setAttribute('data-fit', 'tight count questions');
  await press(more());
  expect(item()!.getAttribute('role')).toBe('menuitemcheckbox');
  expect(item()!.getAttribute('aria-label')).toBe('Only questions, 2 open');
  expect(item()!.getAttribute('aria-checked')).toBe('false');
  await press(item());
  expect(view(el)).not.toBeNull();
  await settle();
  await press(more());
  expect(item()!.getAttribute('aria-checked')).toBe('true');
  await press(item());
  expect(view(el)).toBeNull();
});

test.skipIf(!hasDom)("the view names who asked as the thread does: a named session's name in both", async () => {
  const el = await render(thread(), false, { speakerNames: new Map([[AGENT.session, 'Release notes']]) });
  const threadName = body(el).querySelector(`[data-message-article="${M3}"] .ib-fl-nm`)?.textContent;
  expect(threadName).toBe('Release notes');
  await toggle(el);
  expect(view(el)!.querySelector(`[data-qo-message="${M3}"] [data-qo-name]`)?.textContent).toBe(threadName);
});
