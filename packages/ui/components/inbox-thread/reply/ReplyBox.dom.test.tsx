/**
 * ui's whole reply box as a host other than the Inbox renders it: the controller (useReplyComposer) with a plain host,
 * no engines and no parts, drawing `<ReplyBox {...box.props} />`. Failures this catches: the box drawing a piece only a
 * part should draw (a + menu, the microphone, Skills, a quote, a draft line, file tiles, a summary) or losing one of
 * its own (the field, the recipient chip, Send, the bin); a host's words not reaching the box or its chip; typing that
 * does not reach the Send, or a Send that reaches the host more than once; and anything written to localStorage or
 * sessionStorage, or any fetch, by a box with no engines.
 *
 * Assertions compare strings, never elements (a failed `expect(element)` can take the test process down).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReplyComposerHost, ReplyDraftsNeedStore, ReplySendResult } from './replyComposerHost';
import type { RecipientRow } from './types';

const hasDom = typeof document !== 'undefined';
const { useReplyComposer } = (hasDom ? await import('./useReplyComposer') : {}) as typeof import('./useReplyComposer');
const { ReplyBox } = (hasDom ? await import('./ReplyBox') : {}) as typeof import('./ReplyBox');

const THREAD = 'thr_space';
/** The whole space as the one row there is: a host with no "everyone" value names it itself. */
const EVERYONE: RecipientRow = { session: 'everyone', host: null, label: 'everyone', short: 'everyone', state: 'live' };

function Box({ host }: { host: ReplyComposerHost & ReplyDraftsNeedStore }) {
  const { box } = useReplyComposer(host);
  return <ReplyBox {...box.props} />;
}

let roots: { root: Root; el: HTMLElement }[] = [];
let writes: string[] = [];
let fetches = 0;
const restore: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  writes = [];
  fetches = 0;
  const proto = Object.getPrototypeOf(window.localStorage) as Storage;
  for (const method of ['setItem', 'removeItem', 'clear'] as const) {
    const was = proto[method] as (...args: unknown[]) => unknown;
    proto[method] = function (this: Storage, ...args: unknown[]) {
      writes.push(`${method}(${args.join(', ')})`);
      return was.apply(this, args);
    } as never;
    restore.push(() => void (proto[method] = was as never));
  }
  const fetchWas = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error('no fetch in this test');
  }) as unknown as typeof fetch;
  restore.push(() => void (globalThis.fetch = fetchWas));
});

function unmountAll() {
  for (const { root, el } of roots) {
    act(() => root.unmount());
    el.remove();
  }
  roots = [];
}

afterEach(() => {
  unmountAll();
  while (restore.length > 0) restore.pop()!();
});

function mount(host: ReplyComposerHost & ReplyDraftsNeedStore): HTMLElement {
  const el = document.createElement('div');
  el.className = 'pn-inbox';
  el.setAttribute('data-pn-tooltip-root', '');
  const foot = document.createElement('div');
  foot.className = 'ib-pfoot';
  el.appendChild(foot);
  document.body.appendChild(el);
  const root = createRoot(foot);
  act(() => root.render(<Box host={host} />));
  roots.push({ root, el });
  return foot;
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const classes = (nodes: HTMLCollection) => [...nodes].map((node) => node.className).join(' | ');

test('a plain host with no parts gets the field, the plain recipient chip in its words, Send and the bin, and nothing else', async () => {
  if (!hasDom) return;
  const calls: ReplySendResult[] = [];
  const foot = mount({
    threadId: THREAD,
    browserStorage: false,
    send: async (result) => void calls.push(result),
    placeholder: 'Write to the space',
    replyToNames: 'everyone',
    recipients: { rows: [EVERYONE], chosen: [EVERYONE.session], maxRecipients: 1 },
    words: { send: 'Post', recipientTo: 'to', replyTo: (names) => `Write to ${names}` },
  });
  // The box and its spoken status line only: no draft offer, conflict, take back note, Draft line or error line.
  expect(classes(foot.children)).toBe('ib-rbox | ib-sr');
  const box = foot.querySelector('.ib-rbox')!;
  const field = box.querySelector('textarea')!;
  expect(field.getAttribute('placeholder')).toBe('Write to the space');
  expect(field.getAttribute('aria-label')).toBe('Write to everyone');
  // The one row there is: a chip of words, no chevron, nothing to open.
  const chip = box.querySelector('[data-recipient-chip]')!;
  expect(chip.hasAttribute('data-recipient-plain')).toBe(true);
  expect(chip.firstElementChild!.textContent).toBe('to everyone');
  expect(chip.querySelector('.ib-rto-c') === null).toBe(true);
  expect(chip.closest('button') === null).toBe(true);
  // The row's buttons are Send (in the host's word) and the bin: no + menu, no Skills, no microphone, no files count.
  const row = box.querySelector('[data-reply-row]')!;
  const buttons = [...row.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent);
  expect(buttons).toEqual(['Post', 'Discard draft']);
  // No quote, no tiles, answers or actions (the scrolling region holds the field alone), no Not saved or summary line.
  expect(box.querySelector('[data-reply-scroll]')!.querySelectorAll('[data-reply-files], [data-reply-answers], [data-reply-actions]').length).toBe(0);
  expect(box.querySelectorAll('[data-reply-note], [data-reply-line], [data-reply-skills], [data-reply-files-count], [data-box-drop]').length).toBe(0);

  // Typing then Send: the host gets the words once.
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    field.focus();
    setter.call(field, 'Shipping on Friday.');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => box.querySelector<HTMLButtonElement>('[data-reply-send]')!.click());
  await settle();
  expect(calls.length).toBe(1);
  expect(calls[0]!.body).toBe('Shipping on Friday.');
  expect(calls[0]!.to).toEqual([EVERYONE.session]);
  expect(calls[0]!.files).toEqual([]);
  expect(field.value).toBe('');

  // Nothing kept, nothing asked, the unmount included.
  unmountAll();
  expect(writes).toEqual([]);
  expect(fetches).toBe(0);
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
});
