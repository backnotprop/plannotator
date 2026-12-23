/**
 * Assertions compare booleans, numbers and strings, never elements: a failed `expect(element)` makes bun print a
 * happy-dom node, which can take the test process down instead of failing the test.
 *
 * A Send always ends (the owner, on a phone: Send turned dim after pressing and never sent, until a refresh). A
 * connection that dies without a word gives the window no answer and no error, so a write with no limit held Send
 * for good. Each case is a fake network in front of a fake Inbox that keeps one message per idempotency key, as the
 * real store does (`InboxStore.sendReply` answers a key it has seen with the reply it wrote).
 *
 * - The reply's POST never answers: Send ends with the line that it may not have gone (a request given up may still
 *   arrive), the words stay in the box, Send works again.
 * - The reply landed but its answer was lost, and the read back fails too: the line says it may have gone; the next
 *   Send finds it and posts nothing.
 * - The reply arrives late, after the read back said it was not there: a read of the thread that shows it says it went
 *   and empties the box and its draft (only while the box holds the words sent; edited words stay, as a new reply);
 *   Send again before it arrives carries the same key, also after leaving the thread, after a Send again that did not
 *   go (refused, stopped before its words, or failed with its look up failing too), after a reload (a day at most, its
 *   record back while another thread sends too), and after going to another thread during Send again's look for it
 *   (nothing goes there); the Inbox holds one reply. A read of the thread while Send again is on its way does not end
 *   that Send halfway. One that landed before a reload is seen as gone once its record is back: new words are a new
 *   reply. Discard takes its words out of the browser, and a long one never pushes another thread's kept words out.
 * - A refusal (4xx) or a connection refused says "was not sent", and nothing watches for that reply.
 * - A draft save that never answers no longer holds the Send that waits for it.
 * - A conflict retry (another client saved the same answer, sendSameAnswers.ts) still goes, with the same key, and a
 *   retry that never answers ends too.
 * - A good network: one POST, no read back, nothing after.
 *
 * The limit itself (inactivity, a slow answer that keeps coming is not cut off) is in apiWrite.test.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { sendErrors, unconfirmed } from './data/actions/sendLanded';
import {
  LIMIT, MAY_HAVE_GONE, OTHER, THREAD, WORDS, busy, footDraft, hasDom, inbox, landLate, leave, liveText,
  messagePosts, mount, open, otherDraftWrites, otherPane, otherPosts, pane, pressSend, readAgain, replyPosts,
  settle, startInbox, state, stopInbox, store, stored, threadNow, threadReads, type, until, withOther, write,
} from './sendAlwaysEnds.fixtures';

const { NewMessageComposer } = (hasDom ? await import('./components/NewMessage') : {}) as typeof import('./components/NewMessage');
const NOT_SENT = 'The reply was not sent. Send again to retry.';
const EDITED_MAY = 'Your earlier reply may have gone; Send sends your edited words as another reply.';
const EDITED_WENT = 'Your earlier reply went; Send sends your edited words as another reply.';

beforeEach(startInbox);
afterEach(stopInbox);

test.skipIf(!hasDom)('the last coordinator receipt moves aside with a second preview and comes back if that Send fails', async () => {
  store('previous', 'The first reply.');
  inbox.replyMode = 'hang';
  const el = await mount(false, true);
  const previous = el.querySelector('article[data-author="person"]')!;
  expect(previous.querySelector('.ib-delivered')).not.toBeNull();
  await pressSend(el);
  expect(el.querySelector('article[data-sending]')?.textContent).toContain(WORDS);
  expect(previous.querySelector('.ib-delivered')).toBeNull();
  await until(() => !el.querySelector('[data-sending-reply]'), LIMIT * 6);
  expect(el.querySelector('article[data-sending]')).toBeNull();
  expect(previous.querySelector('.ib-delivered')).not.toBeNull();
});

test.skipIf(!hasDom)("the reply's POST never answers: Send ends with the line that it may not have gone, the words stay in the box, and Send can be pressed again", async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await settle(2);
  // Busy while the POST is out.
  expect(state(el).sendable).toBe(false);
  await until(() => state(el).line !== null, LIMIT * 6);
  // Given up, it may still be on its way: never "was not sent".
  expect(state(el)).toEqual({ line: MAY_HAVE_GONE, words: WORDS, sendable: true });
  // It looked for the reply before saying so.
  expect(threadReads).toBe(1);
  expect(stored.size).toBe(0);
});

test.skipIf(!hasDom)('the reply landed but its answer was lost and the read back failed: it may have gone; the next Send finds it there and posts nothing', async () => {
  inbox.replyMode = 'land-then-hang';
  inbox.threadFails = true;
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el)).toEqual({ line: MAY_HAVE_GONE, words: 'eu-west first, then us-east.', sendable: true });
  inbox.threadFails = false;
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  expect(replyPosts.length).toBe(1);
  expect(stored.size).toBe(1);
  expect(state(el).line).toBe(null);
});

test.skipIf(!hasDom)('the reply reached the Inbox late, after the read back: Send again looks for it first, finds it, and posts nothing', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el)).toEqual({ line: MAY_HAVE_GONE, words: WORDS, sendable: true });
  // The first request reaches the Inbox now, after the window gave it up.
  landLate();
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  expect(replyPosts.length).toBe(1);
  expect(stored.size).toBe(1);
  expect(state(el).line).toBe(null);
});

test.skipIf(!hasDom)('Send again before the late reply arrives carries the same key: when the first request lands after it, the Inbox still holds one reply', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  landLate();
  expect(replyPosts.map((p) => p.key)).toEqual([replyPosts[0]!.key, replyPosts[0]!.key]);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('a reply given up that lands later is noticed by the next read of the thread: it went, the line goes, the box and its draft empty, one reply', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el).line).toBe(MAY_HAVE_GONE);
  landLate();
  await readAgain();
  const after = state(el);
  expect(after.line).toBe(null);
  expect(after.words === null || after.words === '').toBe(true);
  expect(liveText(el)).toContain('Your reply went.');
  // No draft of the sent words is left, here or in the Inbox.
  expect(footDraft(el)).toBe(false);
  await settle(4);
  expect(inbox.draftNow).toBe(null);
  expect(replyPosts.length).toBe(1);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('words edited after a Send given up stay when it lands: the earlier reply is said to have gone, and Send sends the edit as one new reply', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  const edit = 'eu-west first, then us-east, then ap-south.';
  type(el, edit);
  await settle(2);
  expect(state(el).line).toBe(EDITED_MAY);
  landLate();
  await readAgain();
  expect(state(el)).toEqual({ line: EDITED_WENT, words: edit, sendable: true });
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  expect(replyPosts.length).toBe(2);
  expect(replyPosts[1]!.key === replyPosts[0]!.key).toBe(false);
  expect([...stored.values()].map((r) => r.words)).toEqual([WORDS, edit]);
});

test.skipIf(!hasDom)('leaving the thread and coming back keeps a Send given up: Send again of the same words carries its key, so a late landing is still one reply', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  leave();
  el = await open();
  expect(state(el).words).toBe(WORDS);
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  landLate();
  expect(replyPosts.map((p) => p.key)).toEqual([replyPosts[0]!.key, replyPosts[0]!.key]);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('a Send given up that lands while the person is away is said to have gone when they come back, with nothing left to send', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  leave();
  landLate();
  el = await mount();
  await settle(4);
  expect(liveText(el)).toContain('Your reply went.');
  expect(!!el.querySelector('.ib-rbox textarea')).toBe(false);
  expect(footDraft(el)).toBe(false);
  expect(stored.size).toBe(1);
});

/**
 * The page reloads (or the browser ends the tab): nothing of this page's memory is left, a new page opens the thread.
 * What the browser keeps stays; the old page's heartbeat is old (it went), so its entries are free to take.
 */
async function reload(): Promise<void> {
  leave();
  Map.prototype.clear.call(unconfirmed);
  sendErrors.clear();
  (await import('./replyDraft')).resetReplyDraftPageForTests();
  for (const key of Object.keys(localStorage)) if (key.startsWith('plannotator-inbox-reply-kept-alive:')) localStorage.setItem(key, String(Date.now() - 60_000));
}

test.skipIf(!hasDom)('a reload between a Send given up and Send again keeps its keys: the new page sends that reply, so a late landing is one reply', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  await reload();
  el = await open();
  expect(state(el).words).toBe(WORDS);
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  landLate();
  expect(replyPosts.map((p) => p.key)).toEqual([replyPosts[0]!.key, replyPosts[0]!.key]);
  expect(stored.size).toBe(1);
  // Sent: nothing of it is kept in the browser any more.
  expect(Object.keys(localStorage).filter((key) => key.startsWith('plannotator-inbox-reply-kept:') && key.endsWith(':late'))).toEqual([]);
});

test.skipIf(!hasDom)('a Send given up more than a day before the reload is not looked for again: Send again is an ordinary Send', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  await reload();
  for (const key of Object.keys(localStorage).filter((k) => k.endsWith(':late'))) {
    const entry = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...entry, send: { ...entry.send, at: Date.now() - 25 * 60 * 60_000 } }));
  }
  el = await open();
  const reads = threadReads;
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  expect(replyPosts.length).toBe(2);
  expect(replyPosts[1]!.key === replyPosts[0]!.key).toBe(false);
  expect(threadReads).toBe(reads);
});

/** Keys of the reply POSTs that carried words, in order. */
const wordKeys = () => replyPosts.filter((p) => p.words !== '').map((p) => p.key);

test.skipIf(!hasDom)('a Send again the Inbox refuses keeps the first one watched: after leaving and coming back, Send carries its key, so a late landing is one reply', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  // Send again: not there yet, and this one is refused (nothing written by it), while the first may still be on its way.
  inbox.replyMode = 'refuse-4xx';
  await pressSend(el);
  await until(() => state(el).line === 'The reply was not sent.' && !busy(el), LIMIT * 6);
  leave();
  el = await open();
  expect(state(el).words).toBe(WORDS);
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  landLate();
  expect(wordKeys()).toEqual([replyPosts[0]!.key, replyPosts[0]!.key, replyPosts[0]!.key]);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('a fault inside Send (a live read in another shape, two sessions) says the reply was not sent and keeps it; nothing goes', async () => {
  inbox.twoSessions = true;
  inbox.sessionsBroken = true;
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el).line).toBe(NOT_SENT);
  expect(state(el).words).toBe(WORDS);
  expect(busy(el)).toBe(false);
  expect(replyPosts.length).toBe(0);
});

test.skipIf(!hasDom)('a two-session Send again that stops before its words go (the first reply gets no answer) keeps the first one watched: after leaving and coming back, one reply of the words', async () => {
  inbox.twoSessions = true;
  // First Send: B's answers go, the words to A get no answer.
  inbox.replyModes = ['ok', 'hang'];
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null && !busy(el), LIMIT * 8);
  expect(state(el).line).toBe(MAY_HAVE_GONE);
  const words = wordKeys();
  expect(words.length).toBe(1);
  // Send again: B's reply gets no answer, so the words are never posted by it.
  inbox.replyModes = ['hang'];
  await pressSend(el);
  await until(() => replyPosts.length === 3 && state(el).line !== null && !busy(el), LIMIT * 8);
  expect(wordKeys()).toEqual(words);
  leave();
  el = await open();
  expect(state(el).words).toBe(WORDS);
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 8);
  landLate();
  expect(wordKeys()).toEqual([words[0]!, words[0]!]);
  expect([...stored.values()].filter((r) => r.words !== '').length).toBe(1);
});

test.skipIf(!hasDom)('a read of the thread that shows the late reply while Send again is on its way does not end that Send halfway: it goes with the same key, one reply', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  inbox.replyMode = 'ok';
  // Send again looks for the first reply; that read is slow, and answers with the thread as it was (not there yet).
  let open_ = () => {};
  inbox.threadGate = new Promise<void>((resolve) => (open_ = resolve));
  const reads = threadReads;
  await pressSend(el);
  await until(() => threadReads > reads, LIMIT * 4);
  // Meanwhile the first request lands and the live stream draws it.
  landLate();
  inbox.threadGate = null;
  await readAgain();
  open_();
  await until(() => !busy(el), LIMIT * 8);
  await settle(4);
  expect(replyPosts.every((p) => p.key === replyPosts[0]!.key)).toBe(true);
  expect(stored.size).toBe(1);
  const after = state(el);
  expect(after.words === null || after.words === '').toBe(true);
  expect(after.line).toBe(null);
});

/** The browser's copies of Sends given up (replyWordsKept.ts `keepLate`). */
const lateCopies = () => Object.keys(localStorage).filter((key) => key.startsWith('plannotator-inbox-reply-kept:') && key.endsWith(':late'));

test.skipIf(!hasDom)('a Send given up that landed before a reload is seen as gone once the new page takes its record back: no "may have gone", and new words go as a new reply', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  const first = replyPosts[0]!.key;
  // It lands (its clear_draft empties the draft), then the page reloads: the thread is drawn with it before the record comes back.
  landLate();
  await reload();
  el = await mount();
  await settle(6);
  expect(unconfirmed.has(THREAD)).toBe(false);
  expect(lateCopies()).toEqual([]);
  expect(liveText(el)).toContain('Your reply went.');
  act(() => [...el.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!.click());
  await settle(2);
  type(el, 'eu-west first');
  await settle(2);
  expect(state(el).line === EDITED_MAY).toBe(false);
  // The same words again (a "continue" sent twice): a new reply, never taken for the one that went.
  type(el, WORDS);
  await settle(2);
  inbox.replyMode = 'ok';
  await readAgain();
  expect(state(el).words).toBe(WORDS);
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  expect(replyPosts.length).toBe(2);
  expect(replyPosts[1]!.key === first).toBe(false);
  expect(stored.size).toBe(2);
});

test.skipIf(!hasDom)('Send again whose person goes to another thread during its look for the first reply sends nothing there; back, Send carries the first key: one reply', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  const first = replyPosts[0]!.key;
  withOther();
  inbox.replyMode = 'ok';
  let open_ = () => {};
  inbox.threadGate = new Promise<void>((resolve) => (open_ = resolve));
  const reads = threadReads;
  await pressSend(el);
  await until(() => threadReads > reads, LIMIT * 4);
  act(() => inbox.root!.render(otherPane()));
  await settle(2);
  inbox.threadGate = null;
  open_();
  await until(() => replyPosts.length > 1, LIMIT * 2);
  await settle(4);
  // Nothing went for it while away, under the other thread's keys or any.
  expect(replyPosts.length).toBe(1);
  act(() => inbox.root!.render(pane(false)));
  await settle(4);
  expect(state(el).words).toBe(WORDS);
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  landLate();
  expect(wordKeys()).toEqual([first, first]);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)("Send again's look for the first reply answers after the person went to another thread: that thread is untouched; back, the reply is seen as gone", async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  // The first request reaches the Inbox now; the pane has not drawn it yet.
  landLate();
  withOther();
  let open_ = () => {};
  inbox.threadGate = new Promise<void>((resolve) => (open_ = resolve));
  const reads = threadReads;
  await pressSend(el);
  await until(() => threadReads > reads, LIMIT * 4);
  act(() => inbox.root!.render(otherPane()));
  await settle(4);
  type(el, 'Yearly, with a discount.');
  await settle(2);
  const writes = otherDraftWrites.length;
  // The slow look answers now: the reply is there.
  inbox.threadGate = null;
  open_();
  await settle(8);
  expect(state(el).words).toBe('Yearly, with a discount.');
  expect(state(el).line).toBe(null);
  expect(liveText(el).includes('Your reply went.')).toBe(false);
  expect(otherDraftWrites.slice(writes).some((at) => at.endsWith('/delete'))).toBe(false);
  expect(unconfirmed.has(OTHER)).toBe(false);
  expect(!!unconfirmed.get(THREAD)?.late).toBe(true);
  // Back: the thread drawn with the reply finishes it the usual way.
  act(() => inbox.root!.render(pane(false)));
  await settle(6);
  expect(liveText(el)).toContain('Your reply went.');
  expect(unconfirmed.has(THREAD)).toBe(false);
  expect(replyPosts.length).toBe(1);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('a reload whose record comes back while another thread is sending: the next Send of this thread carries its key, so a late landing is one reply', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  const first = replyPosts[0]!.key;
  const hung = inbox.hungBody;
  await reload();
  withOther();
  inbox.host = document.createElement('div');
  document.body.appendChild(inbox.host);
  act(() => {
    inbox.root = createRoot(inbox.host!);
    inbox.root.render(otherPane());
  });
  await settle();
  el = inbox.host;
  await pressSend(el);
  await until(() => otherPosts === 1, LIMIT * 4);
  // Back to the thread while the other thread's Send is on its way: its record comes back then.
  act(() => inbox.root!.render(pane(false)));
  await settle(4);
  await until(() => sendErrors.has(OTHER), LIMIT * 8);
  await settle(2);
  inbox.replyMode = 'ok';
  expect(state(el).words).toBe(WORDS);
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  inbox.hungBody = hung;
  landLate();
  expect(wordKeys()).toEqual([first, first]);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('Send again that fails on the network and cannot look its reply up keeps the first one watched, in the browser too: after leaving and coming back, one reply', async () => {
  inbox.replyMode = 'hang';
  let el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  const first = replyPosts[0]!.key;
  // Send again: the look for the first reply answers (not there), its POST fails on the network, and the look after it fails too.
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/reply') && init?.method === 'POST') inbox.threadFails = true;
    return inner(input, init);
  }) as typeof fetch;
  inbox.replyModes = ['refused'];
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => inbox.threadFails && !busy(el) && state(el).line !== null, LIMIT * 6);
  expect(!!unconfirmed.get(THREAD)?.late).toBe(true);
  expect(lateCopies().length).toBe(1);
  inbox.threadFails = false;
  leave();
  el = await open();
  await pressSend(el);
  await until(() => state(el).words === null || state(el).words === '', LIMIT * 6);
  landLate();
  expect(wordKeys()).toEqual([first, first, first]);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('Discard after a Send given up takes its words out of the browser; a late landing is still said to have gone', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(lateCopies().length).toBe(1);
  act(() => el.querySelector<HTMLButtonElement>('[data-draft-discard]')!.click());
  await settle(4);
  expect(lateCopies()).toEqual([]);
  landLate();
  await readAgain();
  expect(liveText(el)).toContain('Your reply went.');
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)("a long reply's record given up never pushes another thread's kept words out of the browser", async () => {
  const kept = await import('./replyWordsKept');
  // Another thread's words whose save failed: this browser holds the only copy.
  kept.keepWords('msg_kept_failed', { kind: 'failed', words: 'f'.repeat(90_000), base: null });
  const long = 'l'.repeat(40_000);
  kept.keepLate('msg_kept_late', long, { words: long, late: { contents: [['w', { value: long, answers: [] }]] } });
  const keys = Object.keys(localStorage);
  expect(keys.some((key) => key.endsWith(':msg_kept_failed'))).toBe(true);
  kept.forgetWords('msg_kept_failed');
  kept.forgetWords('msg_kept_late', ':late');
});

for (const [mode, line, reads] of [
  ['refuse-4xx', 'The reply was not sent.', 0],
  ['refused', NOT_SENT, 1],
] as const) {
  test.skipIf(!hasDom)(`a reply the Inbox did not take (${mode}) says it was not sent, and nothing watches for it`, async () => {
    inbox.replyMode = mode;
    const el = await open();
    await pressSend(el);
    await until(() => state(el).line !== null && !busy(el), LIMIT * 6);
    expect(state(el)).toEqual({ line, words: WORDS, sendable: true });
    expect(threadReads).toBe(reads);
    // Were a person reply with that key to show up, this window would not take it for its own Send.
    store(replyPosts[0]!.key, WORDS);
    await readAgain();
    expect(state(el)).toEqual({ line, words: WORDS, sendable: true });
    expect(liveText(el)).not.toContain('Your reply went.');
  });
}

test.skipIf(!hasDom)('a draft save that never answers does not hold the Send: the reply goes with the words in the box', async () => {
  inbox.draftSaveHangs = true;
  const el = await open();
  const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'eu-west first, then us-east, then ap-south.');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Send at once: the Send saves the words first and waits for that save.
  await pressSend(el);
  await until(() => stored.size > 0 && !busy(el), LIMIT * 8);
  expect(replyPosts.map((p) => p.words)).toEqual(['eu-west first, then us-east, then ap-south.']);
  expect(stored.size).toBe(1);
  inbox.draftSaveHangs = false;
});

test.skipIf(!hasDom)('another client saved the same answer: the conflict retry still goes, with the same key, at the new revision', async () => {
  inbox.replyMode = 'conflict-then-ok';
  const el = await open(true);
  await pressSend(el);
  await until(() => stored.size > 0 && !busy(el), LIMIT * 6);
  expect(replyPosts.map((p) => p.revisions)).toEqual([[1], [2]]);
  expect(replyPosts[1]!.key).toBe(replyPosts[0]!.key);
  expect(stored.size).toBe(1);
  expect(state(el).line).toBe(null);
});

test.skipIf(!hasDom)('a conflict retry that never answers ends too: the failure line, the words kept', async () => {
  inbox.replyMode = 'conflict-then-hang';
  const el = await open(true);
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 8);
  expect(replyPosts.length).toBe(2);
  expect(state(el)).toEqual({ line: MAY_HAVE_GONE, words: WORDS, sendable: true });
});

test.skipIf(!hasDom)('a good network: one POST, no read back, and nothing changes after the limit has passed', async () => {
  const el = await open();
  const readsBefore = threadReads;
  await pressSend(el);
  await until(() => stored.size > 0 && !busy(el), LIMIT * 4);
  const after = state(el);
  await settle(1, LIMIT * 3);
  expect(state(el)).toEqual(after);
  expect(after.line).toBe(null);
  expect(replyPosts.length).toBe(1);
  expect(threadReads).toBe(readsBefore);
});

describe('New message (a thread\'s live session)', () => {
  const target = { session: 'ses_a', host: 'claude-code', started_at: '2026-11-27T09:00:00.000Z', last_seen_at: '2026-11-27T10:20:00.000Z', busy: false, idle_since: null, wrote_thread: true };
  let sent = 0;

  async function compose(): Promise<HTMLElement> {
    sent = 0;
    inbox.host = document.createElement('div');
    document.body.appendChild(inbox.host);
    act(() => {
      inbox.root = createRoot(inbox.host!);
      inbox.root.render(
        <div className="pn-inbox">
          <NewMessageComposer thread={threadNow(false, 1)} target={target} onCancel={() => {}} onSent={async () => void (sent += 1)} />
        </div>,
      );
    });
    await settle(2);
    return inbox.host;
  }

  const type = (el: HTMLElement, words: string) =>
    act(() => {
      const field = el.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const send = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('.ib-acts button')].find((b) => b.textContent?.trim() === 'Send')!;
  const left = (el: HTMLElement) => ({
    line: el.querySelector('.ib-error[role="alert"]')?.textContent ?? null,
    words: el.querySelector<HTMLTextAreaElement>('textarea')?.value ?? null,
    sendable: !send(el).disabled,
  });

  test.skipIf(!hasDom)('a message whose POST never answers ends with the failure line, the words kept; Send again of the same words carries the same key', async () => {
    inbox.messageHangs = true;
    const el = await compose();
    type(el, 'Also bump the client to 2.4.');
    await act(async () => send(el).click());
    await settle(2);
    expect(left(el).sendable).toBe(false);
    await until(() => left(el).line !== null, LIMIT * 6);
    expect(left(el)).toEqual({ line: 'The message was not sent. Send again to retry.', words: 'Also bump the client to 2.4.', sendable: true });
    // It reached the Inbox after all; the retry is answered with it.
    write(messagePosts[0]!.key, messagePosts[0]!.body);
    inbox.messageHangs = false;
    await act(async () => send(el).click());
    await until(() => sent > 0, LIMIT * 6);
    expect(messagePosts.map((p) => p.key)).toEqual([messagePosts[0]!.key, messagePosts[0]!.key]);
    expect(stored.size).toBe(1);
  });

  test.skipIf(!hasDom)('edited words after a failed Send go as a new message, never swallowed by the first one\'s key', async () => {
    inbox.messageHangs = true;
    const el = await compose();
    type(el, 'Also bump the client.');
    await act(async () => send(el).click());
    await until(() => left(el).line !== null, LIMIT * 6);
    inbox.messageHangs = false;
    type(el, 'Also bump the client to 2.4, and the docs.');
    await act(async () => send(el).click());
    await until(() => sent > 0, LIMIT * 6);
    expect(messagePosts.length).toBe(2);
    expect(messagePosts[1]!.key === messagePosts[0]!.key).toBe(false);
    expect([...stored.values()].map((m) => m.words)).toEqual(['Also bump the client to 2.4, and the docs.']);
  });
});
