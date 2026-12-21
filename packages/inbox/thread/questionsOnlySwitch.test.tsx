/**
 * When the thread's bar has the questions view's switch (thread/QuestionsOnly.tsx `shown`): only while something waits
 * on the person (an open question or action item, the switch's count), or while the view is on: answering the last one
 * in the view keeps the switch, pressed, so the person can turn it off; once off it is gone until something opens. The
 * phone's ⋯ sheet item and the phone bar's fit follow the switch.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseInboxActionBlocks } from '@plannotator/core/inbox-actions';
import type { InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { hasDom, M1, M3, msg, press, PROSE, render, rerender, settle, setUp, tearDown, thread, toggle, view } from './questionsOnly.fixtures';

beforeEach(setUp);
afterEach(tearDown);

const M4 = 'msg_01M4H6G73M9H3Z32T859E72DP4';
const switchOf = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-questions-only-switch]');
/** Every question answered and sent, but M3's: one waits. */
const oneOpen = (): InboxThread => ({ ...thread(true), messages: thread(true).messages.map((m) => (m.id === M3 ? thread().messages[2]! : m)) });
/** Every question answered and sent, then a new message from the agent asks one more. */
function newQuestion(): InboxThread {
  const asked = thread().messages[2]!;
  const fresh = { ...asked, id: M4, created_at: '2026-12-08T07:40:00.000Z', questions: asked.questions!.map((q) => ({ ...q, message_id: M4 })) } as InboxMessageWire;
  return { ...thread(true), messages: [...thread(true).messages, fresh] };
}
async function pick(el: HTMLElement, label: string) {
  const row = [...view(el)!.querySelectorAll<HTMLElement>('[data-question-option]')].find((r) => r.textContent?.includes(label))!;
  await press(row.querySelector<HTMLInputElement>('input'));
}

test.skipIf(!hasDom)('every question answered: no switch; one opens: the switch, with its count', async () => {
  const el = await render(thread(true));
  expect(switchOf(el)).toBeNull();
  await rerender(oneOpen());
  expect(switchOf(el)!.getAttribute('aria-label')).toBe('Only questions, 1 open');
  expect(switchOf(el)!.getAttribute('aria-pressed')).toBe('false');
});

test.skipIf(!hasDom)('no question and no action item: no switch; an action item alone opens: the switch with its count, and the view lists it', async () => {
  const plain: InboxThread = { ...thread(), messages: [msg(M1, PROSE, '2026-12-08T07:00:00.000Z')] };
  const el = await render(plain);
  expect(switchOf(el)).toBeNull();
  const ACTION = [':::action', 'Approve the staging deploy', ':::'].join('\n');
  const parsed = parseInboxActionBlocks(ACTION)[0]!;
  const item = { key: parsed.key, position: 0, kind: 'action', prompt: parsed.prompt, context: parsed.why, choices: [], stopped: parsed.stopped, holds_up: parsed.holds_up, state: 'open', answer: null, revision: 0, sent_revision: 0, message_id: M4, action: parsed.action, action_result: null } as unknown as InboxQuestion;
  await rerender({ ...plain, messages: [...plain.messages, { ...msg(M4, ACTION, '2026-12-08T07:30:00.000Z'), actions: [item] }] });
  expect(switchOf(el)!.getAttribute('aria-label')).toBe('Only questions, 1 open');
  expect(switchOf(el)!.querySelector('.ib-artbtn-n')!.textContent).toBe('1');
  await toggle(el);
  expect(view(el)!.querySelector(`[data-qo-message="${M4}"] [data-action-card="${parsed.key}"]`)).not.toBeNull();
});

test.skipIf(!hasDom)('the last open one answered in the view: the switch stays, pressed; turned off, it is gone until a new question comes', async () => {
  const el = await render(thread());
  await toggle(el);
  await pick(el, 'Ship it in 0.9');
  expect(switchOf(el)!.getAttribute('aria-label')).toBe('Only questions, 1 open');
  await pick(el, 'Rename it');
  // Nothing waits, and the view is still on: the way out stays.
  expect(view(el)).not.toBeNull();
  expect(switchOf(el)!.getAttribute('aria-pressed')).toBe('true');
  expect(switchOf(el)!.getAttribute('aria-label')).toBe('Only questions');
  await toggle(el);
  expect(view(el)).toBeNull();
  expect(switchOf(el)).toBeNull();
  // The agent asks again.
  await rerender(newQuestion());
  expect(switchOf(el)!.getAttribute('aria-label')).toBe('Only questions, 1 open');
});

test.skipIf(!hasDom)("the view on and the agent's side closes the last one: the view stays with its switch, pressed", async () => {
  const el = await render(thread());
  await toggle(el);
  await rerender(thread(true));
  expect(view(el)!.querySelector('[data-qo-empty]')).not.toBeNull();
  expect(switchOf(el)!.getAttribute('aria-pressed')).toBe('true');
  await toggle(el);
  expect(switchOf(el)).toBeNull();
});

test.skipIf(!hasDom)("the phone's ⋯ sheet offers the switch only when the bar has it", async () => {
  const el = await render(thread(true), true);
  const head = el.querySelector<HTMLElement>('.ib-phead')!;
  const more = () => el.querySelector<HTMLElement>('[data-thread-more]');
  const item = () => document.querySelector<HTMLElement>('[data-questions-only-menu-item]');
  const close = async () => {
    await act(async () => void document.querySelector('[data-thread-menu]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle();
  };
  // A bar short of room (headFit.ts `questions`; happy-dom lays nothing out, so the step is set by hand).
  head.setAttribute('data-fit', 'tight questions');
  await press(more());
  expect(document.querySelector('[data-thread-menu]')).not.toBeNull();
  expect(item()).toBeNull();
  await close();
  await rerender(oneOpen(), true);
  head.setAttribute('data-fit', 'tight questions');
  await press(more());
  expect(item()!.getAttribute('aria-label')).toBe('Only questions, 1 open');
});

test.skipIf(!hasDom)("a phone's bar is fitted again when the switch leaves it and when it comes back", async () => {
  const el = await render(thread(), true);
  const head = el.querySelector<HTMLElement>('.ib-phead')!;
  // happy-dom lays nothing out: the bar has a phone's width, so it is fitted (headFit.ts); then a fit to tell from.
  head.getBoundingClientRect = () => new DOMRect(0, 0, 390, 44);
  await toggle(el);
  await rerender(thread(true), true);
  expect(switchOf(el)).not.toBeNull();
  head.setAttribute('data-fit', 'before-the-switch-left');
  // Off with nothing open: the switch leaves, nothing else in the bar changes.
  await toggle(el);
  expect(switchOf(el)).toBeNull();
  expect(head.getAttribute('data-fit')).not.toBe('before-the-switch-left');
  head.setAttribute('data-fit', 'before-the-switch-came');
  await rerender(newQuestion(), true);
  expect(switchOf(el)).not.toBeNull();
  expect(head.getAttribute('data-fit')).not.toBe('before-the-switch-came');
});
