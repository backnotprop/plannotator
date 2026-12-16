/// <reference types="bun-types" />
/**
 * Pierre 1.7.2 cuts every line longer than its tokenize limit (1,000 by
 * default) behind a "Show full line" button. Before 1.7.2 such a line was
 * drawn whole and left uncoloured, and so it must stay: both copies of Pierre
 * we ship take a patched `cutLongLines` option, and every surface passes
 * PIERRE_LONG_LINE_OPTIONS (packages/core/pierre-long-lines.ts) while keeping
 * Pierre's tokenize limit. Each configuration we draw with is checked with two
 * changed lines: the spec's line (tests/e2e/review-wheel-no-sideways.spec.ts),
 * about 1,840 characters whose only change is its last word, and one over
 * 12,000 characters. Each must be drawn whole, with no cut button, and not
 * syntax-coloured, while a short line beside it is coloured:
 *
 *  - code review's diffs (also the Inbox, guides.show and the VS Code Guide
 *    tab, which draw through AllFilesCodeView): the vendored fork
 *    `@pierre/diffs-sem`, split and unified, with the 1,840-character line's
 *    far-right change marked (MAX_LINE_DIFF_LENGTH), so revealFirstChange can
 *    bring it into view; and once through the fork's React CodeView with
 *    codeViewLineOptions, as AllFilesCodeView draws (CodeView hands each item
 *    its options through its own option keys);
 *  - a diff drawn by stock `@pierre/diffs` (DiffViewer, DiffHunkPreview on
 *    stock pages);
 *  - a code file (CodeFilePopout) and its server-side prerender (`preloadFile`,
 *    Bun and Pi servers): stock `File` / `preloadFile`.
 *
 * Rendered into happy-dom. DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import * as sem from '@pierre/diffs-sem';
import { CodeView as SemCodeView } from '@pierre/diffs-sem/react';
import * as stock from '@pierre/diffs';
import { preloadFile } from '@pierre/diffs/ssr';
import { PIERRE_LONG_LINE_OPTIONS } from '@plannotator/core/pierre-long-lines';
import { codeViewLineOptions } from './codeViewLineOptions';
import { MAX_LINE_DIFF_LENGTH } from './diffChromeMetrics';

const hasDom = typeof document !== 'undefined';

const items = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `'${prefix}${i}'`).join(', ');
const ROUTES = items('route', 160);
const ROWS = items('row', 1200);
const source = (last: string) =>
  `export const header = 'routes';\n\nexport const routes = [${ROUTES}, '${last}'];\n\nexport const rows = [${ROWS}, '${last}'];\n\nexport function count() {\n  return routes.length;\n}\n`;
const OLD = { name: 'z-routes.ts', contents: source('legacy') };
const NEW = { name: 'z-routes.ts', contents: source('current') };
const ROUTES_LINE = `export const routes = [${ROUTES}, 'current'];`;
const ROWS_LINE = `export const rows = [${ROWS}, 'current'];`;

async function waitFor(check: () => boolean, what: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** Token spans carry their colour in an inline style. */
const coloured = (line: Element) => line.querySelectorAll('span[style]').length > 0;

/**
 * The drawn rows of both long lines are whole (each ends where the line ends),
 * carry no "Show full line" cut and are not coloured; the short `count` line is
 * coloured, so the check above is not vacuous.
 */
function expectLongLinesWholeAndPlain(root: ParentNode, rowsPerLine: number) {
  expect(root.querySelector('[data-expand-line]'), 'no "Show full line" button anywhere').toBeNull();
  const lines = Array.from(root.querySelectorAll('[data-content] > [data-line]'));
  for (const start of ['export const routes', 'export const rows']) {
    const long = lines.filter((line) => (line.textContent ?? '').startsWith(start));
    expect(long.length, `the rows of "${start}"`).toBe(rowsPerLine);
    for (const line of long) {
      expect(line.textContent).toMatch(/'(legacy|current)'\];$/);
      expect(coloured(line), `"${start}" (${line.textContent!.length} characters) is not syntax-coloured`).toBe(false);
    }
  }
  const short = lines.find((line) => (line.textContent ?? '').startsWith('export function count'));
  expect(short, 'the short line').toBeDefined();
  expect(coloured(short!), 'the short line is coloured').toBe(true);
}

const rowsDrawn = (container: HTMLElement) => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line]').length ?? 0) > 0;
const shortLineColoured = (container: HTMLElement) =>
  Array.from(container.shadowRoot?.querySelectorAll('[data-content] > [data-line]') ?? []).some((line) => (line.textContent ?? '').startsWith('export function count') && coloured(line));

describe.if(hasDom)('lines longer than 1,000 characters are drawn whole, never cut, and not coloured', () => {
  afterAll(async () => {
    await sem.disposeHighlighter();
    await stock.disposeHighlighter();
  });

  for (const diffStyle of ['split', 'unified'] as const) {
    test(`code review (fork, ${diffStyle}): whole, uncoloured, with the far-right change marked`, async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const fileDiff = sem.parseDiffFromFile(OLD, NEW);
      const instance = new sem.FileDiff<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: sem.DEFAULT_THEMES, diffStyle, lineDiffType: 'word-alt', maxLineDiffLength: MAX_LINE_DIFF_LENGTH, ...PIERRE_LONG_LINE_OPTIONS });
      try {
        instance.render({ fileDiff, fileContainer: container, forceRender: true });
        await waitFor(() => rowsDrawn(container) && shortLineColoured(container), 'the coloured diff rows');
        expectLongLinesWholeAndPlain(container.shadowRoot!, 2);
        const marks = Array.from(container.shadowRoot!.querySelectorAll('[data-diff-span]')).map((mark) => mark.textContent);
        expect(marks).toContain('legacy');
        expect(marks).toContain('current');
      } finally {
        instance.cleanUp();
        container.remove();
      }
    });
  }

  test("code review through CodeView (AllFilesCodeView's component and line options): whole and uncoloured", async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const fileDiff = sem.parseDiffFromFile(OLD, NEW);
    const item = { id: 'z-routes.ts', type: 'diff', fileDiff, version: 0 } as sem.CodeViewItem<undefined>;
    // happy-dom reports zero-size rects: give the virtualizer a viewport so the item is drawn.
    const viewport = (el: HTMLDivElement | null) => {
      if (el) el.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 800, width: 1000, height: 800, toJSON: () => ({}) }) as DOMRect;
    };
    const itemShadow = () => host.querySelector('diffs-container')?.shadowRoot ?? null;
    const itemContainer = () => host.querySelector('diffs-container') as HTMLElement | null;
    try {
      await act(async () => root.render(createElement(SemCodeView<undefined>, {
        containerRef: viewport,
        initialItems: [item],
        options: { disableErrorHandling: true, theme: sem.DEFAULT_THEMES, ...codeViewLineOptions({ diffStyle: 'unified', lineDiffType: 'word-alt' }) },
      })));
      await waitFor(() => {
        const container = itemContainer();
        return container != null && rowsDrawn(container) && shortLineColoured(container);
      }, 'the coloured CodeView rows');
      expectLongLinesWholeAndPlain(itemShadow()!, 2);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  test('a diff drawn by stock Pierre: whole and uncoloured', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const fileDiff = stock.parseDiffFromFile(OLD, NEW);
    const instance = new stock.FileDiff<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: stock.DEFAULT_THEMES, diffStyle: 'unified', lineDiffType: 'word-alt', ...PIERRE_LONG_LINE_OPTIONS });
    try {
      instance.render({ fileDiff, fileContainer: container, forceRender: true });
      await waitFor(() => rowsDrawn(container) && shortLineColoured(container), 'the coloured diff rows');
      expectLongLinesWholeAndPlain(container.shadowRoot!, 2);
    } finally {
      instance.cleanUp();
      container.remove();
    }
  });

  test('a code file (CodeFilePopout, stock File): whole and uncoloured', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const instance = new stock.File<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: stock.DEFAULT_THEMES, ...PIERRE_LONG_LINE_OPTIONS });
    try {
      instance.render({ file: NEW, fileContainer: container, forceRender: true });
      await waitFor(() => rowsDrawn(container) && shortLineColoured(container), 'the coloured file rows');
      expectLongLinesWholeAndPlain(container.shadowRoot!, 1);
    } finally {
      instance.cleanUp();
      container.remove();
    }
  });

  test("a code file's server-side prerender (preloadFile): whole, uncoloured, no cut button", async () => {
    const { prerenderedHTML } = await preloadFile({ file: NEW, options: { disableFileHeader: true, ...PIERRE_LONG_LINE_OPTIONS } });
    const host = document.createElement('div');
    host.innerHTML = prerenderedHTML;
    expectLongLinesWholeAndPlain(host, 1);
    const text = Array.from(host.querySelectorAll('[data-content] > [data-line]')).map((line) => line.textContent ?? '');
    expect(text).toContain(ROUTES_LINE);
    expect(text).toContain(ROWS_LINE);
  });
});
