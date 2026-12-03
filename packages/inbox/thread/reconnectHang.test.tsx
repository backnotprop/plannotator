/**
 * The "Reconnecting…" line's Reload when the link HANGS (a phone's stalled connection: requests get no answer rather
 * than failing). A draft save waits up to 20 s for its answer (apiWrite.ts WRITE_IDLE_MS); Reload gives up after 8 s
 * (stalePage.ts RELOAD_FLUSH_MS) and offers "Reload anyway". The words of a save still waiting are in the browser's
 * storage (replyWordsKept.ts) from the moment it was queued until the Inbox confirms it (replyDraft.ts `onTheirWay`),
 * so the next page has them back in the thread, saved on the draft they were typed over; a confirmed save leaves no copy.
 *
 * What regresses if this fails: "Reload anyway" while a reply's save hangs loses the reply; a confirmed save leaves a
 * stale copy in the browser; words thrown away (Discard, a Send, an emptied box) while a save hangs come back on the
 * next page; an older save's answer drops the copy of newer words still waiting.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { answerHeld, closeWorld, draw, drawFloaterDraft, emptyBox, footReload, hasDom, KEPT, keptFor, openWorld, pageGone, settle, THREAD, typeInto, world } from './reconnectFootWorld';

const { resetReplyDraftPageForTests } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');

beforeEach(() => {
  if (hasDom) openWorld();
});
afterEach(async () => {
  if (hasDom) await closeWorld();
});

test.skipIf(!hasDom)('Reload while the link hangs, then Reload anyway: the reply whose save has no answer yet is kept in the browser and comes back when the thread opens', async () => {
  world.flushMs = 300;
  const page = draw({ phone: true, stacked: false, dead: true });
  await settle();
  const field = page.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  field.focus();
  world.hang = true;
  typeInto(field, 'cap it at 30 s');
  await act(async () => footReload(page)!.click());
  // Past Reload's wait: its save is still waiting for an answer (a stalled link holds it up to 20 s).
  await settle(6, 100);
  expect(world.reloads).toBe(0);
  expect(world.held.length).toBe(1);
  expect(world.toasts.map((toast) => toast.action?.label)).toEqual(['Reload anyway']);
  expect(keptFor(THREAD)).toEqual([`${KEPT}cap it at 30 s`]);
  world.toasts[0]!.action!.onPress();
  expect(world.reloadsAnyway).toBe(1);
  // The page goes (the reload): its save is never answered, and the next page opens the thread.
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  pageGone();
  resetReplyDraftPageForTests();
  world.hang = false;
  const next = draw({ phone: true, stacked: false, dead: false });
  await settle(8);
  expect(next.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')?.value).toBe(`${KEPT}cap it at 30 s`);
  // Saved on the draft they were typed over (unchanged meanwhile); the browser's copy goes once that save is answered.
  expect(world.stored).toBe(`${KEPT}cap it at 30 s`);
  expect(keptFor(THREAD)).toEqual([]);
});

test.skipIf(!hasDom)('a reply save waiting for its answer is kept in the browser; once the Inbox confirms it, no copy is left', async () => {
  const page = draw({ phone: true, stacked: false, dead: false });
  await settle();
  const field = page.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  field.focus();
  world.hang = true;
  typeInto(field, 'Ship it.');
  // Past the pause in typing: the save is on its way, with no answer.
  await settle(4, 200);
  expect(world.held.length).toBe(1);
  expect(keptFor(THREAD)).toEqual([`${KEPT}Ship it.`]);
  world.hang = false;
  await act(async () => answerHeld());
  await settle();
  expect(world.stored).toBe(`${KEPT}Ship it.`);
  expect(keptFor(THREAD)).toEqual([]);
});

/** The pane's box, its words typed and their save on its way with no answer (the link hangs). */
async function typedWhileHanging(words: string, phone = true) {
  const page = draw({ phone, stacked: false, dead: false });
  await settle();
  const field = page.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  field.focus();
  world.hang = true;
  typeInto(field, words);
  await settle(4, 200);
  expect(world.held.length).toBe(1);
  expect(keptFor(THREAD)).toEqual([`${KEPT}${words}`]);
  return { page, field };
}

test.skipIf(!hasDom)('Discard while a save hangs: the browser keeps no copy, and the next page does not bring the words back', async () => {
  // A wide window: the bin is in the box's row (a phone's box has none).
  const { page } = await typedWhileHanging('Throw this away.', false);
  await act(async () => page.querySelector<HTMLButtonElement>('[data-reply-discard]')!.click());
  await settle(2);
  expect(keptFor(THREAD)).toEqual([]);
  // The page goes (a reload) with the save still unanswered; the next page opens the thread.
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  pageGone();
  resetReplyDraftPageForTests();
  world.hang = false;
  const next = draw({ phone: false, stacked: false, dead: false });
  await settle(8);
  expect((next.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')?.value ?? '').includes('Throw this away.')).toBe(false);
  expect(keptFor(THREAD)).toEqual([]);
});

test.skipIf(!hasDom)("the thread's floating window sends while the pane's save hangs: the browser keeps no copy of the words sent", async () => {
  const floater = drawFloaterDraft();
  await typedWhileHanging('Sent from the other box.');
  // The floating window's Send: its own saves are answered (it has none waiting), the reply goes, then `sent`.
  await act(async () => {
    await floater.current!.claim();
    floater.current!.sent();
  });
  await settle(2);
  expect(keptFor(THREAD)).toEqual([]);
});

test.skipIf(!hasDom)('the box emptied while an earlier save hangs: the browser keeps no copy of the words that were taken out', async () => {
  const { field } = await typedWhileHanging('Not this after all.');
  emptyBox(field);
  // Past the pause in typing: the empty box's save waits behind the one with no answer.
  await settle(4, 200);
  expect(world.held.length).toBe(1);
  expect(keptFor(THREAD)).toEqual([]);
});

test.skipIf(!hasDom)("an older save's answer while a newer one waits: the browser keeps the newer words", async () => {
  const { field } = await typedWhileHanging('a');
  typeInto(field, 'b');
  // Past the pause in typing: the newer save waits behind the one with no answer, and its words are the copy.
  await settle(4, 200);
  expect(world.held.length).toBe(1);
  expect(keptFor(THREAD)).toEqual([`${KEPT}ab`]);
  // Only the older save is answered; the newer one then goes, and the link still holds it.
  await act(async () => answerHeld());
  await settle();
  expect(world.stored).toBe(`${KEPT}a`);
  expect(world.held.length).toBe(1);
  expect(keptFor(THREAD)).toEqual([`${KEPT}ab`]);
});
