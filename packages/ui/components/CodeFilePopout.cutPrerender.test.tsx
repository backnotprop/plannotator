/**
 * A server that cannot apply our Pierre patch (Pi's server loads the npm
 * `@pierre/diffs/ssr`) ignores `cutLongLines` and prerenders a line over 1,000
 * characters cut, behind "Show full line" (`data-expand-line`). Pierre's
 * hydrate keeps a prerendered `<pre>` as it is, so CodeFileView must drop such
 * a prerender and draw the file itself, whole; a prerender with no cut is
 * kept (it exists for speed). The unpatched server is stood in for by
 * `preloadFile` without PIERRE_LONG_LINE_OPTIONS, which cuts at the same 1,000.
 *
 * Rendered into happy-dom. DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { disposeHighlighter } from '@pierre/diffs';
import { preloadFile } from '@pierre/diffs/ssr';
import {
  PIERRE_CUT_LENGTH,
  PIERRE_LONG_LINE_OPTIONS,
  hasLineLongerThanPierreCut,
  prerenderHasCutLine,
} from '@plannotator/core/pierre-long-lines';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  if (hasDom) document.body.replaceChildren();
});

afterAll(async () => {
  await disposeHighlighter();
});

const LONG_LINE = `export const rows = [${Array.from({ length: 300 }, (_, i) => `'row${i}'`).join(', ')}];`;
const LONG_FILE = { name: 'rows.ts', contents: `export const header = 'rows';\n${LONG_LINE}\nexport const count = 1;\n` };
const SHORT_FILE = { name: 'short.ts', contents: `export const header = 'rows';\nexport const count = 1;\n` };

/** Marks the prerender's `<pre>` so the test can tell it from one the page draws. */
const marked = (html: string) => html.replace('<pre', '<pre data-test-prerender');

async function waitFor(check: () => boolean, what: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

const shadow = () => host?.querySelector('diffs-container')?.shadowRoot ?? null;
const drawnLines = () => Array.from(shadow()?.querySelectorAll('[data-content] > [data-line]') ?? []).map((line) => line.textContent ?? '');

async function renderView(file: { name: string; contents: string }, prerenderedHTML: string) {
  const { CodeFileView } = await import('./CodeFilePopout');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<CodeFileView filepath={`/repo/src/${file.name}`} contents={file.contents} prerenderedHTML={prerenderedHTML} />));
}

describe.if(hasDom)("a code file's prerender with a cut line", () => {
  test('the cut checks agree with Pierre: a line over 1,000 characters is cut, one of 1,000 is not', async () => {
    const at = (length: number, eol = '\n') => `${'a'.repeat(length)}${eol}`;
    for (const [contents, cut] of [
      [at(PIERRE_CUT_LENGTH), false],
      [at(PIERRE_CUT_LENGTH, '\r\n'), false],
      [at(PIERRE_CUT_LENGTH + 1), true],
      [`short\n${at(PIERRE_CUT_LENGTH + 1, '')}`, true],
    ] as const) {
      const { prerenderedHTML } = await preloadFile({ file: { name: 'a.txt', contents }, options: { disableFileHeader: true } });
      expect(prerenderHasCutLine(prerenderedHTML), `Pierre cuts ${JSON.stringify(contents.slice(-8))}`).toBe(cut);
      expect(hasLineLongerThanPierreCut(contents)).toBe(cut);
    }
  });

  test('is dropped: the page draws the file itself, the long line whole', async () => {
    const { prerenderedHTML } = await preloadFile({ file: LONG_FILE, options: { disableFileHeader: true } });
    expect(prerenderHasCutLine(prerenderedHTML), 'the stand-in prerender is cut').toBe(true);
    await renderView(LONG_FILE, marked(prerenderedHTML));
    await waitFor(() => drawnLines().length > 0, 'the drawn rows');
    expect(shadow()!.querySelector('pre[data-test-prerender]'), 'the prerender is not used').toBeNull();
    expect(shadow()!.querySelector('[data-expand-line]'), 'no "Show full line" button').toBeNull();
    expect(drawnLines()).toContain(LONG_LINE);
  });

  test('one with no cut is kept', async () => {
    const { prerenderedHTML } = await preloadFile({ file: SHORT_FILE, options: { disableFileHeader: true, ...PIERRE_LONG_LINE_OPTIONS } });
    expect(prerenderHasCutLine(prerenderedHTML)).toBe(false);
    await renderView(SHORT_FILE, marked(prerenderedHTML));
    await waitFor(() => drawnLines().length > 0, 'the drawn rows');
    expect(shadow()!.querySelector('pre[data-test-prerender]'), 'the prerender is used').not.toBeNull();
  });
});
