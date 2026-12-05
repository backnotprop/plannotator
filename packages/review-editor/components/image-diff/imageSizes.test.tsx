import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { loadImageSizes, resetImageSizesForTests, useImageSizes } from './imageSizes';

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
