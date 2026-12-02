/**
 * A file whose semantic drawing throws in the vendored Pierre fork falls back to
 * its plain diff by itself; the other files stay semantic and All changes is
 * never replaced by the error boundary.
 *
 * Real `@pierre/diffs-sem` (the fork code review and the Inbox draw with) inside
 * the real AllFilesCodeView, split view, in happy-dom. The engine is a fake
 * client, except in the last test, which runs the real engine on a made-up
 * Kotlin file QA found the fork throwing on.
 *
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiffFile } from '../types';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';

const hasDom = typeof document !== 'undefined';
const realPierreDiffs = { ...(await import('@pierre/diffs')) };
const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
const sem = await import('@pierre/diffs-sem');
const semReact = await import('@pierre/diffs-sem/react');
const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

mock.module('@pierre/diffs', () => ({ ...sem }));
mock.module('@pierre/diffs/react', () => ({ ...semReact }));
mock.module('../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));
mock.module('../hooks/usePierreTheme', () => ({
  buildLineBgOverrides: () => '',
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: 'light', css: '' }),
}));

const { AllFilesCodeView } = await import('./AllFilesCodeView');

afterAll(async () => {
  mock.module('@pierre/diffs', () => realPierreDiffs);
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
  await sem.disposeHighlighter();
});

const numbered = (count: number, edit: (line: number) => string | null = () => null) =>
  `${Array.from({ length: count }, (_, i) => edit(i + 1) ?? `const line${i + 1} = ${i + 1};`).join('\n')}\n`;

/** 30 lines; lines 2 and 25 change, so the diff has two hunks with a separator between them. */
const OLD = numbered(30);
const NEW = numbered(30, (line) => (line === 2 || line === 25 ? `const line${line} = ${line * 10};` : null));
const PATCH = (path: string) =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1,5 +1,5 @@',
    ' const line1 = 1;',
    '-const line2 = 2;',
    '+const line2 = 20;',
    ' const line3 = 3;',
    ' const line4 = 4;',
    ' const line5 = 5;',
    '@@ -22,7 +22,7 @@',
    ' const line22 = 22;',
    ' const line23 = 23;',
    ' const line24 = 24;',
    '-const line25 = 25;',
    '+const line25 = 250;',
    ' const line26 = 26;',
    ' const line27 = 27;',
    ' const line28 = 28;',
    '',
  ].join('\n');

const movedOp = (oldRange: { start: number; end: number }, newRange: { start: number; end: number }) => ({
  type: 'moved',
  spans: [
    {
      role: 'root',
      relation: 'moved',
      old: [{ start: { line: oldRange.start, character: 0 }, end: { line: oldRange.end + 1, character: 0 } }],
      new: [{ start: { line: newRange.start, character: 0 }, end: { line: newRange.end + 1, character: 0 } }],
      linePairs: [{ old: oldRange, new: newRange }],
    },
  ],
  lines: { old: [{ ...oldRange, spanIndex: 0 }], new: [{ ...newRange, spanIndex: 0 }] },
  symbol: { name: 'block', kind: 'function' },
});

const result = (path: string, op: ReturnType<typeof movedOp>): SemDiffResult => ({
  semanticOperations: [op as never],
  semanticFolds: [],
  patch: PATCH(path),
  summary: { counts: { moved: 1 } } as never,
});

/** Next to each other in the drawn rows: fine. */
const GOOD = (path: string) => result(path, movedOp({ start: 2, end: 3 }, { start: 23, end: 24 }));
/** Old lines 3-24 run across the hunk separator: the fork's connector check throws. */
const ACROSS_SEPARATOR = (path: string) => result(path, movedOp({ start: 3, end: 24 }, { start: 23, end: 24 }));

const file = (path: string): DiffFile => ({ path, patch: PATCH(path), additions: 2, deletions: 2, status: 'modified' });

let root: Root | null = null;
let host: HTMLElement | null = null;
let restoreRects: (() => void) | null = null;

/** happy-dom lays nothing out: give every element a box so the virtualizer draws the files and the fork measures connectors. */
function giveBoxes() {
  const proto = HTMLElement.prototype;
  const original = proto.getBoundingClientRect;
  proto.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 900, width: 1200, height: 900, toJSON: () => ({}) }) as DOMRect;
  restoreRects = () => {
    proto.getBoundingClientRect = original;
  };
}

async function waitFor(check: () => boolean, what: string, detail: () => unknown = () => '') {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for ${what} ${JSON.stringify(detail())}`);
    await act(async () => new Promise((done) => setTimeout(done, 20)));
  }
}

function clientFor(results: Record<string, SemDiffResult | (() => Promise<SemDiffResult | null>)>): SemDiffClient {
  return {
    supports: (path) => path in results,
    diff: async (path) => {
      const answer = results[path]!;
      return typeof answer === 'function' ? answer() : answer;
    },
    attempt: async () => ({ result: null, failed: false }),
    dispose: () => {},
  };
}

const containers = () => [...(host?.querySelectorAll('diffs-container') ?? [])] as HTMLElement[];
/** Each file's chip state, keyed by the chip's label (it names the file). */
function chips(): Record<string, string | null> {
  const found: Record<string, string | null> = {};
  for (const note of host?.querySelectorAll<HTMLElement>('[data-semantic-note]') ?? []) found[note.getAttribute('aria-label') ?? ''] = note.getAttribute('data-semantic-note');
  return found;
}
const chipOf = (path: string) => Object.entries(chips()).find(([label]) => label.includes(path))?.[1];
const semanticColumns = () => containers().filter((node) => node.shadowRoot?.querySelector('[data-semantic-connectors]') != null).length;

async function mount(files: DiffFile[], texts: Record<string, { oldContent: string; newContent: string }>, client: SemDiffClient) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AllFilesCodeView
        files={files}
        diffStyle="split"
        annotations={[]}
        selectedAnnotationId={null}
        scrollTargetAnnotation={null}
        pendingSelection={null}
        onLineSelection={() => {}}
        onAddAnnotationForFile={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        onDeleteAnnotation={() => {}}
        readOnly
        contextExpansionAvailable={false}
        semDiffClient={client}
        fetchFileContent={async (f) => texts[f.path] ?? null}
      />,
    );
  });
}

function watchErrors() {
  const pageErrors: string[] = [];
  const onError = (event: Event) => {
    pageErrors.push(String((event as ErrorEvent).error ?? (event as ErrorEvent).message));
    event.preventDefault();
  };
  window.addEventListener('error', onError);
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  const consoleError = console.error;
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  };
  return {
    pageErrors,
    warnings,
    errors,
    restore: () => {
      window.removeEventListener('error', onError);
      console.warn = warn;
      console.error = consoleError;
    },
  };
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  restoreRects?.();
  restoreRects = null;
  document.body.innerHTML = '';
});

describe.if(hasDom)('a file whose semantic drawing throws is drawn plain, by itself', () => {
  test('a move whose old lines cross a separator: that file plain with its note not shown, the other two semantic, one warning, no error boundary', async () => {
    giveBoxes();
    const watch = watchErrors();
    try {
      const paths = ['a-first.ts', 'b-broken.ts', 'c-last.ts'];
      const texts = Object.fromEntries(paths.map((path) => [path, { oldContent: OLD, newContent: NEW }]));
      await mount(paths.map(file), texts, clientFor({ 'a-first.ts': GOOD('a-first.ts'), 'b-broken.ts': ACROSS_SEPARATOR('b-broken.ts'), 'c-last.ts': GOOD('c-last.ts') }));
      await waitFor(() => Object.keys(chips()).length === 3 && !Object.values(chips()).includes('working'), 'three settled chips');
      await waitFor(() => watch.warnings.length > 0 && Object.values(chips()).filter((state) => state === 'semantic').length === 2, 'the fallback', () => ({
        chips: chips(),
        pageErrors: watch.pageErrors.map((e) => e.slice(0, 160)),
        boundary: document.body.textContent?.includes("This part didn't load"),
        errors: watch.errors.length,
      }));
      await act(async () => new Promise((done) => setTimeout(done, 150)));

      expect(document.body.textContent).not.toContain("This part didn't load");
      expect([chipOf('a-first.ts'), chipOf('b-broken.ts'), chipOf('c-last.ts')]).toEqual(['semantic', 'off', 'semantic']);
      expect(semanticColumns(), 'connector columns: the two semantic files only').toBe(2);
      expect(watch.warnings).toHaveLength(1);
      expect(watch.warnings[0]).toContain('b-broken.ts');
      expect(watch.warnings[0]).toContain('not next to each other');
      expect(watch.pageErrors).toEqual([]);
    } finally {
      watch.restore();
    }
  });

  test('any other throw from the fork while drawing one file’s connectors: the same fallback, once', async () => {
    giveBoxes();
    const watch = watchErrors();
    const proto = sem.VirtualizedFileDiff.prototype as unknown as { drawSemanticConnectors: (this: { fileDiff?: { name?: string } }) => void };
    const draw = proto.drawSemanticConnectors;
    let thrown = 0;
    proto.drawSemanticConnectors = function (this: { fileDiff?: { name?: string } }) {
      if (this.fileDiff?.name?.includes('b-odd.ts') && (this.fileDiff as { semanticOperations?: unknown }).semanticOperations != null) {
        thrown++;
        throw new Error('unexpected fork failure');
      }
      return draw.call(this);
    };
    try {
      const paths = ['a-first.ts', 'b-odd.ts', 'c-last.ts'];
      const texts = Object.fromEntries(paths.map((path) => [path, { oldContent: OLD, newContent: NEW }]));
      await mount(paths.map(file), texts, clientFor(Object.fromEntries(paths.map((path) => [path, GOOD(path)]))));
      await waitFor(() => watch.warnings.length > 0 && chipOf('b-odd.ts') === 'off', 'the fallback', () => ({ chips: chips(), pageErrors: watch.pageErrors, thrown }));
      await act(async () => new Promise((done) => setTimeout(done, 150)));

      expect(thrown).toBeGreaterThan(0);
      expect(document.body.textContent).not.toContain("This part didn't load");
      expect([chipOf('a-first.ts'), chipOf('b-odd.ts'), chipOf('c-last.ts')]).toEqual(['semantic', 'off', 'semantic']);
      expect(semanticColumns()).toBe(2);
      expect(watch.warnings).toHaveLength(1);
      expect(watch.warnings[0]).toContain('b-odd.ts');
      expect(watch.warnings[0]).toContain('unexpected fork failure');
      expect(watch.pageErrors).toEqual([]);
    } finally {
      proto.drawSemanticConnectors = draw;
      watch.restore();
    }
  });

  test('the real engine on the made-up Kotlin file QA found the fork throwing on: the file is drawn and nothing throws', async () => {
    const { languageForPath, semanticDiffFile } = await import('@plannotator/sem-jiff');
    const { reviewSummary } = await import('@plannotator/sem-jiff/summary');
    const before = [
      'package harbor', '', 'data class Ship(val name: String, val draft: Double)', '',
      'class Harbor(private val depth: Double) {', '    fun canDock(ship: Ship): Boolean {', '        val margin = 0.5', '        return ship.draft + margin <= depth', '    }', '',
      '    fun dockable(ships: List<Ship>): List<Ship> {', '        return ships.filter { canDock(it) }', '    }', '}', '',
      'fun describeShip(ship: Ship): String {', '    val draft = String.format("%.1f", ship.draft)', '    val line = "${ship.name} draws $draft m"', '    return line', '}', '',
      'fun heaviest(ships: List<Ship>): Ship? {', '    var best: Ship? = null', '    for (s in ships) {', '        if (best == null || s.draft > best.draft) best = s', '    }', '    return best', '}', '',
    ].join('\n');
    const after = [
      'package harbor', '', 'data class Ship(val name: String, val draft: Double)', '',
      'fun heaviest(ships: List<Ship>): Ship? {', '    var best: Ship? = null', '    for (s in ships) {', '        if (best == null || s.draft > best.draft) best = s', '    }', '    return best', '}', '',
      'class Harbor(private val depth: Double) {', '    fun canDock(ship: Ship): Boolean {', '        val margin = 0.8', '        return ship.draft + margin <= depth', '    }', '',
      '    fun dockable(ships: List<Ship>): List<Ship> {', '        return ships.filter { canDock(it) }', '    }', '}', '',
      'fun shipLine(ship: Ship): String {', '    val draft = String.format("%.1f", ship.draft)', '    val line = "${ship.name} draws $draft m"', '    return line', '}', '',
      'fun lightest(ships: List<Ship>): Ship? {', '    return ships.minByOrNull { it.draft }', '}', '',
    ].join('\n');
    const path = 'harbor/Harbor.kt';
    const engine = await semanticDiffFile(languageForPath(path)!, before, after, path);
    const answer: SemDiffResult = { semanticOperations: engine.semanticOperations, semanticFolds: engine.semanticFolds, patch: engine.patch, summary: reviewSummary(engine.semanticOperations) };
    giveBoxes();
    const watch = watchErrors();
    try {
      const plainPatch = engine.patch.replace(/^(?!diff --git)/, `diff --git a/${path} b/${path}\n`);
      await mount([{ path, patch: plainPatch, additions: 0, deletions: 0, status: 'modified' }], { [path]: { oldContent: before, newContent: after } }, clientFor({ [path]: answer }));
      await waitFor(() => chipOf(path) != null && chipOf(path) !== 'working', 'the settled chip', () => ({ chips: chips(), pageErrors: watch.pageErrors }));
      await act(async () => new Promise((done) => setTimeout(done, 300)));

      expect(document.body.textContent).not.toContain("This part didn't load");
      expect(containers()[0]?.shadowRoot?.querySelectorAll('[data-line]').length ?? 0, 'the file is drawn').toBeGreaterThan(0);
      expect(watch.pageErrors).toEqual([]);
      expect(watch.warnings.length).toBeLessThanOrEqual(1);
    } finally {
      watch.restore();
    }
  });
});
