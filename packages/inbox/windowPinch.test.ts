/**
 * The window zoom's release (windowPinch.ts): the clamp on the viewport tag
 * must always come off, however often the pane asks.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { RELEASE_HOLD_MS, RELEASE_LIMIT_MS, releaseWindowZoom } from './windowPinch';

const ORIGINAL = 'width=device-width, initial-scale=1.0, viewport-fit=cover';

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, document: g.document, requestAnimationFrame: g.requestAnimationFrame };
let frames: Array<(now: number) => void> = [];
let clock = 0;
const meta = { content: ORIGINAL };
const viewport = { scale: 2 };
const CLAMPED = `${ORIGINAL}, maximum-scale=1`;

/** Runs the frames due within `ms`, one every 16 ms. */
function runFrames(ms = 2 * RELEASE_LIMIT_MS): void {
  const end = clock + ms;
  while (frames.length > 0 && clock < end) {
    clock += 16;
    const due = frames;
    frames = [];
    for (const frame of due) frame(clock);
  }
}

beforeEach(() => {
  frames = [];
  meta.content = ORIGINAL;
  viewport.scale = 2;
  // A zoomed phone window (as on Android Chrome, which honors the clamp but applies it at a later layout).
  g.window = { visualViewport: viewport };
  g.document = { querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? meta : null) };
  g.requestAnimationFrame = (callback: (now: number) => void) => {
    frames.push(callback);
    return frames.length;
  };
});

afterEach(() => {
  runFrames();
  g.window = saved.window;
  g.document = saved.document;
  g.requestAnimationFrame = saved.requestAnimationFrame;
});

// Failure to catch: a second release before the first one's frames saving the clamped tag as the original, which
// leaves maximum-scale=1 on the Inbox and pinch off until a reload (two quick file changes, or a hidden tab).
test('two releases in a row leave the viewport tag as it was', () => {
  releaseWindowZoom();
  expect(meta.content).toBe(`${ORIGINAL}, maximum-scale=1`);
  releaseWindowZoom();
  runFrames();
  expect(meta.content).toBe(ORIGINAL);
});

// Failure to catch: the pending guard sticking after its frames, so a later zoom is never released.
test('a release after the last one finished clamps again', () => {
  releaseWindowZoom();
  runFrames();
  releaseWindowZoom();
  expect(meta.content).toBe(`${ORIGINAL}, maximum-scale=1`);
  runFrames();
  expect(meta.content).toBe(ORIGINAL);
});

// Failure to catch: the clamp coming off while the browser still holds the zoom, so the next file opens zoomed (the
// browser test on a real pinch, flaky in 4 of 11 full runs).
test('the clamp stays on while the window is still zoomed, and until full view has held', () => {
  releaseWindowZoom();
  runFrames(100);
  expect(meta.content).toBe(CLAMPED);
  // Full view for a moment, then the zoom is back: not let go yet.
  viewport.scale = 1;
  runFrames(RELEASE_HOLD_MS - 100);
  viewport.scale = 1.21;
  runFrames(100);
  expect(meta.content).toBe(CLAMPED);
  viewport.scale = 1;
  runFrames(RELEASE_HOLD_MS - 32);
  expect(meta.content).toBe(CLAMPED);
  runFrames(64);
  expect(meta.content).toBe(ORIGINAL);
});

// Failure to catch: pinch switched off for good in a browser that ignores the clamp (iOS Safari).
test('a browser that ignores the clamp gets its tag back within the limit', () => {
  releaseWindowZoom();
  runFrames(RELEASE_LIMIT_MS - 100);
  expect(meta.content).toBe(CLAMPED);
  runFrames(200);
  expect(meta.content).toBe(ORIGINAL);
});
