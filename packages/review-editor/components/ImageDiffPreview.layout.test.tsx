/**
 * A picture card takes, from its first frame, the room it will have once drawn,
 * without hiding anything a reviewer could read.
 *
 * Regressions guarded:
 *  - a side the sizes answer says cannot be shown holds only its one-line
 *    reason's room while loading, not a full picture's;
 *  - a pair the sizes answer marks identical draws one picture while loading,
 *    not a Before and an After;
 *  - outside All files the Swipe / Onion info row wraps and is never clipped,
 *    with no reserved room;
 *  - in All files the same row still wraps, and reserves the height it will take
 *    (the card's hint counts the same height).
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ImageDiffPreview } from './ImageDiffPreview';
import { primeImageSizes, resetImageSizesForTests, type ImageSizes } from './image-diff/imageSizes';
import { resetImageDiffSettingsForTests, setImageDiffSettings } from './image-diff/imageDiffSettings';
import { imagePreviewHeight } from './image-diff/previewHeight';
import { imageMetaRowHeight, resetImageMetaRowForTests } from './image-diff/metaRow';
import { resetReviewImageCache } from '../utils/reviewImage';

const hasDom = typeof document !== 'undefined';
const PATH = 'harbor/chart.png';
const PATCH = `diff --git a/${PATH} b/${PATH}\nindex 1111111..2222222 100644\nBinary files a/${PATH} and b/${PATH} differ`;
const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6, 7]);

describe.if(hasDom)('a picture card takes its final room from the first frame (DOM)', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let snapshot = 0;
  const originalFetch = globalThis.fetch;
  const originalObserver = globalThis.IntersectionObserver;
  // describe.if still runs this body without a DOM (unit lanes load every file):
  // nothing DOM-only may run here unguarded.
  const widthDescriptor = hasDom ? Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth') : undefined;
  const offsetDescriptor = hasDom ? Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight') : undefined;

  /** The info row lays out `height` px tall in the "browser" (happy-dom has no layout). */
  function rowLaysOutAt(height: number) {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.className.includes('flex-wrap') ? height : 0;
      },
    });
  }

  beforeEach(() => {
    snapshot += 1;
    resetImageSizesForTests();
    resetReviewImageCache();
    resetImageDiffSettingsForTests();
    resetImageMetaRowForTests();
    // Near the viewport from the start; the card's content box is 1000 px wide.
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 });
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    globalThis.fetch = originalFetch;
    globalThis.IntersectionObserver = originalObserver;
    if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDescriptor);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    if (offsetDescriptor) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetDescriptor);
    else delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    resetImageDiffSettingsForTests();
  });

  const neverAnswers = () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
  };
  const answersImages = () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const side = new URL(String(input), 'http://x').searchParams.get('side');
      return new Response(side === 'old' ? PNG_A : PNG_B, {
        headers: { 'content-type': 'image/png', 'x-image-width': side === 'old' ? '640' : '700', 'x-image-height': '300' },
      });
    }) as typeof fetch;
  };

  async function render(sizes: ImageSizes[string], variant: 'single' | 'all-files', status: 'modified' | 'renamed' = 'modified') {
    const snapshotId = `snap-${snapshot}`;
    primeImageSizes(snapshotId, { [PATH]: sizes });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ImageDiffPreview filePath={PATH} status={status} snapshotId={snapshotId} variant={variant} patch={PATCH} fallback={<p data-fallback="" />} />);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    return host;
  }

  const reservedHeight = (el: HTMLElement, side: 'old' | 'new') =>
    (el.querySelector(`[data-image-side="${side}"] [data-image-reserved]`) as HTMLElement | null)?.style.height;

  test('a side the sizes answer could not read waits in its one-line reason\'s room, the other in its picture\'s', async () => {
    neverAnswers();
    const el = await render({ old: { bytes: 5000, width: 640, height: 300 } }, 'all-files');
    // No picture height: the reason line's own box, as tall as the reason that replaces it.
    expect(reservedHeight(el, 'new')).toBe('');
    expect(reservedHeight(el, 'old')).toBe('300px');
  });

  test('a pair the sizes answer marks identical waits as one picture, "contents unchanged"', async () => {
    neverAnswers();
    const chart = { bytes: 5000, width: 640, height: 300 };
    const el = await render({ old: chart, new: { ...chart, same: true } }, 'all-files', 'renamed');
    expect([...el.querySelectorAll('[data-image-side]')].map((figure) => figure.getAttribute('data-image-side'))).toEqual(['new']);
    expect(el.querySelector('[data-image-unchanged]')?.textContent).toContain('contents unchanged');
  });

  test('outside All files the Swipe info row wraps, is never clipped and reserves nothing; the caption is never cut', async () => {
    answersImages();
    rowLaysOutAt(38);
    setImageDiffSettings({ mode: 'swipe' });
    const el = await render({ old: { bytes: 7, width: 640, height: 300 }, new: { bytes: 8, width: 700, height: 300 } }, 'single');
    const row = el.querySelector('[data-image-meta]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.className.split(' ')).toContain('flex-wrap');
    expect(row.className).not.toMatch(/overflow-hidden|whitespace-nowrap|truncate/);
    expect(row.style.minHeight).toBe('');
    // Every piece a reviewer reads is there.
    expect(row.querySelector('[data-image-delta]')).not.toBeNull();
    expect(row.querySelector('[data-image-sizes-differ]')).not.toBeNull();

    await act(async () => setImageDiffSettings({ mode: 'side' }));
    for (const caption of el.querySelectorAll('figcaption')) expect(caption.className).not.toMatch(/truncate|overflow-hidden/);
  });

  test('in All files the info row still wraps and keeps the height it will take, the height the card\'s hint counts', async () => {
    answersImages();
    // Two lines, the second holding only the 18 px "sizes differ" box.
    rowLaysOutAt(38);
    setImageDiffSettings({ mode: 'onion' });
    const sizes = { old: { bytes: 7, width: 640, height: 300 }, new: { bytes: 8, width: 700, height: 300 } };
    const el = await render(sizes, 'all-files');
    const row = el.querySelector('[data-image-meta]') as HTMLElement;
    expect(row.className.split(' ')).toContain('flex-wrap');
    expect(row.className).not.toMatch(/overflow-hidden|whitespace-nowrap|truncate/);
    expect(row.style.minHeight).toBe('38px');

    const hint = (height: number) => {
      resetImageMetaRowForTests();
      rowLaysOutAt(height);
      return imagePreviewHeight({ sizes, status: 'modified', width: 1000, mode: 'onion', zoom: 'fit', dpr: 1 })!;
    };
    expect(hint(38) - hint(20)).toBe(18);
  });

  test('with Show differences on, the "% of pixels differ" room is let go once the percentage is known not to come', async () => {
    answersImages();
    // The row takes a second line only when it holds the "% of pixels differ" item.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.className.includes('flex-wrap')) return 0;
        return (this.textContent ?? '').includes('pixels differ') ? 40 : 20;
      },
    });
    // This browser can compare, but decoding the pair fails when told to: computeDifferences answers null.
    const saved = {
      Worker: (globalThis as Record<string, unknown>).Worker,
      OffscreenCanvas: (globalThis as Record<string, unknown>).OffscreenCanvas,
      createImageBitmap: (globalThis as Record<string, unknown>).createImageBitmap,
    };
    let fail: () => void = () => {};
    const decoding = new Promise<never>((_, reject) => {
      fail = () => reject(new Error('cannot decode'));
    });
    Object.assign(globalThis, { Worker: class {}, OffscreenCanvas: class {}, createImageBitmap: () => decoding });
    try {
      setImageDiffSettings({ mode: 'onion', differences: true });
      const el = await render({ old: { bytes: 7, width: 640, height: 300 }, new: { bytes: 8, width: 640, height: 300 } }, 'all-files');
      const row = () => el.querySelector('[data-image-meta]') as HTMLElement;
      // While the percentage is computed its line is kept.
      expect(row().style.minHeight).toBe('40px');
      await act(async () => {
        fail();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(row().style.minHeight).toBe('20px');
    } finally {
      Object.assign(globalThis, saved);
    }
  });

  test('the info row\'s height is laid out again when the theme changes the font', async () => {
    const family = () => getComputedStyle(document.body).fontFamily;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.className.includes('flex-wrap') ? (getComputedStyle(this).fontFamily.includes('Wide') ? 40 : 20) : 0;
      },
    });
    const row = { mode: 'swipe' as const, before: '640 × 300 · 7 B', after: '700 × 300 · 8 B', delta: '(+1 B)', sizesDiffer: true, differences: false };
    const savedFamily = document.body.style.fontFamily;
    try {
      document.body.style.fontFamily = 'Narrow Sans';
      expect(family()).toContain('Narrow');
      expect(imageMetaRowHeight(row, 500)).toBe(20);
      document.body.style.fontFamily = 'Wide Sans';
      expect(imageMetaRowHeight(row, 500)).toBe(40);
    } finally {
      document.body.style.fontFamily = savedFamily;
    }
  });
});
