import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { configStore } from '../config/configStore';
import { resetStorageBackend, setStorageBackend } from './storage';
import { claimUpdateToast, describeUpdateToast, parseUpdateAdvert, UPDATE_TOAST_INTERVAL_MS, updateToastDue, type UpdateAdvert } from './updateNotice';

const NOW = 1_800_000_000_000;
const advert = (over: Partial<UpdateAdvert> = {}): UpdateAdvert => ({
  version: '0.28.12',
  current: '0.28.10',
  releaseUrl: 'https://github.com/backnotprop/plannotator/releases/tag/v0.28.12',
  action: 'script',
  command: 'curl -fsSL https://plannotator.ai/install.sh | bash',
  ...over,
});

describe('the toast rhythm: once per version, at most once a day', () => {
  // Pinned on purpose: the owner chose "once a day" across versions.
  test('the spacing across versions is 24 hours', () => {
    expect(UPDATE_TOAST_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });
  test('first time: due', () => {
    expect(updateToastDue('0.28.12', NOW, null)).toBe(true);
  });
  test('the same version never again', () => {
    expect(updateToastDue('0.28.12', NOW + 30 * UPDATE_TOAST_INTERVAL_MS, { version: '0.28.12', at: NOW })).toBe(false);
  });
  test('a newer version waits out the day since the last toast', () => {
    const HOUR = 60 * 60 * 1000;
    expect(updateToastDue('0.28.13', NOW + 23 * HOUR, { version: '0.28.12', at: NOW })).toBe(false);
    expect(updateToastDue('0.28.13', NOW + UPDATE_TOAST_INTERVAL_MS - 1, { version: '0.28.12', at: NOW })).toBe(false);
    expect(updateToastDue('0.28.13', NOW + 24 * HOUR, { version: '0.28.12', at: NOW })).toBe(true);
  });
  test('a clock that moved backwards does not hold it back for good', () => {
    expect(updateToastDue('0.28.13', NOW, { version: '0.28.12', at: NOW + 1000 })).toBe(true);
  });
});

describe('the server advert, validated', () => {
  test('a well-formed advert passes; junk does not', () => {
    expect(parseUpdateAdvert(advert())).toEqual(advert());
    expect(parseUpdateAdvert({ ...advert(), version: '1.0.0-rc.1' })).toBeNull();
    expect(parseUpdateAdvert({ ...advert(), releaseUrl: 'https://evil.example/x' })).toBeNull();
    expect(parseUpdateAdvert({ ...advert(), action: 'shell' })).toBeNull();
    expect(parseUpdateAdvert({ ...advert(), command: '' })).toBeNull();
    expect(parseUpdateAdvert(null)).toBeNull();
  });
});

describe('the toast per host', () => {
  test('the binary the script manages: Update runs it', () => {
    expect(describeUpdateToast(advert())).toMatchObject({ title: 'Plannotator 0.28.12 is available', primary: 'update' });
  });
  test('Pi: its own command, never the install script', () => {
    const pi = describeUpdateToast(advert({ action: 'pi', command: 'pi update --extensions' }));
    expect(pi.title).toBe('Plannotator for Pi 0.28.12 is available');
    expect(pi.description).toContain('pi update --extensions');
    expect(pi.primary).toBe('copy');
  });
  test('OpenCode and an unmanaged binary copy the command', () => {
    expect(describeUpdateToast(advert({ action: 'opencode' })).primary).toBe('copy');
    expect(describeUpdateToast(advert({ action: 'copy' })).primary).toBe('copy');
  });
});

const TOAST_KEY = 'plannotator-update-toast';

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
  // End as the case started, the server keeping nothing, so no later file sees a toast rhythm here.
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  configStore.resetServerSync();
  resetStorageBackend();
});

describe('the toast rhythm without cookies (#1052)', () => {
  test('a browser with no cookie does not announce a version the server already announced', async () => {
    installBackend();
    configStore.init({ firstRunSeen: { [TOAST_KEY]: `0.28.12@${NOW}` } });
    expect(claimUpdateToast('0.28.12', NOW + 30 * UPDATE_TOAST_INTERVAL_MS)).toBe(false);
    await waitForServerSync();
    expect(synced).toEqual([]);
  });

  test('a browser with no cookie waits out the day since the toast the server announced', async () => {
    installBackend();
    configStore.init({ firstRunSeen: { [TOAST_KEY]: `0.28.12@${NOW}` } });
    expect(claimUpdateToast('0.28.13', NOW + 23 * 60 * 60 * 1000)).toBe(false);
    expect(claimUpdateToast('0.28.13', NOW + UPDATE_TOAST_INTERVAL_MS)).toBe(true);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [TOAST_KEY]: `0.28.13@${NOW + UPDATE_TOAST_INTERVAL_MS}` } }]);
  });

  test('announcing with nowhere kept writes the cookie and the server, once', async () => {
    const values = installBackend();
    configStore.init({});
    expect(claimUpdateToast('0.28.12', NOW)).toBe(true);
    expect(values.get(TOAST_KEY)).toBe(`0.28.12@${NOW}`);
    expect(claimUpdateToast('0.28.12', NOW)).toBe(false);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [TOAST_KEY]: `0.28.12@${NOW}` } }]);
  });

  test('announced before (cookie only): not announced again, and the server learns the rhythm', async () => {
    installBackend({ [TOAST_KEY]: `0.28.12@${NOW}` });
    configStore.init({});
    expect(claimUpdateToast('0.28.13', NOW + 1000)).toBe(false);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [TOAST_KEY]: `0.28.12@${NOW}` } }]);
  });
});
