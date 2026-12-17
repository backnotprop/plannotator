/**
 * A window open across an update of its Inbox (QA 0.29.39, fault 1): a part pressed after the update cannot arrive,
 * its file name is gone. What regresses: the window stays on "This page was updated" instead of reloading onto the new
 * build; or the press that found it (New message) is lost over the reload, or done twice; or it reloads for a dropped line (the entry is still there), for an error that is not a missing part, or over
 * and over.
 */
import { afterEach, expect, test } from 'bun:test';
import { holdPress, reloadOntoNewBuild, takePress, type NewBuildDeps } from './newBuild';

const missing = new TypeError('Failed to fetch dynamically imported module: http://localhost:19432/assets/AttachmentPane-CojFtoWk.js');
const store = new Map<string, string>();
(globalThis as { sessionStorage?: unknown }).sessionStorage ??= {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
};

afterEach(() => sessionStorage.removeItem('plannotator-inbox-reloaded-onto-build'));

function world(gone: boolean, saved = true) {
  const reloads: number[] = [];
  const deps: NewBuildDeps = {
    gone: async () => gone,
    reload: async (mark) => {
      if (!saved) return false;
      mark();
      reloads.push(1);
      return true;
    },
  };
  return { deps, reloads };
}

test('a part whose file is gone with the entry reloads the window onto the new build, once a minute at most', async () => {
  const { deps, reloads } = world(true);
  await reloadOntoNewBuild(missing, deps);
  expect(reloads.length).toBe(1);
  await reloadOntoNewBuild(missing, deps);
  expect(reloads.length).toBe(1);
});

test('a dropped line (the entry still there), another error, or words that could not be saved: no reload', async () => {
  const lineDropped = world(false);
  await reloadOntoNewBuild(missing, lineDropped.deps);
  expect(lineDropped.reloads.length).toBe(0);
  const other = world(true);
  await reloadOntoNewBuild(new Error('Cannot read properties of null'), other.deps);
  expect(other.reloads.length).toBe(0);
  const unsaved = world(true, false);
  await reloadOntoNewBuild(missing, unsaved.deps);
  expect(unsaved.reloads.length).toBe(0);
  // Not marked: a later failure, once the words are saved, still reloads.
  const later = world(true);
  await reloadOntoNewBuild(missing, later.deps);
  expect(later.reloads.length).toBe(1);
});

test('a New message pressed while its part was on its way is done once after the reload; one let go before is not', async () => {
  const release = holdPress('compose', { body: 'Ship it' });
  await reloadOntoNewBuild(missing, world(true).deps);
  release();
  expect(takePress<{ body: string }>('compose')).toEqual({ body: 'Ship it' });
  expect(takePress('compose')).toBeNull();
  sessionStorage.removeItem('plannotator-inbox-reloaded-onto-build');
  holdPress('compose', {})();
  await reloadOntoNewBuild(missing, world(true).deps);
  expect(takePress('compose')).toBeNull();
});
