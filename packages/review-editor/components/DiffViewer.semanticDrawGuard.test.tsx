/**
 * A file's own tab whose semantic drawing throws in the vendored Pierre fork falls back to its
 * plain diff by itself, as All changes does (semDiff/guardSemanticDrawing.ts): no throw escapes,
 * one console warning, the chip outlined (a result not shown in the diff), and the shared
 * per-file choice (semDiff/semanticChoices.ts) is left alone.
 *
 * Real `@pierre/diffs-sem` (the fork code review draws with) inside the real DiffViewer, split
 * view, in happy-dom, and the real engine on made-up files.
 *
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';
import { createSemanticChoices, semanticChoiceKey, type SemanticChoices } from '../semDiff/semanticChoices';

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
mock.module('./ToolbarHost', () => ({
  ToolbarHost: React.forwardRef(function MockToolbarHost() {
    return null;
  }),
}));

const { DiffViewer } = await import('./DiffViewer');

afterAll(async () => {
  mock.module('@pierre/diffs', () => realPierreDiffs);
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
  await sem.disposeHighlighter();
});

/** The made-up Kotlin file QA found the fork throwing on (a function moved up, one renamed, one rewritten). */
const HARBOR_OLD = [
  'package harbor', '', 'data class Ship(val name: String, val draft: Double)', '',
  'class Harbor(private val depth: Double) {', '    fun canDock(ship: Ship): Boolean {', '        val margin = 0.5', '        return ship.draft + margin <= depth', '    }', '',
  '    fun dockable(ships: List<Ship>): List<Ship> {', '        return ships.filter { canDock(it) }', '    }', '}', '',
  'fun describeShip(ship: Ship): String {', '    val draft = String.format("%.1f", ship.draft)', '    val line = "${ship.name} draws $draft m"', '    return line', '}', '',
  'fun heaviest(ships: List<Ship>): Ship? {', '    var best: Ship? = null', '    for (s in ships) {', '        if (best == null || s.draft > best.draft) best = s', '    }', '    return best', '}', '',
].join('\n');
const HARBOR_NEW = [
  'package harbor', '', 'data class Ship(val name: String, val draft: Double)', '',
  'fun heaviest(ships: List<Ship>): Ship? {', '    var best: Ship? = null', '    for (s in ships) {', '        if (best == null || s.draft > best.draft) best = s', '    }', '    return best', '}', '',
  'class Harbor(private val depth: Double) {', '    fun canDock(ship: Ship): Boolean {', '        val margin = 0.8', '        return ship.draft + margin <= depth', '    }', '',
  '    fun dockable(ships: List<Ship>): List<Ship> {', '        return ships.filter { canDock(it) }', '    }', '}', '',
  'fun shipLine(ship: Ship): String {', '    val draft = String.format("%.1f", ship.draft)', '    val line = "${ship.name} draws $draft m"', '    return line', '}', '',
  'fun lightest(ships: List<Ship>): Ship? {', '    return ships.minByOrNull { it.draft }', '}', '',
].join('\n');

/** A function moved below another: drawn fine by the fork. */
const BUOYS_OLD = 'export function lightBuoy(id: string) {\n  return { id, lit: true };\n}\n\nexport function sinkBuoy(id: string) {\n  return { id, sunk: true };\n}\n';
const BUOYS_NEW = 'export function sinkBuoy(id: string) {\n  return { id, sunk: true };\n}\n\nexport function lightBuoy(id: string) {\n  return { id, lit: true };\n}\n';

/** The real engine's answer, and the review's patch for the file (the engine's own, with its git header). */
async function engineCase(path: string, before: string, after: string): Promise<{ answer: SemDiffResult; patch: string }> {
  const { languageForPath, semanticDiffFile } = await import('@plannotator/sem-jiff');
  const { reviewSummary } = await import('@plannotator/sem-jiff/summary');
  const engine = await semanticDiffFile(languageForPath(path)!, before, after, path);
  return {
    answer: { semanticOperations: engine.semanticOperations, semanticFolds: engine.semanticFolds, patch: engine.patch, summary: reviewSummary(engine.semanticOperations) },
    patch: engine.patch.startsWith('diff --git') ? engine.patch : `diff --git a/${path} b/${path}\n${engine.patch}`,
  };
}

function clientFor(path: string, answer: SemDiffResult): SemDiffClient {
  return {
    supports: (candidate) => candidate === path,
    diff: async () => answer,
    attempt: async () => ({ result: answer, failed: false }),
    dispose: () => {},
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let restoreRects: (() => void) | null = null;
const originalFetch = globalThis.fetch;

/** happy-dom lays nothing out: give every element a box so the fork measures the connectors. */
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

const container = () => host?.querySelector('diffs-container') as HTMLElement | null;
const chip = () => host?.querySelector('[data-semantic-note]')?.getAttribute('data-semantic-note') ?? null;
const drawsConnectors = () => container()?.shadowRoot?.querySelector('[data-semantic-connectors]') != null;
const drawnLines = () => container()?.shadowRoot?.querySelectorAll('[data-line]').length ?? 0;

async function mount(path: string, patch: string, texts: { old: string; new: string }, client: SemDiffClient, choices: SemanticChoices) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ oldContent: texts.old, newContent: texts.new }), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <DiffViewer
        patch={patch}
        filePath={path}
        status="modified"
        diffStyle="split"
        annotations={[]}
        selectedAnnotationId={null}
        scrollTargetAnnotation={null}
        pendingSelection={null}
        onLineSelection={() => {}}
        onAddAnnotation={() => {}}
        onAddFileComment={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        onDeleteAnnotation={() => {}}
        semDiffClient={client}
        semanticChoices={choices}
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

/** Every write to the shared choices, as All changes would see it. */
function recordChoices(choices: SemanticChoices) {
  const writes: [string, boolean][] = [];
  const stop = choices.subscribe((key, on) => writes.push([key, on]));
  return { writes, stop };
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  restoreRects?.();
  restoreRects = null;
  globalThis.fetch = originalFetch;
  document.body.innerHTML = '';
});

describe.if(hasDom)('a file\'s own tab whose semantic drawing throws is drawn plain, by itself', () => {
  test('the Kotlin file QA found the fork throwing on: no throw escapes, the tab draws it plain, chip off, one warning, the shared choice untouched', async () => {
    const path = 'harbor/Harbor.kt';
    const { answer, patch } = await engineCase(path, HARBOR_OLD, HARBOR_NEW);
    const choices = createSemanticChoices();
    const recorded = recordChoices(choices);
    giveBoxes();
    const watch = watchErrors();
    try {
      await mount(path, patch, { old: HARBOR_OLD, new: HARBOR_NEW }, clientFor(path, answer), choices);
      await waitFor(() => watch.warnings.length > 0 && chip() === 'off', 'the fallback', () => ({
        chip: chip(),
        warnings: watch.warnings,
        errors: watch.errors.map((e) => e.slice(0, 160)),
        pageErrors: watch.pageErrors.map((e) => e.slice(0, 160)),
      }));
      await act(async () => new Promise((done) => setTimeout(done, 200)));

      expect(watch.pageErrors).toEqual([]);
      expect(watch.errors.filter((e) => e.includes('not next to each other'))).toEqual([]);
      expect(watch.warnings).toHaveLength(1);
      expect(watch.warnings[0]).toContain(path);
      expect(watch.warnings[0]).toContain('not next to each other');
      expect(chip()).toBe('off');
      expect(drawsConnectors(), 'no connector column: the plain diff').toBe(false);
      expect(drawnLines(), 'the file is drawn').toBeGreaterThan(0);
      expect(choices.get(semanticChoiceKey(path, patch))).toBeUndefined();
      expect(recorded.writes).toEqual([]);
    } finally {
      recorded.stop();
      watch.restore();
    }
  });

  test('any other throw from the fork while drawing the tab\'s connectors: the same fallback, once, and the choice turned on in All changes does not draw it again', async () => {
    const path = 'src/buoys.ts';
    const { answer, patch } = await engineCase(path, BUOYS_OLD, BUOYS_NEW);
    type Drawing = { fileDiff?: { semanticOperations?: unknown } };
    const proto = sem.FileDiff.prototype as unknown as { drawSemanticConnectors: (this: Drawing) => void };
    const draw = proto.drawSemanticConnectors;
    let thrown = 0;
    proto.drawSemanticConnectors = function (this: Drawing) {
      if (this.fileDiff?.semanticOperations != null) {
        thrown++;
        throw new Error('unexpected fork failure');
      }
      return draw.call(this);
    };
    const choices = createSemanticChoices();
    giveBoxes();
    const watch = watchErrors();
    try {
      await mount(path, patch, { old: BUOYS_OLD, new: BUOYS_NEW }, clientFor(path, answer), choices);
      await waitFor(() => watch.warnings.length > 0 && chip() === 'off', 'the fallback', () => ({ chip: chip(), thrown, errors: watch.errors.map((e) => e.slice(0, 160)), pageErrors: watch.pageErrors }));
      await act(async () => new Promise((done) => setTimeout(done, 150)));

      expect(thrown).toBeGreaterThan(0);
      expect(watch.pageErrors).toEqual([]);
      expect(watch.errors.filter((e) => e.includes('unexpected fork failure'))).toEqual([]);
      expect(watch.warnings).toHaveLength(1);
      expect(watch.warnings[0]).toContain(path);
      expect(watch.warnings[0]).toContain('unexpected fork failure');
      expect(chip()).toBe('off');
      expect(drawsConnectors()).toBe(false);
      expect(drawnLines()).toBeGreaterThan(0);
      expect(choices.get(semanticChoiceKey(path, patch))).toBeUndefined();

      // All changes switches the file on (the shared choice): the tab does not try that drawing again.
      const before = thrown;
      await act(async () => choices.set(semanticChoiceKey(path, patch), true));
      await act(async () => new Promise((done) => setTimeout(done, 150)));
      expect(thrown).toBe(before);
      expect(chip()).toBe('off');
      expect(drawsConnectors()).toBe(false);
      expect(watch.warnings).toHaveLength(1);
      expect(watch.pageErrors).toEqual([]);
    } finally {
      proto.drawSemanticConnectors = draw;
      watch.restore();
    }
  });

  test('the same file with nothing thrown is drawn semantic in the tab (the cases above are about the throw)', async () => {
    const path = 'src/buoys.ts';
    const { answer, patch } = await engineCase(path, BUOYS_OLD, BUOYS_NEW);
    giveBoxes();
    const watch = watchErrors();
    try {
      await mount(path, patch, { old: BUOYS_OLD, new: BUOYS_NEW }, clientFor(path, answer), createSemanticChoices());
      await waitFor(() => chip() === 'semantic' && drawsConnectors(), 'the semantic drawing', () => ({ chip: chip(), warnings: watch.warnings }));
      expect(watch.warnings).toEqual([]);
      expect(watch.pageErrors).toEqual([]);
    } finally {
      watch.restore();
    }
  });
});
