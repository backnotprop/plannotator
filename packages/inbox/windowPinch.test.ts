/**
 * The window zoom's release (windowPinch.ts): the browser must see the viewport
 * tag's initial scale change, and the tag must end as it was.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { releaseWindowZoom } from './windowPinch';

const ORIGINAL = 'width=device-width, initial-scale=1.0, viewport-fit=cover';

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, document: g.document };
let writes: string[] = [];
let content = ORIGINAL;
const meta = {
  get content() {
    return content;
  },
  set content(value: string) {
    writes.push(value);
    content = value;
  },
};

beforeEach(() => {
  writes = [];
  content = ORIGINAL;
  g.window = { visualViewport: { scale: 2 } };
  g.document = { querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? meta : null) };
});

afterEach(() => {
  g.window = saved.window;
  g.document = saved.document;
});

// Failure to catch: a release the browser never acts on (no change to the initial scale), or one that leaves the tag
// changed (pinch limited, or another reset on the next unrelated tag write).
test('a release changes the initial scale and leaves the tag as it was, however often it runs', () => {
  releaseWindowZoom();
  releaseWindowZoom();
  expect(writes).toHaveLength(4);
  expect(writes[0]).toContain('initial-scale=');
  expect(writes[0]).not.toContain('initial-scale=1.0,');
  expect(writes[0]).not.toContain('maximum-scale');
  expect(meta.content).toBe(ORIGINAL);
});

test('nothing is written when the window is not zoomed', () => {
  g.window = { visualViewport: { scale: 1 } };
  releaseWindowZoom();
  expect(writes).toEqual([]);
});
