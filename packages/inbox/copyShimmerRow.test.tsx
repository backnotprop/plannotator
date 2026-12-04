/**
 * Settings → General → Appearance → Copy shimmer (parts/CopyShimmerRow.tsx): on by default; off, a copy in the window
 * plays no light at once, with no reload; the choice is the config store's `copyShimmer` cookie, the one plan review's
 * Settings → Display writes, so a choice made in either holds in both.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { CopyShimmerRow } = (hasDom ? await import('./parts/CopyShimmerRow') : {}) as typeof import('./parts/CopyShimmerRow');
const { configStore } = (hasDom ? await import('@plannotator/ui/config') : {}) as typeof import('@plannotator/ui/config');
const { storage } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');
const shimmer = (hasDom ? await import('@plannotator/ui/utils/copyShimmer') : {}) as typeof import('@plannotator/ui/utils/copyShimmer');
const { followCopyShimmerSetting } = (hasDom
  ? await import('@plannotator/ui/utils/copyShimmerSetting')
  : {}) as typeof import('@plannotator/ui/utils/copyShimmerSetting');

let root: Root | null = null;
let host: HTMLElement | null = null;
let stop: (() => void) | null = null;

beforeAll(() => {
  // A page on localhost, as the Inbox is served: about:blank keeps no readable cookies.
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  stop?.();
  stop = null;
  if (!hasDom) return;
  configStore.set('copyShimmer', true);
  shimmer.resetCopyShimmer();
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

function mount(): HTMLButtonElement {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<CopyShimmerRow />));
  return host.querySelector<HTMLButtonElement>('[role="switch"]')!;
}

/** A selection over one line of text whose highlight happy-dom can measure, then a copy of it. */
function copySelection(): Element | null {
  const words = document.createElement('p');
  words.textContent = 'Charlie Dunn reviewed fern-api';
  document.body.append(words);
  const range = document.createRange();
  range.selectNodeContents(words);
  const rects = Range.prototype.getClientRects;
  const animate = HTMLElement.prototype.animate;
  const frame = window.requestAnimationFrame;
  const frames: FrameRequestCallback[] = [];
  // happy-dom lays nothing out and runs no animations: one measured line, and animations that never end.
  Range.prototype.getClientRects = () => [{ left: 10, right: 210, top: 100, bottom: 120, width: 200, height: 20, x: 10, y: 100 }] as unknown as DOMRectList;
  HTMLElement.prototype.animate = (() => ({ finished: new Promise(() => {}), cancel() {} })) as unknown as typeof animate;
  // The light is drawn in the frame after the copy: run that frame here.
  window.requestAnimationFrame = (cb: FrameRequestCallback) => frames.push(cb);
  try {
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    words.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }));
    for (const cb of frames.splice(0)) cb(performance.now());
  } finally {
    Range.prototype.getClientRects = rects;
    HTMLElement.prototype.animate = animate;
    window.requestAnimationFrame = frame;
  }
  return document.querySelector(`[${shimmer.COPY_SHIMMER_ATTR}]`);
}

test.skipIf(!hasDom)('on by default: a copy plays the light', () => {
  configStore.set('copyShimmer', true);
  shimmer.setCopyShimmer(true);
  stop = followCopyShimmerSetting();
  const sw = mount();
  expect(sw.getAttribute('aria-checked')).toBe('true');
  expect(copySelection()).not.toBeNull();
});

test.skipIf(!hasDom)('off: kept in the shared cookie, and a copy plays nothing at once', () => {
  configStore.set('copyShimmer', true);
  shimmer.setCopyShimmer(true);
  stop = followCopyShimmerSetting();
  const sw = mount();
  act(() => sw.click());
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(storage.getItem('plannotator-copy-shimmer')).toBe('false');
  expect(shimmer.getCopyShimmer()).toBe(false);
  expect(copySelection()).toBeNull();
});
