/**
 * The ways into a thread while its questions view is on (thread/QuestionsOnly.tsx `land`, `leave`): a landing on a
 * card the view draws rings it there, anything else turns the view off and lands in the thread once its messages show
 * (never on them still hidden); the phone's new pill and O turn it off and act. Not kept across threads. A phone's bar short of room gives the switch to the ⋯ sheet. The
 * view names who asked as the thread does (thread/speaker.ts).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseInboxActionBlocks } from '@plannotator/core/inbox-actions';
import type { InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { setSessionLabels } from '../sessionLabels';
import { AGENT, body, files, hasDom, KEY3, KEYS1, M1, M2, M3, MB, msg, otherThread, press, render, rerender, settle, setUp, tearDown, thread, toggle, view } from './questionsOnly.fixtures';

beforeEach(setUp);
afterEach(tearDown);

const M4 = 'msg_01M4H6G73M9H3Z32T859E72DP4';
const ACTION = [':::action', 'Approve the staging deploy', ':::'].join('\n');
const FILE = { id: 'att_01M4H6G73M9H3Z32T859E72DF1', path: '/work/harbor/notes.md', named_path: null, name: 'notes.md', kind: 'markdown', sent_sha256: 'a'.repeat(64), size: 12, sent_at: '2026-12-08T07:20:00.000Z', sent_mtime: '2026-12-08T07:20:00.000Z', current: { sha256: 'a'.repeat(64), size: 12, mtime: '2026-12-08T07:20:00.000Z' }, changed_since_sent: false, unavailable: null };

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

test.skipIf(!hasDom)("the view names who asked as the thread does: a session named as its agent is, with a label, is \"name · label\" in both", async () => {
  // The session's name is the agent's own ("Claude Code"): not a name of its own, so its label follows it.
  setSessionLabels({ [AGENT.session]: 'Release notes' });
  try {
    const el = await render(thread(), false, { speakerNames: new Map([[AGENT.session, 'Claude Code']]) });
    const threadName = body(el).querySelector(`[data-message-article="${M3}"] .ib-fl-nm`)?.textContent;
    expect(threadName).toBe('Claude Code · Release notes');
    await toggle(el);
    expect(view(el)!.querySelector(`[data-qo-message="${M3}"] [data-qo-name]`)?.textContent).toBe(threadName);
  } finally {
    setSessionLabels({});
  }
});

test.skipIf(!hasDom)('a landing that turns the view off lands once the messages show, though its frame comes before the off is drawn', async () => {
  let landed = 0;
  const t = thread();
  const el = await render(t);
  await toggle(el);
  const scroller = body(el);
  // happy-dom lays nothing out: the shown messages have room, the hidden ones none, as a browser measures them.
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => (scroller.hidden ? 0 : 600) });
  scroller.getClientRects = () => (scroller.hidden ? [] : [new DOMRect(0, 0, 400, 600)]) as unknown as DOMRectList;
  const scrolledHidden: boolean[] = [];
  const ownScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    if (this.matches(`[data-message-article="${M3}"]`)) scrolledHidden.push(scroller.hidden === true);
  };
  // A frame may come before the view's off is drawn: the thread's landing frame (Thread.tsx `land`) runs at once here.
  const ownFrame = globalThis.requestAnimationFrame;
  let early = 0;
  globalThis.requestAnimationFrame = (callback) => {
    if (callback.name !== 'land') return ownFrame(callback);
    early++;
    callback(performance.now());
    return 0;
  };
  try {
    // The newest message (not folded: its landing takes one frame), on its whole, which the view does not draw.
    await rerender(t, false, { landing: { messageId: M3, terms: [], questionKey: null }, onLanded: () => landed++ });
  } finally {
    globalThis.requestAnimationFrame = ownFrame;
    HTMLElement.prototype.scrollIntoView = ownScroll;
  }
  expect(early).toBe(1);
  expect(view(el)).toBeNull();
  expect(scrolledHidden).toEqual([false]);
  expectFocusOn(scroller.querySelector(`[data-message-article="${M3}"]`), 'the message in the thread');
  expect(landed).toBe(1);
  // The place Back returns to was saved from the shown thread: the pill offers it.
  expect(el.querySelector('[data-new-pill]')).not.toBeNull();
});

test.skipIf(!hasDom)('a landing on an action item the view draws rings its row in the view; the view stays', async () => {
  let landed = 0;
  const t = thread();
  const parsed = parseInboxActionBlocks(ACTION)[0]!;
  const item = { key: parsed.key, position: 0, kind: 'action', prompt: parsed.prompt, context: parsed.why, choices: [], stopped: parsed.stopped, holds_up: parsed.holds_up, state: 'open', answer: null, revision: 0, sent_revision: 0, message_id: M4, action: parsed.action, action_result: null } as unknown as InboxQuestion;
  const withAction: InboxThread = { ...t, messages: [...t.messages, { ...msg(M4, ACTION, '2026-12-08T07:30:00.000Z'), actions: [item] }] };
  const el = await render(withAction);
  await toggle(el);
  await rerender(withAction, false, { landing: { messageId: M4, terms: [], questionKey: parsed.key }, onLanded: () => landed++ });
  expect(body(el).hidden).toBe(true);
  const row = view(el)!.querySelector<HTMLElement>(`[data-qo-message="${M4}"] [data-action-card="${parsed.key}"]`)!;
  expect(row.classList.contains('ib-q-target')).toBe(true);
  expectFocusOn(row, "the view's row");
  expect(landed).toBe(1);
});

test.skipIf(!hasDom)("a landing on an answered question behind the view's closed fold turns the view off and lands on its card in the thread", async () => {
  let landed = 0;
  const t = thread();
  const el = await render(t);
  await toggle(el);
  await rerender(t, false, { landing: { messageId: M1, terms: [], questionKey: KEYS1[1]! }, onLanded: () => landed++ });
  expect(view(el)).toBeNull();
  const card = body(el).querySelector<HTMLElement>(`[data-message-id="${M1}"] [data-question-key="${KEYS1[1]}"]`)!;
  expect(card.classList.contains('ib-q-target')).toBe(true);
  expectFocusOn(card, 'the card in the thread');
  expect(landed).toBe(1);
});

test.skipIf(!hasDom)('O while the view is on turns it off, then opens the newest file', async () => {
  files.push({ ...FILE, message_id: M3 });
  const opened: (string | undefined)[] = [];
  const el = await render(thread(), false, { onOpenFile: (file) => opened.push(file?.id) });
  await toggle(el);
  await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', bubbles: true, cancelable: true })));
  await settle();
  expect(view(el)).toBeNull();
  expect(body(el).hidden).toBe(false);
  expect(opened).toEqual([FILE.id]);
});
