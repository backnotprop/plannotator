/**
 * ui's reply box controller as a host other than the Inbox gets it: a plain host with no engines (`NO_DRAFTS`,
 * `NO_FILES`). The box here is a stand-in drawn from the controller's props (a field, Send, Discard and the error
 * line), so only the controller is under test. Failures this catches: typing that does not reach the words; a Send
 * that reaches the host twice, untrimmed, or for an empty box the host carries nothing for; a rejected Send that drops
 * the words or shows no line (its own message, else the "not sent" words, a host's own when it gives them);
 * ⌘/Ctrl+Enter not sending; `to` past `maxRecipients: 1`; a + menu or file drop with no files engine; and anything
 * written to localStorage or sessionStorage, or any fetch, by a box with no engines.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReplyComposerHost, ReplySendResult } from './replyComposerHost';
import type { RecipientRow, ReplyBoxProps } from './types';
import type { ReplyComposerHandle } from './useReplyComposer';
import { REPLY_BOX_WORDS } from './words';

const hasDom = typeof document !== 'undefined';
const { useReplyComposer } = (hasDom ? await import('./useReplyComposer') : {}) as typeof import('./useReplyComposer');
const { useReplyText } = (hasDom ? await import('../field/replyText') : {}) as typeof import('../field/replyText');

const THREAD = 'thr_one';
const ADA: RecipientRow = { session: 'ses_ada', host: null, label: 'Ada Novak', short: 'Ada', state: 'live' };
const BOB: RecipientRow = { session: 'ses_bob', host: null, label: 'Bob Tully', short: 'Bob', state: 'live' };

/** A host's send: every call, each held until the test ends it. */
function fakeSend() {
  const calls: ReplySendResult[] = [];
  const ends: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const send = (result: ReplySendResult) =>
    new Promise<void>((resolve, reject) => {
      calls.push(result);
      ends.push({ resolve, reject });
    });
  return { send, calls, ends };
}

/** A stand-in box: what the controller's props draw, with none of ui's shell. */
function StandIn({ props }: { props: ReplyBoxProps }) {
  const words = useReplyText(props.replyText);
  return (
    <div data-box="" data-drop-over={props.dropOver ? '' : undefined} data-plus={props.onAttachFiles ? '' : undefined}>
      <textarea ref={props.textRef} value={words} placeholder={props.placeholder} onChange={(event) => props.onChange(event.target.value)} onKeyDown={props.onFieldKeyDown} />
      <span data-to={props.recipients ? props.recipients.chosen.map((row) => row.session).join(',') : undefined} />
      <button type="button" data-reply-send="" ref={props.sendRef} onClick={props.onSend}>
        {props.words?.send ?? REPLY_BOX_WORDS.send}
      </button>
      <button type="button" data-discard="" onClick={props.onDiscardDraft} />
      {props.errorLine}
    </div>
  );
}

let last: { props: ReplyBoxProps; handle: ReplyComposerHandle } | null = null;
function Box({ host }: { host: ReplyComposerHost }) {
  const { box, handle } = useReplyComposer(host);
  const props = box.props;
  last = { props, handle };
  return <StandIn props={props} />;
}

let roots: { root: Root; el: HTMLElement }[] = [];
/** Every write to the browser's storage and every fetch, while a test runs. */
let writes: string[] = [];
let fetches = 0;
const restore: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  writes = [];
  fetches = 0;
  // On the prototype: happy-dom's storage objects do not take a method set on themselves. A write by assignment
  // (`localStorage.x = …`) passes these by, and the length checks in `nothingKept` catch it.
  const proto = Object.getPrototypeOf(window.localStorage) as Storage;
  for (const method of ['setItem', 'removeItem', 'clear'] as const) {
    const was = proto[method] as (...args: unknown[]) => unknown;
    proto[method] = function (this: Storage, ...args: unknown[]) {
      writes.push(`${this === window.sessionStorage ? 'sessionStorage' : 'localStorage'}.${method}(${args.join(', ')})`);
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
  last = null;
  while (restore.length > 0) restore.pop()!();
});

/** What a box with no engines did, whatever the test did with it (its unmount too): nothing kept, nothing asked. */
function nothingKept() {
  unmountAll();
  expect(writes).toEqual([]);
  expect(fetches).toBe(0);
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
}

function mount(host: ReplyComposerHost): HTMLElement {
  const el = document.createElement('div');
  el.className = 'pn-inbox';
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(<Box host={host} />));
  roots.push({ root, el });
  return el;
}

const field = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('textarea')!;
function typeIn(el: HTMLElement, words: string) {
  const text = field(el);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    text.focus();
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const pressSend = (el: HTMLElement) => act(() => el.querySelector<HTMLButtonElement>('[data-reply-send]')!.click());
const chord = (el: HTMLElement, key: 'metaKey' | 'ctrlKey') =>
  act(() => void field(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [key]: true, bubbles: true, cancelable: true })));
const errorOf = (el: HTMLElement) => el.querySelector('.ib-error')?.textContent ?? '';
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

test('typing sets the words, and a Send hands the host the trimmed words once', async () => {
  if (!hasDom) return;
  const { send, calls, ends } = fakeSend();
  const el = mount({ threadId: THREAD, send, browserStorage: true });
  typeIn(el, '  The plan looks right.  ');
  expect(last!.handle.replyText.get()).toBe('  The plan looks right.  ');
  expect(field(el).value).toBe('  The plan looks right.  ');
  pressSend(el);
  pressSend(el);
  await settle();
  expect(calls.length).toBe(1);
  expect(calls[0]!.body).toBe('The plan looks right.');
  expect(calls[0]!.threadId).toBe(THREAD);
  expect(calls[0]!.to).toEqual([]);
  expect(calls[0]!.files).toEqual([]);
  expect(calls[0]!.mentions).toEqual([]);
  // No drafts engine: nothing was saved, so nothing is for a store to clear.
  expect(calls[0]!.draft).toBe(null);
  await act(async () => ends[0]!.resolve());
  await settle();
  expect(last!.handle.replyText.get()).toBe('');
  expect(errorOf(el)).toBe('');
  nothingKept();
});

test("a rejected Send keeps the words and shows the error's message, else the not-sent words", async () => {
  if (!hasDom) return;
  const { send, calls, ends } = fakeSend();
  const el = mount({ threadId: THREAD, send, browserStorage: false });
  typeIn(el, 'Ship it');
  pressSend(el);
  await settle();
  await act(async () => ends[0]!.reject(new Error('The space is read-only now.')));
  await settle();
  expect(last!.handle.replyText.get()).toBe('Ship it');
  expect(errorOf(el)).toBe('The space is read-only now.');
  // Pressed again: the same words go, and an error with no message of its own reads the default line.
  pressSend(el);
  await settle();
  expect(calls.length).toBe(2);
  expect(calls[1]!.body).toBe('Ship it');
  expect(errorOf(el)).toBe('');
  await act(async () => ends[1]!.reject(new Error('')));
  await settle();
  expect(last!.handle.replyText.get()).toBe('Ship it');
  expect(errorOf(el)).toBe(REPLY_BOX_WORDS.sendFailed);
  nothingKept();
});

test("a host's own words stand in for the not-sent line", async () => {
  if (!hasDom) return;
  const { send, ends } = fakeSend();
  const el = mount({ threadId: THREAD, send, browserStorage: false, words: { sendFailed: 'Not posted. Try again.' } });
  typeIn(el, 'Ship it');
  pressSend(el);
  await settle();
  await act(async () => ends[0]!.reject(new Error('  ')));
  await settle();
  expect(errorOf(el)).toBe('Not posted. Try again.');
  expect(last!.props.words?.sendFailed).toBe('Not posted. Try again.');
  nothingKept();
});

test('⌘Enter and Ctrl+Enter in the field send', async () => {
  if (!hasDom) return;
  const { send, calls, ends } = fakeSend();
  const el = mount({ threadId: THREAD, send, browserStorage: false });
  typeIn(el, 'First');
  chord(el, 'metaKey');
  await settle();
  expect(calls.map((call) => call.body)).toEqual(['First']);
  await act(async () => ends[0]!.resolve());
  await settle();
  typeIn(el, 'Second');
  chord(el, 'ctrlKey');
  await settle();
  expect(calls.map((call) => call.body)).toEqual(['First', 'Second']);
  nothingKept();
});

test('an empty box does not send, unless the host carries something to send', async () => {
  if (!hasDom) return;
  const plain = fakeSend();
  const el = mount({ threadId: THREAD, send: plain.send, browserStorage: false });
  pressSend(el);
  typeIn(el, '   ');
  pressSend(el);
  chord(el, 'metaKey');
  await settle();
  expect(plain.calls.length).toBe(0);

  const carried = fakeSend();
  const other = mount({ threadId: THREAD, send: carried.send, browserStorage: false, hasOtherContent: () => true, extra: () => ({ picks: 2 }) });
  pressSend(other);
  await settle();
  expect(carried.calls.length).toBe(1);
  expect(carried.calls[0]!.body).toBe('');
  expect(carried.calls[0]!.extra).toEqual({ picks: 2 });
  nothingKept();
});

test('`to` with maxRecipients 1 is the one the list shows, and follows a new choice', async () => {
  if (!hasDom) return;
  const { send, calls, ends } = fakeSend();
  const el = mount({ threadId: THREAD, send, browserStorage: false, recipients: { rows: [ADA, BOB], chosen: [BOB.session, ADA.session], maxRecipients: 1 } });
  expect(el.querySelector('[data-to]')!.getAttribute('data-to')).toBe(BOB.session);
  expect(last!.props.recipients!.maxRecipients).toBe(1);
  typeIn(el, 'For Bob');
  pressSend(el);
  await settle();
  expect(calls[0]!.to).toEqual([BOB.session]);
  await act(async () => ends[0]!.resolve());
  await settle();
  act(() => last!.props.recipients!.onChange([ADA.session]));
  expect(el.querySelector('[data-to]')!.getAttribute('data-to')).toBe(ADA.session);
  typeIn(el, 'For Ada');
  pressSend(el);
  await settle();
  expect(calls[1]!.to).toEqual([ADA.session]);
  nothingKept();
});

test('with no files engine there is no + menu and no drop, and Discard clears the box', async () => {
  if (!hasDom) return;
  const { send } = fakeSend();
  const el = mount({ threadId: THREAD, send, browserStorage: true });
  const box = el.querySelector('[data-box]')!;
  expect(box.hasAttribute('data-plus')).toBe(false);
  expect(last!.props.onAttachFiles).toBe(undefined);
  act(() => last!.props.dropHandlers.onDragEnter({ preventDefault() {}, dataTransfer: { types: ['Files'] } } as never));
  expect(last!.props.dropOver).toBe(false);
  expect(last!.props.files).toEqual([]);
  typeIn(el, 'Never mind');
  act(() => el.querySelector<HTMLButtonElement>('[data-discard]')!.click());
  expect(last!.handle.replyText.get()).toBe('');
  expect(field(el).value).toBe('');
  // Closing keeps nothing either: there is no draft to flush.
  typeIn(el, 'Back later');
  act(() => last!.handle.close());
  expect(last!.handle.unsaved()).toBe(false);
  nothingKept();
});
