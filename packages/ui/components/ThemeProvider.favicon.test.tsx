import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '../config/configStore';
import { resetStorageBackend, setStorageBackend } from '../utils/storage';
import { ThemeProvider } from './ThemeProvider';
import { FAVICON_ICO_DATA_URL } from '@plannotator/core/favicon';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
const stored = new Map<string, string>();

function getFaviconLink(): HTMLLinkElement | null {
  if (!hasDom) return null;
  return document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

async function mount(manageFavicon = true): Promise<void> {
  if (!hasDom) return;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ThemeProvider manageFavicon={manageFavicon}>
        <div>App</div>
      </ThemeProvider>,
    );
  });
}

async function unmount(): Promise<void> {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
}

describe('ThemeProvider favicon synchronization', () => {
  beforeEach(() => {
    stored.clear();
    setStorageBackend({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, value);
      },
      removeItem: (key) => {
        stored.delete(key);
      },
    });
    if (hasDom) {
      const existing = getFaviconLink();
      if (existing) existing.remove();
    }
  });

  afterEach(async () => {
    if (hasDom) {
      await unmount();
      const existing = getFaviconLink();
      if (existing) existing.remove();
    }
    resetStorageBackend();
  });

  test.skipIf(!hasDom)('draws the one favicon, the .ico with its three frames', async () => {
    configStore.loadFromBackend();

    await mount();

    const link = getFaviconLink();
    expect(link?.href).toBe(FAVICON_ICO_DATA_URL);
    expect(link?.type).toBe('image/x-icon');
    expect(link?.getAttribute('sizes')).toBe('16x16 32x32 48x48');
  });

  test.skipIf(!hasDom)('a style an older release stored (Face, Yellow, the P) is ignored: the one favicon', async () => {
    for (const old of ['totman', 'yellow', 'classic']) {
      stored.set('plannotator-favicon', old);
      configStore.loadFromBackend();
      await mount();
      expect(getFaviconLink()?.href).toBe(FAVICON_ICO_DATA_URL);
      await unmount();
    }
  });
});

/**
 * The published package installs into host applications with their own
 * branding. Mounting the provider must not repaint a host's tab icon, so favicon
 * ownership is opt-in and these two cases are the contract: the default mount
 * leaves document.head exactly as it found it, the opt-in mount does not.
 */
describe('ThemeProvider favicon ownership is opt-in', () => {
  beforeEach(() => {
    stored.clear();
    setStorageBackend({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, value);
      },
      removeItem: (key) => {
        stored.delete(key);
      },
    });
    if (hasDom) {
      for (const link of document.head.querySelectorAll('link[rel="icon"]')) link.remove();
    }
  });

  afterEach(async () => {
    if (hasDom) {
      await unmount();
      for (const link of document.head.querySelectorAll('link[rel="icon"]')) link.remove();
    }
    resetStorageBackend();
  });

  test.skipIf(!hasDom)('a default mount creates no favicon link', async () => {
    stored.set('plannotator-favicon', 'yellow');
    configStore.loadFromBackend();

    await mount(false);

    expect(getFaviconLink()).toBeNull();
  });

  test.skipIf(!hasDom)("a default mount leaves a host's own favicon link untouched", async () => {
    const hostLink = document.createElement('link');
    hostLink.rel = 'icon';
    hostLink.type = 'image/png';
    hostLink.href = 'https://host.example/brand.png';
    document.head.appendChild(hostLink);

    stored.set('plannotator-favicon', 'yellow');
    configStore.loadFromBackend();

    await mount(false);

    expect(getFaviconLink()?.href).toBe('https://host.example/brand.png');
    expect(getFaviconLink()?.type).toBe('image/png');
  });

  test.skipIf(!hasDom)("an opt-in mount does take over the host's favicon link", async () => {
    const hostLink = document.createElement('link');
    hostLink.rel = 'icon';
    hostLink.type = 'image/png';
    hostLink.href = 'https://host.example/brand.png';
    document.head.appendChild(hostLink);

    stored.set('plannotator-favicon', 'yellow');
    configStore.loadFromBackend();

    await mount(true);

    expect(getFaviconLink()?.href).toBe(FAVICON_ICO_DATA_URL);
  });
});
