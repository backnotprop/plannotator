/**
 * "Reconnecting…" and its Reload with a thread open and no list beside it (thread/ThreadSlot.tsx, ReconnectingLine.tsx).
 * On a phone the list column is hidden under an open thread (inbox.css), and the thread pane shows no failed line for
 * a thread already on screen, so the list's line is at the thread's foot instead, as the stale page notice moves into
 * the thread. Beside the list it stays the list's alone.
 *
 * And what pressing it during an outage does with a reply being typed (app/usePageReload.ts, stalePage.ts
 * `reloadOntoInbox`): the save fails, so the page does not reload; the toast offers "Reload anyway"; the words are kept
 * in the browser's storage (replyWordsKept.ts), so even "Reload anyway" brings them back in the thread.
 *
 * A link that hangs instead: thread/reconnectHang.test.tsx. The world (the slot, the window's Reload, the stubbed
 * Inbox): thread/reconnectFootWorld.tsx.
 *
 * What regresses if this fails: a phone with a thread open during an outage has no Reload; the line shows twice beside
 * the list; Reload during an outage reloads over a reply being typed, or keeps its words nowhere but the page; keyboard
 * focus on the foot's Reload falls to the page as the line goes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { closeWorld, draw, footReload, hasDom, KEPT, keptFor, openWorld, settle, THREAD, typeInto, world } from './reconnectFootWorld';

beforeEach(() => {
  if (hasDom) openWorld();
});
afterEach(async () => {
  if (hasDom) await closeWorld();
});

test.skipIf(!hasDom)('on a phone with a thread open, the line and its Reload are at the thread\'s foot while the stream is dead, and only then', async () => {
  const page = draw({ phone: true, stacked: false, dead: false });
  await settle();
  expect(page.querySelector('.ib-pfoot')).not.toBeNull();
  expect(page.querySelector('[data-inbox-reconnecting]')).toBeNull();
  draw({ phone: true, stacked: false, dead: true });
  expect(footReload(page)?.textContent).toBe('Reload');
  // Above the reply box, inside the foot: one line, no row of its own at rest.
  const foot = page.querySelector('.ib-pfoot')!;
  expect(foot.firstElementChild?.hasAttribute('data-inbox-reconnecting')).toBe(true);
  draw({ phone: true, stacked: false, dead: false });
  expect(page.querySelector('[data-inbox-reconnecting]')).toBeNull();
});

test.skipIf(!hasDom)("keyboard focus on the foot's Reload as the line goes moves to the reply box, not to the page", async () => {
  const page = draw({ phone: true, stacked: false, dead: true });
  await settle();
  act(() => footReload(page)!.focus());
  draw({ phone: true, stacked: false, dead: false });
  expect(footReload(page) === null).toBe(true);
  // The reply box's own field, found the way ReconnectingLine finds it.
  expectFocusOn(page.querySelector('.ib-pfoot .ib-rbox textarea'), 'the reply box');
});

test.skipIf(!hasDom)('a stacked window (no list beside the thread) has it at the foot too; beside the list the pane has none', async () => {
  const page = draw({ phone: false, stacked: true, dead: true });
  await settle();
  expect(footReload(page)).not.toBeNull();
  draw({ phone: false, stacked: false, dead: true });
  expect(page.querySelector('[data-inbox-reconnecting]')).toBeNull();
});

test.skipIf(!hasDom)('Reload during an outage with a reply being typed: no reload, the toast offers Reload anyway, the words are kept in the browser', async () => {
  const page = draw({ phone: true, stacked: false, dead: true });
  await settle();
  const field = page.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  expect(field.value).toBe(KEPT);
  field.focus();
  typeInto(field, 'cap it at 30 s');
  world.down = true;
  await act(async () => footReload(page)!.click());
  await settle(6);
  // The save failed, so the page stays: the words are still in the box, and the toast says why.
  expect(world.reloads).toBe(0);
  expect(field.value).toBe(`${KEPT}cap it at 30 s`);
  expect(world.toasts.map((toast) => toast.action?.label)).toEqual(['Reload anyway']);
  // Kept in the browser's storage for the thread, so the page loaded again brings them back.
  expect(keptFor(THREAD)).toEqual([`${KEPT}cap it at 30 s`]);
  // The person chose to go anyway: the page goes as it is.
  world.toasts[0]!.action!.onPress();
  expect(world.reloadsAnyway).toBe(1);
  expect(footReload(page)?.textContent).toBe('Reload');
});
