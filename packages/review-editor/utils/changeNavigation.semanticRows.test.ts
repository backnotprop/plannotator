/// <reference types="bun-types" />
/**
 * `N` / `Shift+N` land on each change of a file drawn semantically: every change the jump lists
 * (`listDiffChanges`) has a row among the rows the fork really draws (`findChangeElement`).
 *
 * A semantic drawing types its rows by the engine's operations, not by the patch: a changed line no
 * operation covers (the blank line between moved blocks) is drawn `context`, and a closed moved
 * block is one fold row. A change that starts on such a line once had no row to land on, so `N`
 * in a file's tab stopped at the top of the file. Stand-in rows agreed with the code that read
 * them; this draws the real thing: the engine (`@plannotator/sem-jiff`) over both texts, drawn by
 * the vendored fork (`@pierre/diffs-sem`, vendor/pierre-diffs/FORK.md) into happy-dom.
 *
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { DEFAULT_THEMES, disposeHighlighter, FileDiff } from '@pierre/diffs-sem';
import { languageForPath, semanticDiffFile } from '@plannotator/sem-jiff';
import { semanticFileDiff } from '../semDiff/semanticDrawing';
import type { SemDiffResult } from '../semDiff/semDiffClient';
import { findChangeElement, listDiffChanges } from './changeNavigation';

const hasDom = typeof document !== 'undefined';

// Project harbor: moorVessel moved from the top of the file to its end, past the slackLine functions.
const PATH = 'src/moorings.ts';
const steps = Array.from({ length: 8 }, (_, i) => `  if (berth.lines > ${i + 1}) log('mooring line ${i + 1}', berth.id);`).join('\n');
const MOOR = `export function moorVessel(berth: { id: string; lines: number }) {\n${steps}\n  return { berth: berth.id, moored: true };\n}\n`;
const REST = Array.from({ length: 4 }, (_, i) => `export function slackLine${i + 1}(metres: number) {\n  return metres - ${i + 1};\n}\n`).join('\n');
const OLD = `import { log } from './log';\n\n${MOOR}\n${REST}`;
const NEW = `import { log } from './log';\n\n${REST}\n${MOOR}`;

async function waitFor(check: () => boolean, what: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

describe.if(hasDom)('change navigation over a semantic drawing (DOM, real engine and fork)', () => {
  afterAll(() => {
    disposeHighlighter();
  });

  for (const layout of ['split', 'unified'] as const) {
    test(`every change has a row to land on, the ones drawn as context or folded included (${layout})`, async () => {
      const result = await semanticDiffFile(languageForPath(PATH)!, OLD, NEW, PATH);
      const fileDiff = semanticFileDiff(result as unknown as SemDiffResult, { path: PATH }, OLD, NEW, `${PATH}#nav-test`);
      expect(fileDiff).not.toBeNull();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const instance = new FileDiff<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: DEFAULT_THEMES, diffStyle: layout });
      try {
        instance.render({ fileDiff: fileDiff!, fileContainer: container, forceRender: true });
        await waitFor(() => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line-index]').length ?? 0) > 0, 'the diff rows');

        const changes = listDiffChanges(fileDiff!.hunks);
        const found = changes.map((change) => findChangeElement(container, change));
        expect(found.map((el, i) => (el ? 'row' : `none at unified ${changes[i]!.unifiedIndex}`))).toEqual(changes.map(() => 'row'));
        // What made the bug: the run of removed lines starts on a blank line the fork draws as context,
        // just above the closed moved blocks.
        expect(container.shadowRoot!.querySelectorAll('[data-content] > [data-semantic-fold][data-row-range]').length).toBeGreaterThan(0);
        expect(found.some((el) => el?.getAttribute('data-line-type') === 'context')).toBe(true);
        // Each lands on its own change: the row of its first line, or the fold holding it.
        found.forEach((el, i) => {
          const unified = changes[i]!.unifiedIndex;
          const index = el!.getAttribute('data-line-index');
          if (index != null) expect(Number.parseInt(index, 10)).toBe(unified);
          else {
            const [first, last] = el!.getAttribute('data-row-range')!.split(',').map(Number);
            expect(first! <= unified && unified <= last!).toBe(true);
          }
        });
      } finally {
        instance.cleanUp();
        container.remove();
      }
    });
  }
});
