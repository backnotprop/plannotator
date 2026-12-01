/// <reference types="bun-types" />
/**
 * Code review marks changed characters on lines up to 10,000 characters and
 * opens a file with its first change in view (revealFirstChange). Pierre 1.7.2
 * cuts every line longer than its tokenize limit (1,000 by default) behind a
 * "…" button, so a change past the cut was neither drawn nor marked, and
 * jumping to the file left it out of sight. The review's long-line options
 * keep such a line whole and marked.
 *
 * Real `@pierre/diffs-sem` (the vendored fork code review and the Inbox
 * window draw with, vendor/pierre-diffs/FORK.md), rendered into happy-dom.
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { DEFAULT_THEMES, disposeHighlighter, FileDiff, parseDiffFromFile } from '@pierre/diffs-sem';
import { REVIEW_LONG_LINE_OPTIONS } from './diffChromeMetrics';

const hasDom = typeof document !== 'undefined';

// The same file as tests/e2e/review-wheel-no-sideways.spec.ts: one line of
// about 1,840 characters whose only change is its last word.
const ROUTES = Array.from({ length: 160 }, (_, i) => `'route${i}'`).join(', ');
const routes = (last: string) => `export const header = 'routes';\n\nexport const routes = [${ROUTES}, '${last}'];\n\nexport function count() {\n  return routes.length;\n}\n`;

async function waitFor(check: () => boolean, what: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

describe.if(hasDom)('a changed line longer than 1,000 characters in code review', () => {
  afterAll(async () => {
    await disposeHighlighter();
  });

  for (const diffStyle of ['split', 'unified'] as const) {
    test(`${diffStyle}: is drawn whole, with its far-right change marked`, async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const fileDiff = parseDiffFromFile({ name: 'z-routes.ts', contents: routes('legacy') }, { name: 'z-routes.ts', contents: routes('current') });
      const instance = new FileDiff<undefined>({
        disableFileHeader: true,
        disableErrorHandling: true,
        theme: DEFAULT_THEMES,
        diffStyle,
        lineDiffType: 'word-alt',
        ...REVIEW_LONG_LINE_OPTIONS,
      });
      try {
        instance.render({ fileDiff, fileContainer: container, forceRender: true });
        const root = () => container.shadowRoot!;
        await waitFor(() => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line]').length ?? 0) > 0, 'the diff rows');
        const longLines = Array.from(root().querySelectorAll('[data-content] > [data-line]')).filter((line) => (line.textContent ?? '').startsWith('export const routes'));
        expect(longLines.length, 'the old and the new long line').toBe(2);
        for (const line of longLines) {
          expect(line.querySelector('[data-expand-line]'), 'no "…" cut on the line').toBeNull();
          expect(line.textContent).toMatch(/'(legacy|current)'\];$/);
        }
        const marks = Array.from(root().querySelectorAll('[data-diff-span]')).map((mark) => mark.textContent);
        expect(marks).toContain('legacy');
        expect(marks).toContain('current');
      } finally {
        instance.cleanUp();
        container.remove();
      }
    });
  }
});
