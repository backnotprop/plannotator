/**
 * The Spaces page's own address, `/spaces` and `/spaces/<id>` (spacesPath.ts): the router reads it, writes it with
 * pushState, leaves it for `/#…` on any other page, and turns the alias `#spaces=<id>` into it in place. What
 * regresses: a reload of `/spaces/<id>` opening the Inbox, another page written under `/spaces/<id>#…`, Back not
 * returning to the space, or the alias left in the address.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { readRoute } = (hasDom ? await import('../app/route') : {}) as typeof import('../app/route');
const { writeRoute } = (hasDom ? await import('../app/writeRoute') : {}) as typeof import('../app/writeRoute');
const { spacesHashOfPath } = await import('./spacesPath');

const ID = 'pln_3de1a8f1e2b043cdaf11a6aefa63d4ad';
const at = () => window.location.pathname + window.location.hash;
// The window's own origin (happy-dom starts at about:blank, where a path cannot be pushed).
if (hasDom) (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('http://127.0.0.1:4000/');
afterEach(() => {
  if (hasDom) window.history.replaceState(null, '', '/');
});

test('a path reads as its hash; any other path reads as nothing', () => {
  expect(spacesHashOfPath('/spaces')).toBe('#spaces');
  expect(spacesHashOfPath(`/spaces/${ID}`)).toBe(`#spaces=${ID}`);
  expect(spacesHashOfPath('/')).toBe('');
  expect(spacesHashOfPath('/spaces/a/b')).toBe('');
});

test.skipIf(!hasDom)('reload at /spaces/<id> opens the space; a hash there wins', () => {
  window.history.replaceState(null, '', `/spaces/${ID}`);
  expect(readRoute()).toMatchObject({ page: 'spaces', space: ID });
  window.history.replaceState(null, '', '/spaces');
  expect(readRoute()).toMatchObject({ page: 'spaces', space: null });
  window.history.replaceState(null, '', `/spaces/${ID}#settings`);
  expect(readRoute().page).toBe('settings');
});

test.skipIf(!hasDom)('writes: the space at its path, another page back on /#…, Back returns to the space', async () => {
  window.history.replaceState(null, '', '/#spaces');
  writeRoute({ page: 'spaces', project: null, thread: null, space: ID });
  expect(at()).toBe(`/spaces/${ID}`);
  writeRoute({ page: 'inbox', project: null, thread: 'msg_01M9TV6QMZHXANRGCV63SZA5Q9' });
  expect(at()).toBe('/#thread=msg_01M9TV6QMZHXANRGCV63SZA5Q9');
  window.history.back();
  await new Promise((done) => setTimeout(done, 50));
  expect(at()).toBe(`/spaces/${ID}`);
  expect(readRoute()).toMatchObject({ page: 'spaces', space: ID });
});

test.skipIf(!hasDom)('the alias #spaces=<id> becomes the path in place (no new history entry)', () => {
  window.history.replaceState(null, '', `/#spaces=${ID}`);
  const length = window.history.length;
  writeRoute({ page: 'spaces', project: null, thread: null, space: ID }, { replace: true });
  expect(at()).toBe(`/spaces/${ID}`);
  expect(window.history.length).toBe(length);
  // Without `replace` too (the sidebar row clicked on the alias): the address moves, the history does not grow.
  window.history.replaceState(null, '', '/#spaces');
  writeRoute({ page: 'spaces', project: null, thread: null, space: null });
  expect(at()).toBe('/spaces');
  expect(window.history.length).toBe(length);
});
