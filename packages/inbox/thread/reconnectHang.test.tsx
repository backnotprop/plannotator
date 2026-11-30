/**
 * The "Reconnecting…" line's Reload when the link HANGS (a phone's stalled connection: requests get no answer rather
 * than failing). A draft save waits up to 20 s for its answer (apiWrite.ts WRITE_IDLE_MS); Reload gives up after 8 s
 * (stalePage.ts RELOAD_FLUSH_MS) and offers "Reload anyway". The words of a save still waiting are in the browser's
 * storage (replyWordsKept.ts) from the moment it was queued until the Inbox confirms it (replyDraft.ts `onTheirWay`),
 * so the next page has them back in the thread, saved on the draft they were typed over; a confirmed save leaves no copy.
 *
 * What regresses if this fails: "Reload anyway" while a reply's save hangs loses the reply; a confirmed save leaves a
 * stale copy in the browser.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { answerHeld, closeWorld, draw, footReload, hasDom, KEPT, keptFor, openWorld, pageGone, settle, THREAD, typeInto, world } from './reconnectFootWorld';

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
