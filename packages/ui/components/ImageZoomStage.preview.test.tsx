/**
 * The stage's `preview`: a smaller copy drawn at Fit, laid out at the original's size, and the original swapped in
 * once a zoom needs more pixels than the copy has. What regresses without it: the copy shown at Actual size (a
 * screenshot no longer pixel-exact), an empty frame or a flash while the original loads (the copy taken away before
 * the original has decoded), or a picture laid out at the copy's size (zoom, Actual size and drawn boxes in the
 * wrong pixels).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 * happy-dom has no layout or decoding, so the stage's box, the images' sizes and the decode are given here.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { ImageZoomStage } = (hasDom ? await import('./ImageZoomStage') : {}) as typeof import('./ImageZoomStage');
type ZoomMode = import('./ImageZoomStage').ZoomMode;
type ZoomPreview = import('./ImageZoomStage').ZoomPreview;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.replaceChildren();
});

/** A 2880 x 1800 screenshot with its 1600-wide copy, chosen for a 2x screen. */
const PREVIEW: ZoomPreview = { src: '/picture.png?w=1600', width: 1600, size: { width: 2880, height: 1800 }, ratio: 2 };

function render(mode: ZoomMode, loads: Array<{ width: number; height: number }>, onImageError?: () => void) {
  root!.render(
    <ImageZoomStage src="/picture.png" preview={PREVIEW} alt="A screenshot" label="Image: a screenshot" mode={mode} onModeChange={() => {}} padding={0} onImageLoad={(size) => loads.push(size)} onImageError={onImageError} />,
  );
}

/** happy-dom cannot fetch the pictures and fires its own `error` on them: only the test's own errors reach the stage. */
let ownError = false;
if (hasDom) document.addEventListener('error', (event) => !ownError && event.stopImmediatePropagation(), true);

/** The image's load (or error) as the browser would fire it, with the size it decoded at. */
async function loadAs(img: HTMLImageElement, natural: { width: number; height: number } | 'error') {
  if (natural !== 'error') {
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: natural.width });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: natural.height });
  }
  await act(async () => {
    ownError = natural === 'error';
    img.dispatchEvent(new Event(natural === 'error' ? 'error' : 'load'));
    ownError = false;
  });
}

test.skipIf(!hasDom)('a copy of another shape than the size given (a file changed since, a photo turned by EXIF) gives way to the original at its own size', async () => {
  const loads: Array<{ width: number; height: number }> = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    render('fit', loads);
  });
  const img = host.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  // A portrait copy where a landscape size was recorded: never laid out squashed into the old box.
  await loadAs(img, { width: 1600, height: 2133 });
  expect(loads).toEqual([]);
  expect(img.getAttribute('src')).toBe('/picture.png');
  expect(img.style.opacity).toBe('0');
  await loadAs(img, { width: 3000, height: 4000 });
  expect(loads).toEqual([{ width: 3000, height: 4000 }]);
  expect(img.style.width).toBe('3000px');
  expect(img.style.opacity).toBe('1');
});

test.skipIf(!hasDom)('a copy that fails to load gives way to the original instead of the error; the original failing is the error', async () => {
  const loads: Array<{ width: number; height: number }> = [];
  let errors = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    render('fit', loads, () => errors++);
  });
  const img = host.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  await loadAs(img, 'error');
  expect(errors).toBe(0);
  expect(img.getAttribute('src')).toBe('/picture.png');
  await loadAs(img, 'error');
  expect(errors).toBe(1);
});

async function mount(loads: Array<{ width: number; height: number }>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    render('fit', loads);
  });
  const copy = host.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  const stage = copy.parentElement as HTMLElement;
  // A 600 x 400 stage: Fit draws the picture 600 CSS wide, 1200 device pixels, inside the copy's 1600.
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400, x: 0, y: 0, toJSON() {} }) as DOMRect;
  Object.defineProperty(copy, 'naturalWidth', { configurable: true, value: 1600 });
  Object.defineProperty(copy, 'naturalHeight', { configurable: true, value: 1000 });
  await act(async () => {
    copy.dispatchEvent(new Event('load'));
  });
  return { stage, copy };
}

test.skipIf(!hasDom)('at Fit the copy is drawn, laid out at the original size, and the original is not asked for', async () => {
  const loads: Array<{ width: number; height: number }> = [];
  const { stage, copy } = await mount(loads);
  expect(copy.getAttribute('src')).toBe('/picture.png?w=1600');
  expect(copy.style.width).toBe('2880px');
  expect(copy.style.height).toBe('1800px');
  expect(copy.style.opacity).toBe('1');
  expect(loads).toEqual([{ width: 2880, height: 1800 }]);
  expect(stage.querySelectorAll('img')).toHaveLength(1);
  expect(stage.querySelector('[data-lightbox-original]')).toBeNull();
});

test.skipIf(!hasDom)('Actual size swaps to the original, and the copy stays on screen until the original has decoded', async () => {
  const loads: Array<{ width: number; height: number }> = [];
  const { stage, copy } = await mount(loads);
  await act(async () => render('actual', loads));

  const original = stage.querySelector<HTMLImageElement>('[data-lightbox-original]')!;
  expect(original.getAttribute('src')).toBe('/picture.png');
  expect(original.dataset.lightboxOriginal).toBe('loading');
  expect(original.style.opacity).toBe('0');
  // Laid over the copy at the same size and place.
  expect(original.style.width).toBe('2880px');
  expect(original.style.transform).toBe(copy.style.transform);

  let decoded: () => void = () => {};
  const decoding = new Promise<void>((resolve) => (decoded = resolve));
  Object.defineProperty(original, 'decode', { configurable: true, value: () => decoding });
  await act(async () => {
    original.dispatchEvent(new Event('load'));
    await Promise.resolve();
  });
  // Loaded but not decoded: the copy is still mounted and seen, the original still unseen.
  expect(copy.isConnected).toBe(true);
  expect(copy.style.opacity).toBe('1');
  expect(original.dataset.lightboxOriginal).toBe('loading');
  expect(original.style.opacity).toBe('0');

  await act(async () => {
    decoded();
    await decoding;
  });
  // Decoded: the original is shown in the same element (no remount), and only then does the copy go.
  expect(original.isConnected).toBe(true);
  expect(original.dataset.lightboxOriginal).toBe('shown');
  expect(original.style.opacity).toBe('1');
  expect(original.hasAttribute('data-lightbox-image')).toBe(true);
  expect(copy.isConnected).toBe(false);
  expect(stage.querySelectorAll('img')).toHaveLength(1);
  // The layout never moved to the copy's size or the original's load.
  expect(loads).toEqual([{ width: 2880, height: 1800 }]);
});

test.skipIf(!hasDom)('a file found changed after it was drawn: the new picture and its box change in the same commit, before any load', async () => {
  const loads: Array<{ width: number; height: number }> = [];
  const { copy } = await mount(loads);
  expect(copy.style.width).toBe('2880px');
  const swapTo = (preview: ZoomPreview | undefined, size: { width: number; height: number }) =>
    act(async () =>
      root!.render(<ImageZoomStage src="/picture.png" preview={preview} size={size} alt="A screenshot" label="Image: a screenshot" mode="fit" onModeChange={() => {}} padding={0} onImageLoad={(s) => loads.push(s)} />),
    );
  // A new copy (the host decoded it first): never the new picture in the old 2880 x 1800 box for a frame.
  await swapTo({ src: '/picture.png?w=800&h=new', width: 800, size: { width: 1000, height: 2000 }, ratio: 2 }, { width: 1000, height: 2000 });
  expect(copy.getAttribute('src')).toBe('/picture.png?w=800&h=new');
  expect([copy.style.width, copy.style.height, copy.style.opacity]).toEqual(['1000px', '2000px', '1']);
  // No copy for the new picture (smaller than any copy): the original at the size the host was told, at once.
  await swapTo(undefined, { width: 334, height: 669 });
  expect(copy.getAttribute('src')).toBe('/picture.png');
  expect([copy.style.width, copy.style.height, copy.style.opacity]).toEqual(['334px', '669px', '1']);
  expect(loads).toEqual([
    { width: 2880, height: 1800 },
    { width: 1000, height: 2000 },
    { width: 334, height: 669 },
  ]);
});

test.skipIf(!hasDom)('an original that fails to load leaves the copy on screen', async () => {
  const { stage, copy } = await mount([]);
  await act(async () => render('actual', []));
  const original = stage.querySelector<HTMLImageElement>('[data-lightbox-original]')!;
  Object.defineProperty(original, 'decode', { configurable: true, value: () => Promise.reject(new Error('broken')) });
  await act(async () => {
    original.dispatchEvent(new Event('load'));
    await Promise.resolve();
  });
  await act(async () => {
    original.dispatchEvent(new Event('error'));
  });
  expect(copy.isConnected).toBe(true);
  expect(copy.style.opacity).toBe('1');
  expect(original.style.opacity).toBe('0');
});
