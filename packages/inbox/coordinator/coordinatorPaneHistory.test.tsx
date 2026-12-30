/** Drive the real route writer and browser history. A closed coordinator file used to be
 * the entry immediately under the chat, and a phone's Threads screen had no entry at all. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { readRoute, routeOf } from '../app/route';
import { writeRoute } from '../app/writeRoute';
import { closeTo } from '../app/focus';
import { fullFromSide } from '../fullScreenOrigin';
import { fileOpener } from '../thread/openFile';
import { resetCoordinatorsForTest, setCoordinatorsForTest } from './coordinatorStore';
import { phoneTabs, showPhoneTabs } from './paneHistory';

const hasDom = typeof document !== 'undefined';
const chat = 'msg_01K7PENDINGPANECHAT00000001';
const file = { id: 'att_01K7PENDINGPANEFILE00000001', version: 'current' as const, focus: null };
const address = '#thread=' + chat;
const open = fileOpener({ get current() { return readRoute(); } });
const original = hasDom ? window.matchMedia : null;
const originalFetch = globalThis.fetch;
const coordinator = { thread_id: chat, id: 'coo_01KBZ0000000000000000000AB', name: 'Release', managed: [] } as unknown as InboxCoordinator;

beforeEach(() => {
  if (!hasDom) return;
  globalThis.fetch = Object.assign(async () => Response.json({}), { preconnect: originalFetch.preconnect });
  setCoordinatorsForTest(true, [coordinator]);
  window.history.replaceState(null, '', '#grid');
  writeRoute(routeOf(address));
});
afterEach(() => {
  if (!hasDom) return;
  globalThis.fetch = originalFetch;
  window.matchMedia = original!;
  resetCoordinatorsForTest();
  window.history.replaceState(null, '', '/');
});

async function traverse(direction: 'back' | 'forward') {
  const landed = new Promise<void>((done) => window.addEventListener('popstate', () => done(), { once: true }));
  window.history[direction]();
  await landed;
  return readRoute();
}

test.skipIf(!hasDom)('opening, changing and closing files leaves Back and Forward on real destinations', async () => {
  open(file);
  open({ ...file, linked: 'next.html' });
  open({ ...file, focus: 'comment' }, { back: true });
  expect(readRoute().file?.focus).toBe('comment');
  open(null, { closes: true });
  expect((await traverse('back')).page).toBe('grid');
  expect((await traverse('forward')).thread).toBe(chat);
  expect(readRoute().file).toBeNull();
});

test.skipIf(!hasDom)('a named file and an attachment it becomes share the chat entry, also on a linked coordinator', async () => {
  setCoordinatorsForTest(true, [{ ...coordinator, machine: 'ibx_01K00000000000000000000000' }]);
  const named = { ...readRoute(), ref: { messageId: chat, path: 'notes.md' } };
  writeRoute(named);
  expect(readRoute().ref?.path).toBe('notes.md');
  closeTo({ ...readRoute(), ref: null });
  writeRoute(named);
  open(file);
  open(null);
  expect((await traverse('back')).page).toBe('grid');
  await traverse('forward');
  expect(window.location.hash).toBe(address);
});

test.skipIf(!hasDom)('the full screen exit still restores the pane, without consuming browser history', async () => {
  open(file);
  open({ ...file, view: 'full' }, { move: 'switch-full' });
  expect(fullFromSide(window.history.state)).toBe(true);
  open({ ...file, view: 'side' }, { move: 'exit-full' });
  expect(fullFromSide(window.history.state)).toBe(false);
  expect(readRoute().file?.view).toBe('side');
  open({ ...file, id: file.id + 'B', view: 'full' }, { move: 'open-full' });
  open({ ...file, id: file.id + 'B', view: 'side' }, { move: 'exit-full' });
  expect(readRoute().file?.id).toBe(file.id);
  expect((await traverse('back')).page).toBe('grid');
});

test.skipIf(!hasDom)('a picture opened full screen from the chat is its own entry: Back and its close both return to the chat', async () => {
  open({ ...file, view: 'full' });
  await traverse('back');
  expect(window.location.hash).toBe(address);
  await traverse('forward');
  expect(readRoute().file?.view).toBe('full');
  const landed = new Promise<void>((done) => window.addEventListener('popstate', () => done(), { once: true }));
  open(null, { closes: true });
  await landed;
  expect(window.location.hash).toBe(address);
  expect((await traverse('back')).page).toBe('grid');
});

test.skipIf(!hasDom)('leaving for another page and visiting the same chat again cannot uncover an old image', async () => {
  open(file);
  writeRoute(routeOf('#drafts'));
  writeRoute(routeOf(address));
  open(file);
  open(null);
  expect((await traverse('back')).page).toBe('drafts');
  expect((await traverse('back')).thread).toBe(chat);
  expect(window.location.hash).toBe(address);
  expect((await traverse('back')).page).toBe('grid');
});

test.skipIf(!hasDom)('reload and a fresh link read the open tab from the address until it closes', async () => {
  open({ ...file, focus: 'first' });
  expect(routeOf(window.location.hash).file?.focus).toBe('first');
  open(null);
  expect(routeOf(window.location.hash).file).toBeNull();
  writeRoute(routeOf(address + '&file=' + file.id + '&at=next'));
  expect(readRoute().file?.focus).toBe('next');
  expect((await traverse('back')).page).toBe('grid');
});

test.skipIf(!hasDom)('a phone gives the whole pane one stop, even when switching between a worker and chat files', async () => {
  window.matchMedia = () => ({ matches: true }) as MediaQueryList;
  showPhoneTabs(chat, null, false);
  showPhoneTabs(chat, { id: 'worker' }, false);
  await traverse('back');
  expect(phoneTabs(chat)).toBeNull();
  await traverse('forward');
  expect(phoneTabs(chat)?.target?.id).toBe('worker');
  open(file);
  expect(phoneTabs(chat)).toBeNull();
  expect((await traverse('back')).thread).toBe(chat);
  expect(readRoute().file).toBeNull();
  expect((await traverse('forward')).file?.id).toBe(file.id);
  open(null, { closes: true });
  await traverse('back');
  expect(phoneTabs(chat)).toBeNull();
  await traverse('forward');
  expect(readRoute().file).toBeNull();
  expect(phoneTabs(chat)?.target).toBeNull();
});

test.skipIf(!hasDom)('a phone opens an attachment directly from chat and Back goes to chat', async () => {
  window.matchMedia = () => ({ matches: true }) as MediaQueryList;
  open(file);
  expect((await traverse('back')).thread).toBe(chat);
  expect(window.location.hash).toBe(address);
  expect((await traverse('forward')).file?.id).toBe(file.id);
});

test.skipIf(!hasDom)('ordinary threads still have their own file history', async () => {
  writeRoute(routeOf('#thread=msg_ordinary'));
  open(file);
  expect((await traverse('back')).thread).toBe('msg_ordinary');
  expect((await traverse('forward')).file?.id).toBe(file.id);
});
