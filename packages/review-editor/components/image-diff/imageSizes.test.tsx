import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { imageSizesPending, loadImageSizes, primeImageSizes, resetImageSizesForTests, useImageSizes } from './imageSizes';

const hasDom = typeof document !== 'undefined';

describe.if(hasDom)('image sizes reach the cards when the sizes route answers after the diff (DOM)', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    globalThis.fetch = originalFetch;
    resetImageSizesForTests();
  });

  function Probe({ snapshotId }: { snapshotId: string }) {
    const sizes = useImageSizes(snapshotId);
    const side = sizes?.['harbor/chart.png']?.new;
    return <span data-probe="">{side ? `${side.width}x${side.height}` : 'none'}</span>;
  }

  test('a card already drawn without sizes re-reads them once the route answers', async () => {
    let answer: (body: unknown) => void = () => {};
    globalThis.fetch = (() =>
      new Promise((resolve) => {
        answer = (body) => resolve(new Response(JSON.stringify(body), { status: 200 }));
      })) as unknown as typeof fetch;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Probe snapshotId="snap-1" />));
    expect(host.querySelector('[data-probe]')?.textContent).toBe('none');

    const loading = loadImageSizes('snap-1');
    await act(async () => {
      answer({ sizes: { 'harbor/chart.png': { new: { bytes: 10, width: 640, height: 480 } } } });
      await loading;
    });
    expect(host.querySelector('[data-probe]')?.textContent).toBe('640x480');
  });
});

describe('sizes still to come: the cards they have not sized keep their loading stand-in until the route answers', () => {
  test('pending before any answer and after a partial one from the diff; settled once the route answers, or when the diff brought them all', async () => {
    const originalFetch = globalThis.fetch;
    let answer: (body: unknown) => void = () => {};
    globalThis.fetch = (() =>
      new Promise((resolve) => {
        answer = (body) => resolve(new Response(JSON.stringify(body), { status: 200 }));
      })) as unknown as typeof fetch;
    try {
      expect(imageSizesPending('snap-late')).toBe(true);
      // Git LFS reads ran past the diff's budget: only the plain picture came with it.
      primeImageSizes('snap-late', { 'harbor/chart.png': { new: { bytes: 10, width: 640, height: 480 } } }, true);
      expect(imageSizesPending('snap-late')).toBe(true);
      const loading = loadImageSizes('snap-late');
      answer({ sizes: { 'harbor/site.png': { new: { bytes: 20, width: 320, height: 200 } } } });
      await loading;
      expect(imageSizesPending('snap-late')).toBe(false);

      primeImageSizes('snap-whole', { 'harbor/chart.png': { new: { bytes: 10, width: 640, height: 480 } } });
      expect(imageSizesPending('snap-whole')).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      resetImageSizesForTests();
    }
  });
});
