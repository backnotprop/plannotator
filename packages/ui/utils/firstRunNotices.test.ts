/**
 * The two one-time notices (toasts) that kept "seen" only in a cookie (#1052): the notice after a background
 * auto-update, and code review's "Viewed as you scroll" note. The server keeps "seen" too (`firstRunSeen`,
 * firstRunSeen.ts), so a browser that keeps no cookies (a temporary profile, a new browser) does not show them again.
 *
 * Guards, per notice: (1) a browser with no cookie does not show it once the server says it was seen; (2) seen
 * nowhere, it still shows, once; (3) showing it writes the cookie and the server; (4) seen before this change (cookie
 * only): not shown, and the server learns it. And for the auto-update notice, a new attempt is a new notice.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { configStore } from '../config/configStore';
import { markAutoViewedNoticeSeen, needsAutoViewedNotice } from '../config/reviewView';
import { resetStorageBackend, setStorageBackend } from './storage';
import { claimAutoUpdateNotice, type AutoUpdateNotice } from './autoUpdateNotice';
import { shareFirstRunSeen } from './firstRunSeen';

const VIEWED = 'plannotator-auto-viewed-notice-seen';
const UPDATE = 'plannotator-auto-update-notice-seen';

const notice = (id: string): AutoUpdateNotice => ({
  id,
  kind: 'updated',
  version: '0.40.2',
  releaseUrl: 'https://github.com/backnotprop/plannotator/releases/tag/v0.40.2',
});

function installBackend(seed: Record<string, string> = {}): Map<string, string> {
  const values = new Map(Object.entries(seed));
  setStorageBackend({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  });
  return values;
}

const waitForServerSync = () => new Promise<void>((resolve) => setTimeout(resolve, 350));

let synced: Record<string, unknown>[] = [];

beforeEach(async () => {
  // The page's one store: start each case from "the server keeps nothing", sending nowhere.
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  synced = [];
  configStore.setServerSync((payload) => { synced.push(payload); });
});

afterEach(async () => {
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  configStore.resetServerSync();
  resetStorageBackend();
});

describe("code review's auto-viewed note", () => {
  test('a browser with no cookie does not show it once the server says it was seen', () => {
    installBackend();
    expect(needsAutoViewedNotice()).toBe(true);
    configStore.init({ firstRunSeen: { [VIEWED]: '1' } });
    expect(needsAutoViewedNotice()).toBe(false);
  });

  test('showing it writes the cookie and the server', async () => {
    const values = installBackend();
    configStore.init({});
    expect(needsAutoViewedNotice()).toBe(true);
    markAutoViewedNoticeSeen();
    expect(values.get(VIEWED)).toBe('1');
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [VIEWED]: '1' } }]);
  });

  test('seen before (cookie only): not shown, and the server learns it', async () => {
    installBackend({ [VIEWED]: '1' });
    configStore.init({});
    expect(needsAutoViewedNotice()).toBe(false);
    shareFirstRunSeen();
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [VIEWED]: '1' } }]);
  });
});

describe('the notice after an auto-update', () => {
  test('a browser with no cookie does not show it once the server says it was seen', async () => {
    const values = installBackend();
    configStore.init({ firstRunSeen: { [UPDATE]: '0.40.2@1765000000000' } });
    expect(claimAutoUpdateNotice(notice('0.40.2@1765000000000'))).toBe(false);
    expect(values.get(UPDATE)).toBeUndefined();
    await waitForServerSync();
    expect(synced).toEqual([]);
  });

  test('seen nowhere: shown once, and claiming it writes the cookie and the server', async () => {
    const values = installBackend();
    configStore.init({});
    expect(claimAutoUpdateNotice(notice('0.40.2@1765000000000'))).toBe(true);
    expect(values.get(UPDATE)).toBe('0.40.2@1765000000000');
    expect(claimAutoUpdateNotice(notice('0.40.2@1765000000000'))).toBe(false);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [UPDATE]: '0.40.2@1765000000000' } }]);
  });

  test('seen before (cookie only): not shown, and the server learns it', async () => {
    installBackend({ [UPDATE]: '0.40.2@1765000000000' });
    configStore.init({});
    expect(claimAutoUpdateNotice(notice('0.40.2@1765000000000'))).toBe(false);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [UPDATE]: '0.40.2@1765000000000' } }]);
  });

  test('a new update attempt is a new notice, whichever earlier one the server kept', () => {
    installBackend();
    configStore.init({ firstRunSeen: { [UPDATE]: '0.40.1@1764000000000' } });
    expect(claimAutoUpdateNotice(notice('0.40.2@1765000000000'))).toBe(true);
  });
});
