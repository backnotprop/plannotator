/// <reference types="bun-types" />
/**
 * The "+" on a line number stays on the line the pointer rests on when the diff
 * library draws every row again (code review's highlighted result landing just
 * after the plain first one). Before the fix the "+" was put back on the
 * hovered line's old number cell, which the new rows had replaced, so it was
 * not in the page until the pointer moved.
 *
 * Real `@pierre/diffs-sem` (the vendored fork code review draws with,
 * vendor/pierre-diffs/FORK.md) and the stock `@pierre/diffs` with its patch
 * (the plan page's code file view), rendered into happy-dom.
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { DEFAULT_THEMES, disposeHighlighter, FileDiff, parseDiffFromFile } from '@pierre/diffs-sem';
import { disposeHighlighter as disposeStockHighlighter, File as StockFile } from '@pierre/diffs';

const hasDom = typeof document !== 'undefined';

const lines = (n: number, changed: number[], word: string, edited?: number) =>
  Array.from({ length: n }, (_, i) =>
    changed.includes(i + 1) ? `const row${i + 1} = '${word}';` : `const row${i + 1} = '${i + 1 === edited ? 'edited' : 'same'}';`,
  ).join('\n') + '\n';

const OLD = lines(14, [8, 9], 'old');
const NEW = lines(14, [8, 9], 'new');

async function waitFor(check: () => boolean, what: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

describe.if(hasDom)('the "+" after the diff draws every row again', () => {
  afterAll(async () => {
    await disposeHighlighter();
    await disposeStockHighlighter();
  });

  for (const layout of ['split', 'unified'] as const) {
    test(`${layout}: the "+" stays on the line number the still pointer rests on`, async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const instance = new FileDiff<undefined>({
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        diffStyle: layout,
        enableLineSelection: true,
        enableGutterUtility: true,
        onGutterUtilityClick: () => {},
      });
      try {
        instance.render({
          fileDiff: parseDiffFromFile({ name: 'rows.ts', contents: OLD }, { name: 'rows.ts', contents: NEW }),
          fileContainer: container,
          forceRender: true,
        });
        const root = () => container.shadowRoot;
        const column = () => root()?.querySelector<HTMLElement>(layout === 'split' ? '[data-code][data-additions]' : '[data-code]') ?? null;
        /** New line `line`'s number cell, as drawn now. */
        const numberCell = (line: number) => {
          const code = column();
          const content = code?.querySelector(`[data-content] > [data-line="${line}"]:not([data-line-type="change-deletion"])`);
          const index = content?.getAttribute('data-line-index');
          return index == null ? null : code!.querySelector<HTMLElement>(`[data-gutter] > [data-column-number][data-line-index="${index}"]`);
        };
        const plus = () => root()!.querySelector<HTMLElement>('[data-gutter-utility-slot]');
        await waitFor(() => numberCell(9) != null, 'new line 9 drawn');

        const before = numberCell(9)!;
        before.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true, composed: true }));
        expect(plus()?.parentElement, 'the "+" on new line 9 once pointed at').toBe(before);

        // A new result for the same file, on the same instance: every row is written again.
        instance.render({
          fileDiff: parseDiffFromFile({ name: 'rows.ts', contents: OLD }, { name: 'rows.ts', contents: lines(14, [8, 9], 'new', 11) }),
          forceRender: true,
        });
        await waitFor(() => column()?.textContent?.includes("row11 = 'edited'") === true, 'the new result drawn');
        expect(before.isConnected, 'line 9 has a new number cell').toBe(false);

        const after = numberCell(9)!;
        expect(plus()?.isConnected, 'the "+" is in the page').toBe(true);
        expect(plus()?.parentElement, 'the "+" on new line 9 after the rows were drawn again').toBe(after);
        expect(plus()?.style.visibility).not.toBe('hidden');
      } finally {
        instance.cleanUp();
        container.remove();
      }
    });
  }

  test('stock package, a file view: the "+" and the hover mark stay on the line the still pointer rests on', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const instance = new StockFile<undefined>({
      disableFileHeader: true,
      theme: DEFAULT_THEMES,
      enableLineSelection: true,
      enableGutterUtility: true,
      lineHoverHighlight: 'line',
    });
    try {
      instance.render({ file: { name: 'rows.ts', contents: NEW }, fileContainer: container, forceRender: true });
      const root = () => container.shadowRoot;
      const numberCell = (line: number) => root()?.querySelector<HTMLElement>(`[data-gutter] > [data-column-number="${line}"]`) ?? null;
      const row = (line: number) => root()?.querySelector<HTMLElement>(`[data-content] > [data-line="${line}"]`) ?? null;
      const plus = () => root()!.querySelector<HTMLElement>('[data-gutter-utility-slot]');
      await waitFor(() => numberCell(9) != null, 'line 9 drawn');

      const before = numberCell(9)!;
      before.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true, composed: true }));
      expect(plus()?.parentElement, 'the "+" on line 9 once pointed at').toBe(before);

      instance.render({ file: { name: 'rows.ts', contents: lines(14, [8, 9], 'new', 11) }, forceRender: true });
      await waitFor(() => row(11)?.textContent?.includes("row11 = 'edited'") === true, 'the new contents drawn');
      expect(before.isConnected, 'line 9 has a new number cell').toBe(false);

      expect(plus()?.isConnected, 'the "+" is in the page').toBe(true);
      expect(plus()?.parentElement, 'the "+" on line 9 after the rows were drawn again').toBe(numberCell(9));
      expect(row(9)?.hasAttribute('data-hovered'), 'line 9 still marked hovered').toBe(true);
    } finally {
      instance.cleanUp();
      container.remove();
    }
  });
});
