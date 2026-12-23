/**
 * Interaction with the reply box while a Send is in flight, including files, focus, drafts and quotes.
 * - One press is one Send (the box's controller calls the pane's Send once), and Discard pressed while a Send is on its
 *   way does nothing: when that Send then fails, the words are still in the box and in its draft. The Draft line's
 *   Discard is disabled while it is out, and pressable again when it ends, gone or not.
 * - ⌘/Ctrl+Enter with no new draft while a Send is out does nothing: a later click Send that lands draws no keyboard ring on the
 *   message (only a Send by ⌘/Ctrl+Enter does).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { resetLoneInboxQueryClientForTests } from './data/client';
import { keptReplies } from './thread/keptReplies';
import { setWriteIdleForTests } from './apiWrite';
import { createRoot } from 'react-dom/client';
import { expectFocusOn } from '../../tests/helpers/focus';
import {
  ASKED, LIMIT, MAY_HAVE_GONE, OTHER_WORDS, THREAD, ThreadPane, WORDS, busy, hasDom, inbox, leave, mount,
  open, otherDraftWrites, otherPane, pane, pressSend, readAgain, replyPosts, settle, startInbox, state, stopInbox,
  stored, threadNow, threadReads, type, until, withOther, write,
} from './sendAlwaysEnds.fixtures';

beforeEach(startInbox);
afterEach(stopInbox);

test.skipIf(!hasDom)('one press is one Send: a second press while it is out posts nothing, and Send again after it was given up carries the same key', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  const send = el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')!;
  await act(async () => {
    send.click();
    send.click();
  });
  await settle(2);
  expect(replyPosts.length).toBe(1);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el)).toEqual({ line: MAY_HAVE_GONE, words: WORDS, sendable: true });
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  expect(replyPosts.map((p) => p.words)).toEqual([WORDS, WORDS]);
  expect(replyPosts[1]!.key).toBe(replyPosts[0]!.key);
  expect(stored.size).toBe(1);
});

test.skipIf(!hasDom)('Discard pressed while a Send is on its way does nothing: when that Send then fails, the words are still in the box and its draft', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await settle(2);
  expect(busy(el)).toBe(true);
  // The bin (a computer) and the Draft line's Discard (a phone, above the box): whichever this box draws.
  const discards = [...el.querySelectorAll<HTMLButtonElement>('[data-reply-discard], [data-draft-stamp] [data-draft-discard]')];
  expect(discards.length > 0).toBe(true);
  await act(async () => {
    for (const button of discards) button.click();
  });
  await settle(2);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el)).toEqual({ line: MAY_HAVE_GONE, words: WORDS, sendable: true });
  expect(inbox.draftNow).toBe(WORDS);
});

/** ⌘/Ctrl+Enter in the box's field. */
const chord = (el: HTMLElement) =>
  act(() => {
    const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
  });
/** The keyboard ring a Send by ⌘/Ctrl+Enter leaves on the message it lands at (Thread.tsx `byChord`). */
const sentRings = (el: HTMLElement) => el.querySelectorAll('[data-sent-focus]').length;

test.skipIf(!hasDom)('⌘/Ctrl+Enter with no new draft while a Send is out does nothing: when that Send fails and a click Send lands, no keyboard ring is drawn', async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await settle(2);
  expect(busy(el)).toBe(true);
  await chord(el);
  await settle(1);
  expect(replyPosts.length).toBe(1);
  await until(() => state(el).line !== null, LIMIT * 6);
  expect(state(el).line).toBe(MAY_HAVE_GONE);
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(4);
  expect(sentRings(el)).toBe(0);
});

test.skipIf(!hasDom)('a Send by ⌘/Ctrl+Enter that lands draws the keyboard ring on the message', async () => {
  const el = await open();
  await chord(el);
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(4);
  expect(sentRings(el)).toBe(1);
});

/** Reply POSTs wait until `release()`; each then goes on as `replyMode` says. */
function holdReplies(landed = false): () => void {
  // A deliberate hold can outlast the short timeout on a busy runner (e.g. while remounting
  // the pane). Only writes started after release should simulate a slow network.
  setWriteIdleForTests(null);
  const inner = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const reply = String(input).endsWith('/reply') && init?.method === 'POST';
    if (reply && !landed) await held;
    const answer = await inner(input, init);
    if (reply && landed) await held;
    return answer;
  }) as typeof fetch;
  return () => { setWriteIdleForTests(LIMIT); release(); };
}

/** Reply to the thread's first message: the arrow in a coordinator chat, else ⋯'s first item (this file's pane is a phone's). */
async function replyToFirst(el: HTMLElement): Promise<void> {
  const arrow = el.querySelector<HTMLButtonElement>(`[data-message-reply="${THREAD}"]`);
  if (arrow) return act(() => arrow.click());
  const more = el.querySelector<HTMLButtonElement>(`[data-message-more="${THREAD}"]`)!;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.click();
  });
  await until(() => !!document.querySelector('[data-reply-item]'), LIMIT);
  await act(async () => document.querySelector<HTMLElement>('[data-reply-item]')!.click());
}

/** The Draft line's Discard (a phone, above the box; this file's pane is a phone's): null when none is drawn, else whether it can be pressed. */
function discardable(el: HTMLElement): boolean | null {
  const button = el.querySelector<HTMLButtonElement>('[data-draft-stamp] [data-draft-discard]');
  return button ? !button.disabled : null;
}

test.skipIf(!hasDom)("the Draft line's Discard is disabled while a Send is out, and pressable again when the Send fails", async () => {
  const release = holdReplies();
  inbox.replyMode = 'refuse-4xx';
  const el = await open();
  expect(discardable(el)).toBe(true);
  await pressSend(el);
  await settle(2);
  expect(busy(el)).toBe(true);
  expect(discardable(el)).toBe(false);
  release();
  await until(() => state(el).line !== null && !busy(el), LIMIT * 6);
  expect(state(el)).toEqual({ line: 'The reply was not sent.', words: WORDS, sendable: true });
  expect(discardable(el)).toBe(true);
});

test.skipIf(!hasDom)("the Draft line's Discard is disabled while a Send is out, and pressable in the next reply once it went", async () => {
  const release = holdReplies();
  const el = await open();
  await pressSend(el);
  await settle(2);
  expect(busy(el)).toBe(true);
  expect(discardable(el)).toBe(false);
  release();
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(2);
  act(() => [...el.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!.click());
  await settle(2);
  type(el, 'Also ap-south.');
  // The Draft line shows its Discard once the words are saved.
  await until(() => discardable(el) !== null, LIMIT * 6);
  expect(discardable(el)).toBe(true);
});

/** A Send on its way, the thread left and opened again: the box is as it would be had the person stayed. */
async function backDuringSend(): Promise<{ el: HTMLElement; release: () => void }> {
  const release = holdReplies();
  await pressSend(await open());
  await settle(2);
  leave();
  const el = await open();
  expect([busy(el), state(el).line, state(el).words]).toEqual([true, null, '']);
  expect(el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!.readOnly).toBe(true);
  return { el, release };
}

test.skipIf(!hasDom)('back in the thread while its Send is out: once it went the box is empty, one reply', async () => {
  const { el, release } = await backDuringSend();
  release();
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(4);
  expect([replyPosts.length, stored.size, state(el).line]).toEqual([1, 1, null]);
  expect(state(el).words ?? '').toBe('');
});

test.skipIf(!hasDom)('back in the thread while its Send is out, and it is refused: the words are back, the line says so, and Send works', async () => {
  inbox.replyModes = ['refuse-4xx'];
  const { el, release } = await backDuringSend();
  release();
  await until(() => state(el).line !== null && !busy(el), LIMIT * 6);
  expect(state(el)).toEqual({ line: 'The reply was not sent.', words: WORDS, sendable: true });
  await pressSend(el);
  await until(() => stored.size === 1, LIMIT * 6);
  expect(replyPosts.length).toBe(2);
});

test.skipIf(!hasDom)('back in the thread while a Send whose answer was lost is being looked up: no "may not have gone" once it is found, then or on the next visit', async () => {
  inbox.replyMode = 'land-then-hang';
  await pressSend(await open());
  await settle(2);
  leave();
  let letLookUpAnswer = () => {};
  inbox.threadGate = new Promise<void>((done) => (letLookUpAnswer = done));
  const reads = threadReads;
  await until(() => threadReads > reads, LIMIT * 6);
  // The reply is in the thread and its draft is gone: the box is closed.
  const el = await mount();
  expect(state(el).line).toBe(null);
  letLookUpAnswer();
  inbox.threadGate = null;
  await settle(10);
  expect([state(el).line, state(el).words ?? '', stored.size]).toEqual([null, '', 1]);
  leave();
  expect(state(await mount()).line).toBe(null);
});

test.skipIf(!hasDom)('back in the thread, the Send goes and its draft cannot be read then: the words that went are not offered again', async () => {
  const { el, release } = await backDuringSend();
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/draft') && init?.method !== 'POST') throw new TypeError('Load failed');
    return inner(input, init);
  }) as typeof fetch;
  release();
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(4);
  expect(state(el).words ?? '').toBe('');
  expect([...el.querySelectorAll('.ib-pfoot button')].some((b) => b.textContent?.trim() === 'Draft')).toBe(false);
});

test.skipIf(!hasDom)('back in the thread while its Send is out, and the phone writes on in the same draft: its words are still there once the Send went', async () => {
  const { el, release } = await backDuringSend();
  const onPhone = `${WORDS} And ap-south.`;
  inbox.draftNow = onPhone;
  release();
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(4);
  expect(inbox.draftNow).toBe(onPhone);
  // A phone's foot offers it by this name.
  expect([...el.querySelectorAll('.ib-pfoot button')].some((b) => b.textContent?.trim() === 'Draft')).toBe(true);
});

/** Past the pause a draft's save waits (500 ms). */
const pastSavePause = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 700))));

/** A file picked in the box, uploaded at once as `id` (one that went is never a draft's again: a case after one takes its own); the answer is the files each draft save added, in order. */
function attachFile(el: HTMLElement, id = 'upl_late'): { added: string[][]; restore: () => void } {
  const file = { upload_id: id, name: 'late.txt', mime: 'text/plain', size: 1, sha256: 'a', created_at: '2026-11-27T10:21:00.000Z' };
  const savedXhr = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = class {
    status = 201;
    responseText = JSON.stringify({ upload: file });
    upload = { onprogress: null };
    onload: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      setTimeout(() => this.onload?.(), 0);
    }
  } as unknown as typeof XMLHttpRequest;
  const added: string[][] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/draft') && init?.method === 'POST') added.push(((JSON.parse(String(init.body)) as { files_add?: { upload_id: string }[] }).files_add ?? []).map((f) => f.upload_id));
    const answer = await inner(input, init);
    if (!String(input).endsWith('/draft')) return answer;
    // The draft holds the files its saves added.
    const { draft } = (await answer.json()) as { draft: object | null };
    return Response.json({ serverSession: 's', draft: draft && added.flat().length > 0 ? { ...draft, files: [file] } : draft });
  }) as typeof fetch;
  const input = el.querySelector<HTMLInputElement>('.ib-rbox input[type="file"][data-reply-attach]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'late.txt', { type: 'text/plain' })] });
  act(() => void input.dispatchEvent(new Event('change', { bubbles: true })));
  return { added, restore: () => void (globalThis.XMLHttpRequest = savedXhr) };
}

for (const left of [true, false]) {
  test.skipIf(!hasDom)(`a file added while the Send is out joins the draft once the Send went, ${left ? 'the thread left meanwhile' : 'the box still open'}`, async () => {
    const { el, release } = await backDuringSend();
    const { added, restore } = attachFile(el);
    try {
      await settle(4);
      // Not before: the Send clears the draft it carries, and the file would go with it.
      expect(added.flat()).toEqual([]);
      if (left) leave();
      release();
      await until(() => stored.size === 1 && added.flat().length > 0, LIMIT * 6);
      expect(added.flat()).toEqual(['upl_late']);
      expect(inbox.draftNow).toBe('');
      if (!left) expect([state(el).words, el.querySelectorAll('.ib-rbox [data-compose-file]').length]).toEqual(['', 1]);
    } finally {
      restore();
    }
  });
}

test.skipIf(!hasDom)('a file added while the Send is out, then another thread opened in the same pane: the file joins its own thread\'s draft, and the other draft is not touched', async () => {
  const { el, release } = await backDuringSend();
  const { added, restore } = attachFile(el);
  try {
    await settle(4);
    withOther();
    act(() => inbox.root!.render(otherPane()));
    await pastSavePause();
    release();
    await until(() => added.flat().length > 0, LIMIT * 6);
    await pastSavePause();
    expect([added.flat(), otherDraftWrites, state(el).words]).toEqual([['upl_late'], [], OTHER_WORDS]);
  } finally {
    restore();
  }
});

/** The box open with its words and a file the draft holds, and Send pressed: its reply is held until `release` (`landed`: only its answer). */
async function sendWithFile(landed = false, id?: string): Promise<{ added: string[][]; release: () => void; restore: () => void }> {
  const el = await open();
  const { added, restore } = attachFile(el, id);
  await until(() => added.flat().length === 1, LIMIT * 6);
  await settle(4);
  const release = holdReplies(landed);
  await pressSend(el);
  await settle(2);
  return { added, release, restore };
}

test.skipIf(!hasDom)('the reply is in the thread before its Send is answered, and the thread is left then: the file that went is no draft again', async () => {
  const { added, release, restore } = await sendWithFile(true);
  try {
    // The live stream brings the reply first.
    await until(() => stored.size === 1, LIMIT * 6);
    await readAgain();
    leave();
    release();
    await pastSavePause();
    expect([added.flat(), inbox.draftNow]).toEqual([['upl_late'], null]);
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('a Send with a file is refused after the person left: the draft keeps its words', async () => {
  inbox.replyModes = ['refuse-4xx'];
  const { added, release, restore } = await sendWithFile();
  try {
    leave();
    release();
    await until(() => replyPosts.length === 1, LIMIT * 6);
    await pastSavePause();
    expect([inbox.draftNow, added.flat()]).toEqual([WORDS, ['upl_late']]);
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('a Send with a file is refused after the person left and discarded the draft on the phone: the file does not come back', async () => {
  inbox.replyModes = ['refuse-4xx'];
  const { added, release, restore } = await sendWithFile(false, 'upl_gone');
  try {
    leave();
    inbox.draftNow = null;
    release();
    await until(() => replyPosts.length === 1, LIMIT * 6);
    await pastSavePause();
    expect([inbox.draftNow, added.flat()]).toEqual([null, ['upl_gone']]);
  } finally {
    restore();
  }
});

for (const left of [true, false]) {
  test.skipIf(!hasDom)(`no answer to a Send, and a file added ${left ? 'before the person left' : 'once the words are back in the box'}: its save names the draft that Send carries`, async () => {
    inbox.replyMode = 'hang';
    const saves: { body: string; sent_as?: string; files_add?: unknown[] }[] = [];
    let clears: string | undefined;
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).endsWith('/draft')) saves.push(JSON.parse(String(init.body)));
      if (String(input).endsWith('/reply')) clears = (JSON.parse(String(init!.body)) as { clear_draft?: string }).clear_draft;
      return inner(input, init);
    }) as typeof fetch;
    const el = await open();
    await pressSend(el);
    await settle(2);
    if (!left) await until(() => state(el).line === MAY_HAVE_GONE, LIMIT * 6);
    const { restore } = attachFile(el, 'upl_after');
    try {
      await settle(4);
      if (left) leave();
      await until(() => saves.some((s) => s.files_add?.length), LIMIT * 12);
      const save = saves.find((s) => s.files_add?.length)!;
      expect(clears).toBeTruthy();
      expect([save.body, save.sent_as]).toEqual([WORDS, clears]);
      if (left) return;
      // Other words are not what that Send carries.
      saves.length = 0;
      type(el, 'Something else.');
      await until(() => saves.length > 0, LIMIT * 6);
      expect(saves.map((s) => s.sent_as)).toEqual([undefined]);
    } finally {
      restore();
    }
  });
}

test.skipIf(!hasDom)("a reply still sending is drawn without a message id (it has none yet); landed, it has the Inbox's", async () => {
  inbox.replyMode = 'hang';
  const el = await open();
  await pressSend(el);
  await settle(2);
  // The newest: a Send an earlier case left unanswered may be drawn above it.
  const mine = () => [...el.querySelectorAll('article[data-author="person"] .ib-body')].at(-1);
  expect([mine()?.textContent, mine()?.hasAttribute('data-message-id')]).toEqual([WORDS, false]);
  write(inbox.hungBody!.key, inbox.hungBody!.words);
  await readAgain();
  await until(() => !!el.querySelector('article[data-author="person"] [data-message-id^="msg_"]'), LIMIT * 6);
});

/** The box as the person sees it: gone from the press until its Send ends (it stays in the page, hidden). */
const boxShown = (el: HTMLElement) => !!el.querySelector('.ib-rbox:not([hidden])');
const sendingNow = (el: HTMLElement) => !!el.querySelector('.ib-pfoot[data-sending-reply]');

for (const refused of [true, false]) {
  test.skipIf(!hasDom)(`the box leaves the screen in the frame the message is drawn, and ${refused ? 'comes back with every word, in focus, when the Send is refused' : 'stays closed once it went'}`, async () => {
    const release = holdReplies();
    if (refused) inbox.replyMode = 'refuse-4xx';
    const el = await open();
    const frames: string[] = [];
    const look = () => frames.push(`${boxShown(el) ? 'box' : 'no box'}, ${el.querySelector('article[data-author="person"]:last-of-type .ib-body')?.textContent === WORDS ? 'message' : 'no message'}`);
    look();
    const watch = new MutationObserver(look);
    watch.observe(el, { childList: true, subtree: true, attributes: true });
    await pressSend(el);
    await settle(3);
    expect([...new Set(frames)]).toEqual(['box, no message', 'no box, message']);
    expect(el.querySelector('[data-reply-button]')?.textContent).toContain('Reply');
    release();
    await until(() => !sendingNow(el), LIMIT * 6);
    await settle(3);
    watch.disconnect();
    // Never in both places, and never in neither.
    expect([...new Set(frames)].filter((f) => f === 'box, message' || f === 'no box, no message')).toEqual([]);
    if (!refused) return expect([boxShown(el), stored.size]).toEqual([false, 1]);
    expect([boxShown(el), state(el)]).toEqual([true, { line: 'The reply was not sent.', words: WORDS, sendable: true }]);
    expectFocusOn(el.querySelector('.ib-rbox textarea'));
    expect(inbox.draftNow).toBe(WORDS);
  });
}

test.skipIf(!hasDom)('Reply pressed while a Send is out shows an editable empty box; it stays for the next words once that Send went', async () => {
  const release = holdReplies();
  const el = await open();
  const clickAt = (button: Element | null, clientX: number, detail = 1) => act(() => void button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail, clientX, clientY: 20 })));
  const reply = () => el.querySelector('[data-reply-button]');
  clickAt(el.querySelector('.ib-rbox [data-reply-send]'), 300);
  expect([boxShown(el), sendingNow(el)]).toEqual([false, true]);
  // The second click of a double click on Send lands on what is there now: it does nothing. A press on Reply of its own,
  // as soon and in that very place (a coordinator's chat), counts.
  clickAt(reply(), 302, 2);
  expect(boxShown(el)).toBe(false);
  clickAt(reply(), 302);
  expect(boxShown(el)).toBe(true);
  const field = () => el.querySelector<HTMLTextAreaElement>('.ib-rbox:not([hidden]) textarea')!;
  expect([field().value, field().readOnly]).toEqual(['', false]);
  release();
  await until(() => !sendingNow(el), LIMIT * 6);
  await settle(3);
  expect([field().value, field().readOnly, stored.size]).toEqual(['', false, 1]);
});

for (const refused of [false, true]) {
  test.skipIf(!hasDom)(`the foot's Send carries the kept draft and its file, Reply, a next reply: the box goes at its press, the file goes once${refused ? ', and the refused draft comes back' : ''}`, async () => {
    const el = await open();
    const upload = `upl_kept_${refused}`;
    const file = attachFile(el, upload);
    const requests: { words: string; uploads?: string[] }[] = [];
    try {
      await until(() => file.added.flat().length === 1, LIMIT * 6);
      await settle(4);
      await act(async () => void el.querySelector('.ib-rbox textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
      await until(() => !el.querySelector('.ib-rbox'), LIMIT * 6);
      const release = holdReplies();
      const inner = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST' && String(input).endsWith('/reply')) requests.push(JSON.parse(String(init.body)));
        return inner(input, init);
      }) as typeof fetch;
      if (refused) inbox.replyModes = ['refuse-4xx'];
      await act(async () => el.querySelector<HTMLButtonElement>('[data-foot-buttons] button.ib-pri')!.click());
      await until(() => requests.length === 1, LIMIT * 6);
      act(() => el.querySelector<HTMLButtonElement>('[data-reply-button]')!.click());
      await settle(2);
      expect([boxShown(el), state(el).words]).toEqual([true, '']);
      type(el, 'Second');
      await pressSend(el);
      expect(boxShown(el)).toBe(false);
      release();
      await until(() => replyPosts.length === 2 && !sendingNow(el), LIMIT * 8);
      await settle(3);
      expect(requests.map((r) => [r.words, r.uploads ?? []])).toEqual([[WORDS, [upload]], ['Second', []]]);
      if (!refused) return expect([boxShown(el), [...stored.values()].map((r) => r.words)]).toEqual([false, [WORDS, 'Second']]);
      expect([boxShown(el), state(el).words, inbox.draftNow]).toEqual([true, WORDS, WORDS]);
    } finally {
      file.restore();
    }
  });
}

test.skipIf(!hasDom)('Reply pressed as the Send ends (the message has landed, the thread is being read): the box shows at once, and takes words', async () => {
  let read!: () => void;
  const reading = new Promise<void>((done) => (read = done));
  inbox.host = document.createElement('div');
  document.body.appendChild(inbox.host);
  act(() => {
    inbox.root = createRoot(inbox.host!);
    inbox.root.render(
      <div className="pn-inbox">
        <ThreadPane thread={threadNow(false, 1)} sent={null} onQuestions={() => {}} onChanged={() => reading} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone />
      </div>,
    );
  });
  await settle();
  const el = inbox.host;
  await pressSend(el);
  await until(() => stored.size === 1, LIMIT * 6);
  await settle(3);
  expect([boxShown(el), sendingNow(el)]).toEqual([false, true]);
  act(() => el.querySelector<HTMLButtonElement>('[data-reply-button]')!.click());
  expect(boxShown(el)).toBe(true);
  read();
  await until(() => !sendingNow(el), LIMIT * 6);
  await settle(3);
  expect([boxShown(el), el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')?.readOnly]).toEqual([true, false]);
});

for (const refused of [false, true]) {
  test.skipIf(!hasDom)(`a coordinator keeps the words and quote chosen during a Send that ${refused ? 'is refused' : 'goes through'}`, async () => {
    // Hold the first draft save, before the POST is built. A second Reply here
    // must change neither the optimistic message nor the request that follows it.
    const inner = globalThis.fetch;
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const sent: { words: string; quote?: { of: string } }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (String(input).includes('/draft')) await held;
        if (String(input).endsWith('/reply')) sent.push(JSON.parse(String(init.body)));
      }
      return inner(input, init);
    }) as typeof fetch;
    if (refused) inbox.replyMode = 'refuse-4xx';
    const el = await mount(false, true);
    const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
    expect(state(el).words).toBe(WORDS);
    expect(document.activeElement === field).toBe(false);
    const reply = (id: string) => act(() => el.querySelector<HTMLButtonElement>(`[data-message-reply="${id}"]`)!.click());
    const quote = () => el.querySelector('.ib-rbox [data-reply-quote]')?.getAttribute('data-reply-quote');
    try {
      reply(THREAD);
      expect(quote()).toBe(THREAD);
      await pressSend(el);
      await settle(2);
      expect([sendingNow(el), boxShown(el), field.readOnly, field.value]).toEqual([true, true, false, '']);
      expect(sent).toHaveLength(0);
      reply(ASKED);
      expect(quote()).toBe(ASKED);
      type(el, 'And check the dates.');
      expect(field.value).toBe('And check the dates.');
    } finally {
      release();
    }
    await until(() => !sendingNow(el), LIMIT * 6);
    await settle(3);
    expect(state(el).words).toBe('And check the dates.');
    expect(document.activeElement === field).toBe(true);
    expect(sent[0]?.quote?.of).toBe(THREAD);
    expect(quote()).toBe(ASKED);
    if (refused) {
      expect(state(el).sendable).toBe(false);
      const switchDraft = () => act(() => el.querySelector<HTMLButtonElement>('[data-chat-drafts] button')!.click());
      switchDraft();
      expect(state(el).words).toBe(WORDS);
      expect(quote()).toBe(THREAD);
      switchDraft();
      expect(state(el).words).toBe('And check the dates.');
      switchDraft();
      inbox.replyMode = 'ok';
      await pressSend(el);
      await until(() => !sendingNow(el), LIMIT * 6);
    }
    await until(() => inbox.draftNow === 'And check the dates.', LIMIT * 8);
    expect(inbox.draftNow).toBe('And check the dates.');
    expect(quote()).toBe(ASKED);
    await pressSend(el);
    await until(() => !sendingNow(el), LIMIT * 6);
    expect(sent.at(-1)?.words).toBe('And check the dates.');
    expect(sent.at(-1)?.quote?.of).toBe(ASKED);
    expect(quote()).toBeUndefined();
  });
}

test.skipIf(!hasDom)('five taps at the same spot each send a fresh draft even when the phone counts consecutive taps', async () => {
  const release = holdReplies();
  const el = await mount(false, true);
  const lines = [WORDS, 'Two new icons.', 'Three cards.', 'Four links.', 'Five rows.'];
  try {
    for (const [i, line] of lines.entries()) {
      if (i) type(el, line);
      const send = el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')!;
      expect(send.disabled).toBe(false);
      const tap = { bubbles: true, cancelable: true, detail: i + 1, clientX: 300, clientY: 20 };
      await act(async () => {
        send.dispatchEvent(new MouseEvent('pointerdown', tap));
        send.dispatchEvent(new MouseEvent('click', tap));
      });
      expect(state(el).words).toBe('');
    }
  } finally {
    release();
  }
  await until(() => stored.size === 5, LIMIT * 6);
  expect(replyPosts.map(p => p.words)).toEqual(lines);
  act(() => inbox.root!.render(pane(false, true)));
});

test.skipIf(!hasDom)('a coordinator ignores the second click after a fast refusal, but accepts an immediate retry', async () => {
  inbox.replyModes = ['refuse-4xx'];
  const el = await mount(false, true);
  const send = (detail: number) => act(async () => {
    const button = el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')!;
    const press = { bubbles: true, cancelable: true, detail, clientX: 300, clientY: 20 };
    button.dispatchEvent(new MouseEvent('pointerdown', press));
    button.dispatchEvent(new MouseEvent('click', press));
  });
  await send(1);
  await until(() => replyPosts.length === 1 && state(el).sendable, LIMIT * 6);
  expect(state(el).words).toBe(WORDS);
  await send(2);
  expect(replyPosts).toHaveLength(1);
  expect(state(el).sendable).toBe(true);
  await send(1);
  await until(() => stored.size === 1, LIMIT * 6);
  expect(replyPosts).toHaveLength(2);
});

for (const chat of [true, false]) {
  test.skipIf(!hasDom)(`five replies while the first is on its way, one refused in the middle (${chat ? 'chat' : 'ordinary'})`, async () => {
    const requests: { words: string; quote?: { of: string }; uploads?: string[] }[] = [];
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).endsWith('/reply')) requests.push(JSON.parse(String(init.body)));
      return inner(input, init);
    }) as typeof fetch;
    const release = holdReplies();
    inbox.replyModes = ['ok', 'ok', 'refuse-4xx', 'ok', 'ok'];
    const el = await mount(false, chat);
    await pressSend(el);
    if (!chat) act(() => el.querySelector<HTMLButtonElement>('[data-reply-button]')!.click());
    const lines = ['Second', 'Third', 'Fourth', 'Fifth'];
    try {
      await replyToFirst(el);
      const file = attachFile(el, `upl_second_${chat}`);
      try {
        await settle(2);
        for (const line of lines) {
          type(el, line);
          expect(state(el).words).toBe(line);
          if (line === 'Fourth') await chord(el);
          else await pressSend(el);
          expect(state(el).words).toBe('');
          expect(el.querySelector('.ib-rbox [data-reply-quote]')).toBeNull();
          expect(el.querySelector('.ib-rbox [data-reply-files]')).toBeNull();
          if (!chat) act(() => el.querySelector<HTMLButtonElement>('[data-reply-button]')!.click());
        }
      } finally {
        file.restore();
      }
      expect(requests).toHaveLength(0);
      const rows = [...el.querySelectorAll('article[data-sending] .ib-body')].map(row => row.textContent);
      expect(rows.slice(-5)).toEqual([WORDS, ...lines]);
      expect(el.querySelectorAll('article[data-sending] .ib-send-status')).toHaveLength(1);
      expect(el.querySelector('article[data-sending]:last-of-type .ib-send-status')?.textContent).toContain('Sending');
      type(el, 'Unsent sixth');
    } finally {
      release();
    }
    await until(() => replyPosts.length === 5 && !sendingNow(el), LIMIT * 8);
    expect(requests.map(r => r.words)).toEqual([WORDS, ...lines]);
    expect(requests.map(r => r.quote?.of)).toEqual([undefined, THREAD, undefined, undefined, undefined]);
    expect(requests.map(r => r.uploads)).toEqual([undefined, [`upl_second_${chat}`], undefined, undefined, undefined]);
    expect([...stored.values()].map(r => r.words)).toEqual([WORDS, 'Second', 'Fourth', 'Fifth']);
    // The stream replaces successful previews. The refused row still sits between two and four.
    act(() => inbox.root!.render(pane(false, chat)));
    await settle(2);
    const bodies = [...el.querySelectorAll('article[data-author="person"] .ib-body')].map(row => row.textContent);
    expect(bodies.slice(-5)).toEqual([WORDS, ...lines]);
    const failure = el.querySelector('[data-send-failed]')!;
    expect(failure.closest('article')!.textContent).toContain('Third');
    expect(state(el).words).toBe('Unsent sixth');
    act(() => failure.querySelector('button')!.click());
    await until(() => stored.size === 5 && !sendingNow(el), LIMIT * 8);
    act(() => inbox.root!.render(pane(false, chat)));
    expect(replyPosts[5]!.key).toBe(replyPosts[2]!.key);
    expect(el.querySelector('[data-send-failed]')).toBeNull();
    expect(state(el).words).toBe('Unsent sixth');
  });
}

test.skipIf(!hasDom)('a newly picked answer rides only the reply pressed with it', async () => {
  const release = holdReplies();
  const el = await mount(false, true);
  try {
    await pressSend(el);
    await settle(2);
    // A saved pick arrives during the first POST.
    act(() => inbox.root!.render(pane(true, true)));
    type(el, 'Start there.');
    await pressSend(el);
    expect(el.querySelector('.ib-rbox [data-reply-answers]')).toBeNull();
    type(el, 'Then check the logs.');
    await pressSend(el);
  } finally {
    release();
  }
  await until(() => replyPosts.length === 3, LIMIT * 6);
  act(() => inbox.root!.render(pane(false, true)));
  expect(replyPosts.map(p => [p.words, p.revisions])).toEqual([
    [WORDS, []], ['Start there.', [1]], ['Then check the logs.', []],
  ]);
});

test.skipIf(!hasDom)('two new drafts with identical words are two replies, even if the first Send is refused', async () => {
  const release = holdReplies();
  inbox.replyModes = ['refuse-4xx', 'ok', 'ok'];
  const el = await mount(false, true);
  try {
    await pressSend(el);
    for (let i = 0; i < 2; i++) {
      type(el, 'Again');
      const send = el.querySelector<HTMLButtonElement>('[data-reply-send]')!;
      act(() => { send.click(); send.click(); });
      expect(state(el).words).toBe('');
    }
  } finally {
    release();
  }
  await until(() => stored.size === 2 && !sendingNow(el), LIMIT * 6);
  expect(replyPosts.map(p => p.words)).toEqual([WORDS, 'Again', 'Again']);
  act(() => inbox.root!.render(pane(false, true)));
  expect(new Set(replyPosts.map(p => p.key)).size).toBe(3);
  expect(state(el).words).toBe(WORDS);
});

test.skipIf(!hasDom)('leaving a thread with three replies in flight and losing the second acknowledgement keeps all three once', async () => {
  const release = holdReplies();
  inbox.replyModes = ['ok', 'land-then-hang', 'ok'];
  const el = await mount(false, true);
  try {
    await pressSend(el);
    await settle(2);
    for (const words of ['Second while away', 'Third while away']) {
      type(el, words);
      await pressSend(el);
    }
    leave();
  } finally {
    release();
  }
  await until(() => stored.size === 3, LIMIT * 8);
  const back = await mount(false, true);
  expect(replyPosts.map(p => p.words)).toEqual([WORDS, 'Second while away', 'Third while away']);
  expect(back.querySelector('[data-send-failed], article[data-sending]')).toBeNull();
  expect(state(back).words).toBe('');
});

test.skipIf(!hasDom)('Reply during a coordinator Send keeps the new quote even before the person begins typing', async () => {
  const release = holdReplies();
  const el = await mount(false, true);
  const line = () => el.querySelector('.ib-rbox [data-reply-quote]')?.getAttribute('data-reply-quote');
  try {
    await pressSend(el);
    act(() => el.querySelector<HTMLButtonElement>(`[data-message-reply="${ASKED}"]`)!.click());
    expect(line()).toBe(ASKED);
  } finally {
    release();
  }
  await until(() => !sendingNow(el), LIMIT * 6);
  await settle(3);
  expect(line()).toBe(ASKED);
  expect(state(el).words).toBe('');
  act(() => el.querySelector<HTMLButtonElement>('[data-reply-quote-remove]')!.click());
  expect(line()).toBeUndefined();
});

test.skipIf(!hasDom)('Send at the same spot after reopening with a quote is a fresh press, even inside the double click window', async () => {
  const el = await open();
  const clickSend = () => act(() => {
    el.querySelector('[data-reply-send]')!.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true, detail: 1, clientX: 300, clientY: 20,
    }));
  });
  const clock = performance.now;
  const at = performance.now();
  try {
    // Keep slow runners inside the guard interval. The draft and POST run on real timers.
    performance.now = () => at;
    clickSend();
    await until(() => stored.size === 1 && !sendingNow(el), LIMIT * 6);
    await replyToFirst(el);
    type(el, 'Which terms?');
    expect(state(el)).toEqual({ words: 'Which terms?', line: null, sendable: true });
    expect(el.querySelector('[data-reply-quote]')).not.toBeNull();
    clickSend();
    expect(sendingNow(el)).toBe(true);
    await until(() => stored.size === 2, LIMIT * 6);
    expect(replyPosts.map(p => p.words)).toEqual([WORDS, 'Which terms?']);
  } finally {
    performance.now = clock;
  }
});

test.skipIf(!hasDom)('a reopened window recovers a refused queued reply with its quote, file and answer', async () => {
  const requests: { idempotency_key: string; quote?: { of: string }; uploads?: string[]; questions: unknown[] }[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' && String(input).endsWith('/reply')) requests.push(JSON.parse(String(init.body)));
    return inner(input, init);
  }) as typeof fetch;
  const release = holdReplies();
  inbox.replyModes = ['ok', 'refuse-4xx', 'ok'];
  const el = await mount(false, true);
  await pressSend(el);
  await settle(2);
  act(() => inbox.root!.render(pane(true, true)));
  act(() => el.querySelector<HTMLButtonElement>(`[data-message-reply="${THREAD}"]`)!.click());
  const file = attachFile(el, 'upl_recover');
  try {
    await settle(2);
    type(el, 'A reply to recover.');
    await pressSend(el);
    expect(keptReplies(THREAD).map(d => d.preview.words)).toEqual(['A reply to recover.']);
  } finally {
    file.restore();
    release();
  }
  await until(() => !!el.querySelector('[data-send-failed]'), LIMIT * 6);
  leave();
  resetLoneInboxQueryClientForTests();
  const back = await mount(true, true);
  const row = back.querySelector('[data-send-failed]')!.closest('article')!;
  expect(row.textContent).toContain('A reply to recover.');
  expect(row.textContent).toContain('late.txt');
  expect(requests).toHaveLength(2);
  act(() => row.querySelector<HTMLButtonElement>('[data-send-failed] button')!.click());
  await until(() => stored.size === 2, LIMIT * 6);
  expect(requests[2]).toEqual(requests[1]!);
  expect(requests[2]!.quote?.of).toBe(THREAD);
  expect(requests[2]!.uploads).toEqual(['upl_recover']);
  expect(requests[2]!.questions).toHaveLength(1);
  expect(keptReplies(THREAD)).toHaveLength(0);
  act(() => inbox.root!.render(pane(true, true)));
});

test.skipIf(!hasDom)('if storage is full, a second Send leaves the new words in the editor', async () => {
  const release = holdReplies();
  const el = await mount(false, true);
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
  try {
    await pressSend(el);
    type(el, 'Still waiting here.');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true, value: new Proxy(localStorage, {
        get(target, key) {
          if (key === 'setItem') return () => { throw new DOMException('Full', 'QuotaExceededError'); };
          return Reflect.get(target, key);
        },
      }),
    });
    await pressSend(el);
    expect(state(el).words).toBe('Still waiting here.');
    expect(el.querySelectorAll('article[data-sending]').length).toBe(1);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', storage);
    release();
  }
  await until(() => !sendingNow(el), LIMIT * 6);
  expect(replyPosts.map(p => p.words)).toEqual([WORDS]);
  expect(state(el).words).toBe('Still waiting here.');
});

test.skipIf(!hasDom)('pressing Send keeps the caret in the open chat, even when a pick had focus', async () => {
  const release = holdReplies();
  const el = await mount(false, true);
  const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  const send = el.querySelector<HTMLButtonElement>('[data-reply-send]')!;
  try {
    field.focus();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    send.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    send.focus();
    await pressSend(el);
    expectFocusOn(field);
    type(el, 'Next words');
  } finally {
    release();
  }
  await until(() => !sendingNow(el), LIMIT * 6);
  expectFocusOn(field);
  expect(state(el).words).toBe('Next words');
});

/** A plain Enter in the box: whether the field keeps it, as a new line. */
const enterKey = (el: HTMLElement) => {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  act(() => void el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!.dispatchEvent(event));
  return !event.defaultPrevented;
};

test.skipIf(!hasDom)('in a coordinator’s chat Enter sends, two quick ones once, and an empty box’s Enter says and sends nothing', async () => {
  const release = holdReplies();
  const el = await mount(false, true);
  try {
    expect(state(el).words).toBe(WORDS);
    expect(enterKey(el)).toBe(false);
    expect(enterKey(el)).toBe(false);
  } finally {
    release();
  }
  await until(() => stored.size === 1 && !busy(el), LIMIT * 6);
  await settle(3);
  expect(enterKey(el)).toBe(false);
  await settle(3);
  expect([replyPosts.map((p) => p.words), state(el).line, state(el).words]).toEqual([[WORDS], null, '']);
});

test.skipIf(!hasDom)('in an ordinary thread Enter is a new line', async () => {
  const el = await open();
  expect(enterKey(el)).toBe(true);
  await settle(2);
  expect(replyPosts.length).toBe(0);
});
