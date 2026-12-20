/**
 * The Options menu's update dot without cookies (#1052): a dismissal kept by the server (`firstRunSeen`, read with
 * the page's first answer) holds the dot for a browser that keeps no cookies (Glimpse's temporary profile), and
 * dismissing writes the cookie and the server. A dismissal from before the server kept it (cookie only) is sent
 * up once the version it names is the advert's.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '../config/configStore';
import { resetStorageBackend, setStorageBackend } from '../utils/storage';
import type { UpdateAdvert } from '../utils/updateNotice';
import { useUpdateCheck, type UpdateInfo } from './useUpdateCheck';

const DISMISSED_SEEN_KEY = 'plannotator-update-dismissed-version';
const LEGACY_KEY = 'update-dismissed-version';

const advert: UpdateAdvert = {
  version: '0.28.12',
  current: '0.28.10',
  releaseUrl: 'https://github.com/backnotprop/plannotator/releases/tag/v0.28.12',
  action: 'script',
  command: 'curl -fsSL https://plannotator.ai/install.sh | bash',
};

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
let root: Root | null = null;
let host: HTMLElement | null = null;
let latest: UpdateInfo | null = null;

function Probe() {
  latest = useUpdateCheck(advert);
  return null;
}

function render() {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Probe />);
  });
  return latest;
}

beforeEach(async () => {
  // The page's one store: start each case from "the server keeps nothing", sending nowhere.
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  synced = [];
  configStore.setServerSync((payload) => { synced.push(payload); });
});

afterEach(async () => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  latest = null;
  // End as the case started, the server keeping nothing, so no later file sees a dismissal here.
  configStore.setServerSync(() => {});
  configStore.set('firstRunSeen', {});
  await waitForServerSync();
  configStore.resetServerSync();
  resetStorageBackend();
});

const hasDom = typeof document !== 'undefined';

describe('the update dot without cookies', () => {
  test.skipIf(!hasDom)('a browser with no cookie keeps the dot dismissed when the server kept the dismissal', () => {
    installBackend();
    configStore.init({ firstRunSeen: { [DISMISSED_SEEN_KEY]: '0.28.12' } });
    expect(render()?.dismissed).toBe(true);
  });

  test.skipIf(!hasDom)('undismissed anywhere: the dot shows, and dismissing writes the cookie and the server', async () => {
    const values = installBackend();
    configStore.init({});
    const info = render();
    expect(info?.dismissed).toBe(false);
    act(() => info!.dismiss());
    expect(values.get(LEGACY_KEY)).toBe('0.28.12');
    expect(latest?.dismissed).toBe(true);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [DISMISSED_SEEN_KEY]: '0.28.12' } }]);
  });

  test.skipIf(!hasDom)('dismissed before (cookie only): the dot stays off, and the server learns it', async () => {
    installBackend({ [LEGACY_KEY]: '0.28.12' });
    configStore.init({});
    expect(render()?.dismissed).toBe(true);
    await waitForServerSync();
    expect(synced).toEqual([{ firstRunSeen: { [DISMISSED_SEEN_KEY]: '0.28.12' } }]);
  });
});
