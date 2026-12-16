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

// The same harbor with 30 edited lines above the moves and two moved functions: split and unified rows
// drift apart above the folds, so a fold is only found by the old lines it hides.
const fn = (name: string, n: number) => `export function ${name}(berth: { id: string; lines: number }) {\n${Array.from({ length: n }, (_, i) => `  if (berth.lines > ${i + 1}) log('${name} ${i + 1}', berth.id);`).join('\n')}\n  return { berth: berth.id };\n}\n`;
const KNOTS_OLD = Array.from({ length: 30 }, (_, i) => `export const knot${i} = ${i};`).join('\n');
const KNOTS_NEW = Array.from({ length: 30 }, (_, i) => `export const knot${i} = ${i * 7 + 100};`).join('\n');
const BUOY = fn('setBuoy', 4);
const REST2 = Array.from({ length: 4 }, (_, i) => `export function coilRope${i + 1}(metres: number) {\n  return metres * ${i + 2};\n}\n`).join('\n');
const DRIFT_OLD = `import { log } from './log';\n${KNOTS_OLD}\n\n${fn('moorVessel', 8)}\n${REST}\n${BUOY}\n${REST2}`;
const DRIFT_NEW = `import { log } from './log';\n${KNOTS_NEW}\n\n${REST}\n${REST2}\n${fn('moorVessel', 8)}\n${BUOY}`;

/** Draws `oldText` → `newText` as the tab and All changes do, with the engine's operations and folds. */
async function drawSemantic(oldText: string, newText: string, layout: 'split' | 'unified') {
  const result = await semanticDiffFile(languageForPath(PATH)!, oldText, newText, PATH);
  const fileDiff = semanticFileDiff(result as unknown as SemDiffResult, { path: PATH }, oldText, newText, `${PATH}#nav-test-${layout}`);
  expect(fileDiff).not.toBeNull();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const instance = new FileDiff<undefined>({ disableFileHeader: true, disableErrorHandling: true, theme: DEFAULT_THEMES, diffStyle: layout });
  instance.render({ fileDiff: fileDiff!, fileContainer: container, forceRender: true });
  await waitFor(() => (container.shadowRoot?.querySelectorAll('[data-content] > [data-line-index]').length ?? 0) > 0, 'the diff rows');
  return {
    fileDiff: fileDiff!,
    container,
    folds: () => [...container.shadowRoot!.querySelectorAll<HTMLElement>('[data-content] > [data-semantic-fold]')],
    done: () => {
      instance.cleanUp();
      container.remove();
    },
  };
}

/** True when `el` is the row of the change's first line, or the closed fold whose old lines hold it. */
function landsOnItsOwn(el: HTMLElement, change: ReturnType<typeof listDiffChanges>[number]): boolean {
  const index = el.getAttribute('data-line-index');
  if (index != null) return Number.parseInt(index, 10) === change.unifiedIndex;
  if (!el.hasAttribute('data-semantic-fold')) return false;
  const start = Number(el.getAttribute('data-semantic-fold-start'));
  const end = Number(el.getAttribute('data-semantic-fold-end'));
  return change.side === 'deletions' && start <= change.lineNumber && change.lineNumber <= end;
}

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
      const drawing = await drawSemantic(OLD, NEW, layout);
      try {
        const changes = listDiffChanges(drawing.fileDiff.hunks);
        const found = changes.map((change) => findChangeElement(drawing.container, change));
        expect(found.map((el, i) => (el ? 'row' : `none at unified ${changes[i]!.unifiedIndex}`))).toEqual(changes.map(() => 'row'));
        // What made the bug: the run of removed lines starts on a blank line the fork draws as context,
        // just above the closed moved blocks.
        expect(drawing.folds().length).toBeGreaterThan(0);
        expect(found.some((el) => el?.getAttribute('data-line-type') === 'context')).toBe(true);
        // Each lands on its own change: the row of its first line, or the fold holding it.
        found.forEach((el, i) => expect(landsOnItsOwn(el!, changes[i]!)).toBe(true));
      } finally {
        drawing.done();
      }
    });

    test(`with edited lines above two closed moved blocks, each change in a block lands on that block (${layout})`, async () => {
      const drawing = await drawSemantic(DRIFT_OLD, DRIFT_NEW, layout);
      try {
        const folds = drawing.folds();
        const changes = listDiffChanges(drawing.fileDiff.hunks);
        const found = changes.map((change) => findChangeElement(drawing.container, change));
        expect(folds.length).toBe(2);
        // The trap this guards: in split view a fold's row range counts split rows, which the edits above
        // put behind the unified ones, so a range can cover another block's change.
        const ranges = folds.map((fold) => fold.getAttribute('data-row-range')!.split(',').map(Number) as [number, number]);
        const covers = (range: [number, number], unified: number) => range[0] <= unified && unified <= range[1];
        const misleading = changes.some((change, i) => ranges.some((range) => covers(range, change.unifiedIndex) && found[i] !== folds[ranges.indexOf(range)]));
        expect(misleading).toBe(layout === 'split');
        expect(found.map((el, i) => (el ? 'row' : `none at unified ${changes[i]!.unifiedIndex}`))).toEqual(changes.map(() => 'row'));
        found.forEach((el, i) => expect(landsOnItsOwn(el!, changes[i]!)).toBe(true));
        // Both blocks stand for a change, each for its own.
        const landedFolds = new Set(found.filter((el) => el?.hasAttribute('data-semantic-fold')));
        expect(landedFolds.size).toBe(2);
      } finally {
        drawing.done();
      }
    });
  }
});
