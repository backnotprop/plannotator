/**
 * The permission mode for after a plan is approved, remembered on the computer (#1052: the first-run setup came back
 * in every browser that keeps no cookies, such as Glimpse's temporary profile).
 *
 * Guards: (1) a browser with no record uses the mode chosen on this computer and is not asked; (2) a browser's own
 * choice is never replaced by one made elsewhere; (3) with nothing chosen anywhere the setup still asks; (4) choosing
 * writes this browser's cookies and the computer's mode; (5) a read writes nothing, so a browser that follows the
 * computer's mode keeps following later choices; (6) a mode this version does not know is not used.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { configStore } from '../config/configStore';
import { resetStorageBackend, setStorageBackend } from './storage';
import { getPermissionModeSettings, needsPermissionModeSetup, savePermissionModeSettings } from './permissionMode';

const MODE = 'plannotator-permission-mode';
const CONFIGURED = 'plannotator-permission-mode-configured';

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

/** The page's one store outlives each case: forget the computer's mode, sending nowhere. */
async function forgetComputerMode(): Promise<void> {
  configStore.setServerSync(() => {});
  configStore.set('savedPermissionMode', '');
  await waitForServerSync();
}

beforeEach(async () => {
  await forgetComputerMode();
  synced = [];
  configStore.setServerSync((payload) => { synced.push(payload); });
});

afterEach(async () => {
  await forgetComputerMode();
  configStore.resetServerSync();
  resetStorageBackend();
});

describe('permission mode remembered on the computer', () => {
  test('a browser with no record uses the mode chosen on this computer and is not asked', () => {
    const cookies = installBackend();
    expect(needsPermissionModeSetup()).toBe(true);
    configStore.init({ permissionMode: 'bypassPermissions' });
    expect(needsPermissionModeSetup()).toBe(false);
    expect(getPermissionModeSettings()).toEqual({ mode: 'bypassPermissions', configured: true });
    // Nothing copied into this browser: it keeps following the computer's mode.
    expect(cookies.has(MODE)).toBe(false);
    expect(cookies.has(CONFIGURED)).toBe(false);
  });

  test("a browser's own choice is never replaced by the one made elsewhere", () => {
    installBackend({ [MODE]: 'default', [CONFIGURED]: 'true' });
    configStore.init({ permissionMode: 'bypassPermissions' });
    expect(getPermissionModeSettings()).toEqual({ mode: 'default', configured: true });
    expect(needsPermissionModeSetup()).toBe(false);
  });

  test('nothing chosen in this browser or on this computer: the setup asks, with the default', () => {
    installBackend();
    configStore.init({});
    expect(needsPermissionModeSetup()).toBe(true);
    expect(getPermissionModeSettings()).toEqual({ mode: 'acceptEdits', configured: false });
  });

  test('a mode this version does not know is not used', () => {
    installBackend();
    configStore.init({ permissionMode: 'everything' });
    expect(needsPermissionModeSetup()).toBe(true);
  });

  test("choosing writes this browser's cookies and the computer's mode", async () => {
    const cookies = installBackend();
    configStore.init({});
    savePermissionModeSettings('auto');
    expect(cookies.get(MODE)).toBe('auto');
    expect(cookies.get(CONFIGURED)).toBe('true');
    await waitForServerSync();
    expect(synced).toEqual([{ permissionMode: 'auto' }]);
  });

  test('reading writes nothing to the computer', async () => {
    installBackend();
    configStore.init({ permissionMode: 'acceptEdits' });
    getPermissionModeSettings();
    needsPermissionModeSetup();
    await waitForServerSync();
    expect(synced).toEqual([]);
  });
});
