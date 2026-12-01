/// <reference types="bun-types" />
/**
 * Pierre 1.7.2 cuts every line longer than its tokenize limit (1,000 by
 * default) behind a "Show full line" button. Before 1.7.2 such a line was
 * drawn whole, so no surface may start cutting one (packages/core/
 * pierre-long-lines.ts). Each configuration we draw with is checked here with
 * the spec's line (tests/e2e/review-wheel-no-sideways.spec.ts), about 1,840
 * characters whose only change is its last word:
 *
 *  - code review's diffs (and the Inbox's, which draw through the same pool):
 *    the vendored fork `@pierre/diffs-sem` with DIFF_LONG_LINE_OPTIONS, the
 *    line whole and its far-right change marked, so revealFirstChange can
 *    bring it into view;
 *  - guides.show and the VS Code Guide tab: stock `@pierre/diffs` with
 *    FILE_LONG_LINE_OPTIONS (their pool keeps its own change-mark limit);
 *  - a code file (CodeFilePopout) and its server-side prerender (`preloadFile`,
 *    Bun and Pi servers): stock `File` / `preloadFile` with FILE_LONG_LINE_OPTIONS.
 *
 * Rendered into happy-dom. DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import * as sem from '@pierre/diffs-sem';
import * as stock from '@pierre/diffs';
import { preloadFile } from '@pierre/diffs/ssr';
import { DIFF_LONG_LINE_OPTIONS, FILE_LONG_LINE_OPTIONS } from '@plannotator/core/pierre-long-lines';

const hasDom = typeof document !== 'undefined';

const ROUTES = Array.from({ length: 160 }, (_, i) => `'route${i}'`).join(', ');
const routes = (last: string) => `export const header = 'routes';\n\nexport const routes = [${ROUTES}, '${last}'];\n\nexport function count() {\n  return routes.length;\n}\n`;
const LONG_LINE = `export const routes = [${ROUTES}, 'current'];`;

async function waitFor(check: () => boolean, what: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** The drawn rows of the long line: none of them cut, each ending where the line ends. */
function expectLongLinesWhole(root: ShadowRoot, count: number) {
  const longLines = Array.from(root.querySelectorAll('[data-content] > [data-line]')).filter((line) => (line.textContent ?? '').startsWith('export const routes'));
  expect(longLines.length, 'the long line rows').toBe(count);
  for (const line of longLines) {
    expect(line.querySelector('[data-expand-line]'), 'no "Show full line" cut on the line').toBeNull();
    expect(line.textContent).toMatch(/'(legacy|current)'\];$/);
  }
}

describe.if(hasDom)('a line longer than 1,000 characters is drawn whole', () => {
  afterAll(async () => {
    await sem.disposeHighlighter();
    await stock.disposeHighlighter();
  });

  for (const diffStyle of ['split', 'unified'] as const) {
    test(`code review (${diffStyle}): drawn whole, with its far-right change marked`, async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const fileDiff = sem.parseDiffFromFile({ name: 'z-routes.ts', contents: routes('legacy') }, { name: 'z-routes.ts', contents: routes('current') });
      const instance = new sem.FileDiff<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: sem.DEFAULT_THEMES, diffStyle, lineDiffType: 'word-alt', ...DIFF_LONG_LINE_OPTIONS });
      try {
        instance.render({ fileDiff, fileContainer: container, forceRender: true });
        await waitFor(() => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line]').length ?? 0) > 0, 'the diff rows');
        expectLongLinesWhole(container.shadowRoot!, 2);
        const marks = Array.from(container.shadowRoot!.querySelectorAll('[data-diff-span]')).map((mark) => mark.textContent);
        expect(marks).toContain('legacy');
        expect(marks).toContain('current');
      } finally {
        instance.cleanUp();
        container.remove();
      }
    });
  }

  test('guides.show and the VS Code Guide tab (stock Pierre): the diff line drawn whole', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const fileDiff = stock.parseDiffFromFile({ name: 'z-routes.ts', contents: routes('legacy') }, { name: 'z-routes.ts', contents: routes('current') });
    const instance = new stock.FileDiff<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: stock.DEFAULT_THEMES, diffStyle: 'unified', lineDiffType: 'word-alt', ...FILE_LONG_LINE_OPTIONS });
    try {
      instance.render({ fileDiff, fileContainer: container, forceRender: true });
      await waitFor(() => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line]').length ?? 0) > 0, 'the diff rows');
      expectLongLinesWhole(container.shadowRoot!, 2);
    } finally {
      instance.cleanUp();
      container.remove();
    }
  });

  test('a code file (CodeFilePopout): the line drawn whole', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const instance = new stock.File<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: stock.DEFAULT_THEMES, ...FILE_LONG_LINE_OPTIONS });
    try {
      instance.render({ file: { name: 'z-routes.ts', contents: routes('current') }, fileContainer: container, forceRender: true });
      await waitFor(() => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line]').length ?? 0) > 0, 'the file rows');
      expectLongLinesWhole(container.shadowRoot!, 1);
    } finally {
      instance.cleanUp();
      container.remove();
    }
  });

  test("a code file's server-side prerender (preloadFile): the line whole, no cut button", async () => {
    const { prerenderedHTML } = await preloadFile({ file: { name: 'z-routes.ts', contents: routes('current') }, options: { disableFileHeader: true, ...FILE_LONG_LINE_OPTIONS } });
    const host = document.createElement('div');
    host.innerHTML = prerenderedHTML;
    expect(host.querySelector('[data-expand-line]'), 'no "Show full line" button').toBeNull();
    const text = Array.from(host.querySelectorAll('[data-line]')).map((line) => line.textContent ?? '');
    expect(text).toContain(LONG_LINE);
  });
});
