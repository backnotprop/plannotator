/**
 * Settings' "Copy shimmer" switch (the config store's `copyShimmer`): on by
 * default, kept in one cookie (no config.json key, so every surface in the
 * browser reads the same choice), and followed at once by the shimmer.
 *
 * Failures to catch: the default turns the shimmer off; the cookie is not
 * read back, or a stray value turns it off; a flip of the switch needs a
 * reload; the switch turns on a shimmer the host never turned on; following
 * the switch at import seeds the theme cookie (the Inbox lost "match system").
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { resetStorageBackend, setStorageBackend } from './storage';
import { SETTINGS } from '../config/settings';
import { configStore } from '../config/configStore';
import { getCopyShimmer, resetCopyShimmer, setCopyShimmer } from './copyShimmer';
import { followCopyShimmerSetting } from './copyShimmerSetting';

const stops: Array<() => void> = [];

function memoryStorage(): Map<string, string> {
  const values = new Map<string, string>();
  setStorageBackend({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  });
  return values;
}

afterEach(() => {
  while (stops.length) stops.pop()!();
  configStore.set('copyShimmer', true);
  resetCopyShimmer();
  resetStorageBackend();
});

describe('Copy shimmer setting', () => {
  // In a process of its own: the store is still unresolved there, as at a page's import, whatever ran before this file.
  test('following the switch resolves no settings: no default is written before the app installs its own', () => {
    const script = `
      const { setStorageBackend } = await import('./storage');
      const { getCopyShimmer, setCopyShimmer } = await import('./copyShimmer');
      const { followCopyShimmerSetting } = await import('./copyShimmerSetting');
      const values = new Map([['plannotator-copy-shimmer', 'false']]);
      setStorageBackend({ getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v), removeItem: (k) => void values.delete(k) });
      setCopyShimmer(true);
      const stop = followCopyShimmerSetting();
      console.log(JSON.stringify([getCopyShimmer(), [...values.keys()]]));
      stop();
      process.exit(0);
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script], { cwd: import.meta.dir });
    expect(run.stderr.toString()).toBe('');
    expect(JSON.parse(run.stdout.toString())).toEqual([false, ['plannotator-copy-shimmer']]);
  });

  test('on by default; reads only an explicit true or false, and is cookie-only', () => {
    const values = memoryStorage();
    expect(SETTINGS.copyShimmer.defaultValue).toBe(true);
    expect(SETTINGS.copyShimmer.fromCookie()).toBeUndefined();

    SETTINGS.copyShimmer.toCookie(false);
    expect(values.get('plannotator-copy-shimmer')).toBe('false');
    expect(SETTINGS.copyShimmer.fromCookie()).toBe(false);
    SETTINGS.copyShimmer.toCookie(true);
    expect(SETTINGS.copyShimmer.fromCookie()).toBe(true);

    values.set('plannotator-copy-shimmer', 'no');
    expect(SETTINGS.copyShimmer.fromCookie()).toBeUndefined();
    expect(SETTINGS.copyShimmer.serverKey).toBeUndefined();
  });

  test('the shimmer follows the switch at once, and only where the host turned it on', () => {
    const values = memoryStorage();
    configStore.set('copyShimmer', true);
    setCopyShimmer(true);
    stops.push(followCopyShimmerSetting());
    expect(getCopyShimmer()).toBe(true);

    configStore.set('copyShimmer', false);
    expect(values.get('plannotator-copy-shimmer')).toBe('false');
    expect(getCopyShimmer()).toBe(false);

    configStore.set('copyShimmer', true);
    expect(getCopyShimmer()).toBe(true);

    setCopyShimmer(false);
    expect(getCopyShimmer()).toBe(false);
  });

  test('a page that loads with the switch off starts with the shimmer off', () => {
    memoryStorage();
    configStore.set('copyShimmer', false);
    setCopyShimmer(true);
    stops.push(followCopyShimmerSetting());
    expect(getCopyShimmer()).toBe(false);
  });
});
