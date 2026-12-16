/**
 * A file's own tab draws moves and renames as All changes does: the engine's result over both
 * whole texts, with the "Show in the diff" switch in the header's sem chip, one switch per file
 * shared with All changes (semDiff/semanticChoices.ts), and a result that lands after the person
 * started reading offered off instead of redrawn under them.
 *
 * The stand-in FileDiff below records the diff Pierre is handed; the parser and the whole-text
 * augmentation are the real ones. The engine is a stand-in client answering with what the real
 * engine says about this fixture (a function moved below another).
 *
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '@plannotator/ui/config';
import type { CodeAnnotation } from '@plannotator/ui/types';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';
import { createSemanticChoices, semanticChoiceKey, type SemanticChoices } from '../semDiff/semanticChoices';

type LineRange = { start: number; end: number };
interface Drawn {
  cacheKey?: string;
  isPartial?: boolean;
  semanticOperations?: { type: string; lines: { old: LineRange[]; new: LineRange[] } }[];
  semanticFolds?: { old: LineRange }[];
  hunks?: {
    unifiedLineStart: number;
    splitLineStart: number;
    deletionStart: number;
    additionStart: number;
    hunkContent: ({ type: 'context'; lines: number } | { type: 'change'; deletions: number; additions: number })[];
  }[];
}
let drawn: Drawn | null = null;

/**
 * The rows the stand-in paints, with the attributes the fork (vendor/pierre-diffs, sem.12) writes,
 * as read from the running review and its source (dist/layout/DiffLayout.js): one row per line with
 * its unified and split index (`data-line-index` "u,s"); in a semantic drawing a changed line takes
 * its operation's type (`change-moved`) and one that no operation covers (a blank line between moved
 * blocks) is drawn `context`; a closed moved block is ONE fold row with no line index, its old lines
 * in `data-semantic-fold-start/-end` and its rows in `data-row-range` "first,last": unified rows in
 * unified view, SPLIT rows in split view. `data-row` is its place on screen (ROW px each): in split
 * view a change's removed and added lines sit side by side, the fold taking one row of its side.
 */
function paintRows(fileDiff: Drawn, diffStyle: 'split' | 'unified' = 'split') {
  type Row = Record<string, string | number>;
  const rows: Row[] = [];
  const folds = new Map<number, Row>();
  const operations = fileDiff.semanticOperations ?? [];
  const split = diffStyle === 'split';
  const typed = (side: 'old' | 'new', line: number, plain: string) => {
    if (operations.length === 0) return plain;
    const op = operations.find((o) => o.lines[side].some((r) => line >= r.start && line <= r.end));
    return !op ? 'context' : op.type === 'moved' ? 'change-moved' : 'change-edited';
  };
  let visual = 0;
  for (const hunk of fileDiff.hunks ?? []) {
    let unified = hunk.unifiedLineStart;
    let splitRow = hunk.splitLineStart;
    let oldLine = hunk.deletionStart;
    let newLine = hunk.additionStart;
    for (const content of hunk.hunkContent) {
      if (content.type === 'context') {
        for (let i = 0; i < content.lines; i += 1, unified += 1, splitRow += 1, oldLine += 1, newLine += 1) {
          rows.push({ 'data-line-type': 'context', 'data-line-index': `${unified},${splitRow}`, 'data-row': visual++ });
        }
        continue;
      }
      const start = visual;
      let deletionRows = 0;
      for (let i = 0; i < content.deletions; i += 1, unified += 1, oldLine += 1) {
        const at = split ? splitRow + i : unified;
        const fold = fileDiff.semanticFolds?.find((f) => oldLine >= f.old.start && oldLine <= f.old.end);
        if (!fold) rows.push({ 'data-line-type': typed('old', oldLine, 'change-deletion'), 'data-line-index': `${unified},${splitRow + i}`, 'data-row': start + deletionRows++ });
        else if (!folds.has(fold.old.start)) {
          const row: Row = { 'data-semantic-fold': '', 'data-semantic-fold-start': fold.old.start, 'data-semantic-fold-end': fold.old.end, 'data-semantic-fold-toggle': fold.old.start, 'data-line-type': 'change-moved', 'data-row-range': `${at},${at}`, 'data-row': start + deletionRows++ };
          folds.set(fold.old.start, row);
          rows.push(row);
        } else folds.get(fold.old.start)!['data-row-range'] = `${String(folds.get(fold.old.start)!['data-row-range']).split(',')[0]},${at}`;
      }
      const additionsFrom = split ? start : start + deletionRows;
      for (let i = 0; i < content.additions; i += 1, unified += 1, newLine += 1) {
        rows.push({ 'data-line-type': typed('new', newLine, 'change-addition'), 'data-line-index': `${unified},${splitRow + i}`, 'data-row': additionsFrom + i });
      }
      visual = split ? start + Math.max(deletionRows, content.additions) : additionsFrom + content.additions;
      splitRow += Math.max(content.deletions, content.additions);
    }
  }
  return <div data-stand-in-rows>{rows.map((props, i) => <div key={i} {...props} />)}</div>;
}

const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

mock.module('../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module('../hooks/usePierreTheme', () => ({
  buildLineBgOverrides: () => '',
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: 'light', css: '' }),
}));

mock.module('@pierre/diffs/react', () => ({
  ...realPierreDiffsReact,
  FileDiff: function MockFileDiff({ fileDiff, options }: { fileDiff: Drawn; options?: { diffStyle?: 'split' | 'unified' } }) {
    drawn = fileDiff;
    return paintRows(fileDiff, options?.diffStyle);
  },
}));

mock.module('./ToolbarHost', () => ({
  ToolbarHost: React.forwardRef(function MockToolbarHost() {
    return null;
  }),
}));

const { DiffViewer } = await import('./DiffViewer');

const hasDom = typeof document !== 'undefined';

const OLD = 'export function lightBuoy(id: string) {\n  return { id, lit: true };\n}\n\nexport function sinkBuoy(id: string) {\n  return { id, sunk: true };\n}\n';
const NEW = 'export function sinkBuoy(id: string) {\n  return { id, sunk: true };\n}\n\nexport function lightBuoy(id: string) {\n  return { id, lit: true };\n}\n';
const PATH = 'src/buoys.ts';
const PATCH = [
  `diff --git a/${PATH} b/${PATH}`,
  'index 3919e2c..8d27a5f 100644',
  `--- a/${PATH}`,
  `+++ b/${PATH}`,
  '@@ -1,7 +1,7 @@',
  '-export function lightBuoy(id: string) {',
  '-  return { id, lit: true };',
  '-}',
  '-',
  ' export function sinkBuoy(id: string) {',
  '   return { id, sunk: true };',
  ' }',
  '+',
  '+export function lightBuoy(id: string) {',
  '+  return { id, lit: true };',
  '+}',
  '',
].join('\n');

// What the real engine (sem-jiff) answers for OLD -> NEW.
const MOVED: SemDiffResult = {
  semanticOperations: [{ type: 'moved', lines: { old: [{ start: 5, end: 7, spanIndex: 0 }], new: [{ start: 1, end: 3, spanIndex: 0 }] } }] as never,
  semanticFolds: [{ old: { start: 5, end: 7 }, operations: [0], counts: { moved: 3, edited: 0, removed: 0 } }] as never,
  patch: `diff --git a/${PATH} b/${PATH}\n--- a/${PATH}\n+++ b/${PATH}\n@@ -1,7 +1,7 @@\n+export function sinkBuoy(id: string) {\n+  return { id, sunk: true };\n+}\n+\n export function lightBuoy(id: string) {\n   return { id, lit: true };\n }\n-\n-export function sinkBuoy(id: string) {\n-  return { id, sunk: true };\n-}\n`,
  summary: { counts: { moved: 1 } } as never,
};

function fakeClient(answer: SemDiffResult | null = MOVED, gate?: Promise<void>) {
  const asked: string[] = [];
  const client: SemDiffClient = {
    supports: (path) => path.endsWith('.ts'),
    diff: async (path) => {
      asked.push(path);
      await gate;
      return answer;
    },
    attempt: async () => ({ result: answer, failed: false }),
    dispose: () => {},
  };
  return { client, asked };
}

const isSemantic = () => (drawn?.semanticOperations?.length ?? 0) > 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(predicate: () => boolean, turns = 200): Promise<boolean> {
  for (let i = 0; i < turns; i += 1) {
    if (predicate()) return true;
    await act(async () => {
      await sleep(10);
    });
  }
  return predicate();
}

describe.if(hasDom)('a file\'s own tab draws semantic changes (DOM)', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;

  function view(props: Partial<React.ComponentProps<typeof DiffViewer>>) {
    return (
      <DiffViewer
        patch={PATCH}
        filePath={PATH}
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
        {...props}
      />
    );
  }

  async function mount(props: Partial<React.ComponentProps<typeof DiffViewer>>, texts = { old: OLD, new: NEW }, diffShown = true) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ oldContent: texts.old, newContent: texts.new }), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(view(props));
      await sleep(25);
    });
    // The whole texts are in: Pierre has the full (not partial) diff.
    if (diffShown) expect(await waitUntil(() => drawn?.isPartial === false)).toBe(true);
  }

  const note = () => document.querySelector('[data-semantic-note]')?.getAttribute('data-semantic-note') ?? null;

  const theSwitch = () => document.querySelector<HTMLButtonElement>('[data-semantic-file-popover] [role="switch"]');
  /** Opens the chip's popover (the switch stays in it while it is open) and flips the switch. */
  async function flip() {
    if (!theSwitch()) await act(async () => document.querySelector<HTMLButtonElement>('button[data-semantic-note]')!.click());
    await act(async () => theSwitch()!.click());
  }

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    host?.remove();
    host = null;
    document.body.innerHTML = '';
    drawn = null;
    configStore.set('diffSemantic', true);
    globalThis.fetch = originalFetch;
  });

  afterAll(() => {
    mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
  });

  test('a result known as the tab opens is drawn at once: the moved block folded, its chip filled', async () => {
    const { client, asked } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices() });
    expect(await waitUntil(isSemantic)).toBe(true);
    expect(asked).toEqual([PATH]);
    expect(drawn?.semanticFolds).toHaveLength(1);
    expect(drawn?.cacheKey).toMatch(/^src\/buoys\.ts#semantic#[^#:]+#[^#:]+$/);
    expect(note()).toBe('semantic');
  });

  test('the chip\'s switch draws the file plain and back, and the choice is the one All changes reads', async () => {
    const choices = createSemanticChoices();
    const { client } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: choices });
    expect(await waitUntil(isSemantic)).toBe(true);

    await flip();
    expect(isSemantic()).toBe(false);
    expect(drawn?.isPartial).toBe(false);
    expect(note()).toBe('off');
    expect(choices.get(semanticChoiceKey(PATH, PATCH))).toBe(false);

    await flip();
    expect(isSemantic()).toBe(true);
    expect(choices.get(semanticChoiceKey(PATH, PATCH))).toBe(true);
  });

  test('a file switched off in All changes opens plain in its tab, and turning it on there draws it here', async () => {
    const choices: SemanticChoices = createSemanticChoices();
    choices.set(semanticChoiceKey(PATH, PATCH), false);
    const { client, asked } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: choices });
    expect(await waitUntil(() => note() === 'off')).toBe(true);
    expect(asked).toEqual([PATH]);
    expect(isSemantic()).toBe(false);

    await act(async () => choices.set(semanticChoiceKey(PATH, PATCH), true));
    expect(isSemantic()).toBe(true);
    expect(note()).toBe('semantic');
  });

  test('a result that lands after the person started reading is offered off, not drawn; the switch draws it', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { client } = fakeClient(MOVED, gate);
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices() });
    expect(note()).toBe('working');
    document.dispatchEvent(new Event('wheel'));
    await act(async () => {
      release();
      await sleep(25);
    });
    expect(await waitUntil(() => note() === 'off')).toBe(true);
    expect(isSemantic()).toBe(false);

    await flip();
    expect(isSemantic()).toBe(true);
  });

  test('a moved block holding a comment on its old lines draws open', async () => {
    const comment: CodeAnnotation = {
      id: 'c1', type: 'comment', scope: 'line', filePath: PATH, lineStart: 6, lineEnd: 6, side: 'old', text: 'Bob Tully: why move it?', createdAt: 1,
    };
    const { client } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices(), annotations: [comment] });
    expect(await waitUntil(isSemantic)).toBe(true);
    expect(drawn?.semanticFolds ?? []).toHaveLength(0);
    // Its own key, so Pierre never reuses the folded drawing for the open one.
    expect(drawn?.cacheKey).toMatch(/^src\/buoys\.ts#semantic#[^#]+#[^#]+:open5$/);
  });

  test('a moved block holding an AI question on its old lines draws open', async () => {
    const ai = { question: { id: 'q1', lineStart: 6, lineEnd: 6, side: 'old', prompt: 'Charlie Dunn asks: still sunk?' }, response: { text: 'yes' } };
    const { client } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices(), aiMessages: [ai] as never });
    expect(await waitUntil(isSemantic)).toBe(true);
    expect(drawn?.semanticFolds ?? []).toHaveLength(0);
  });

  test('a moved block holding the selection on its old lines draws open', async () => {
    const { client } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices(), pendingSelection: { start: 5, end: 6, side: 'deletions' } as never });
    expect(await waitUntil(isSemantic)).toBe(true);
    expect(drawn?.semanticFolds ?? []).toHaveLength(0);
  });

  test('focus in a comment box counts as reading: a result landing then is offered off', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { client } = fakeClient(MOVED, gate);
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices() });
    const box = document.createElement('textarea');
    document.body.appendChild(box);
    box.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
    await act(async () => {
      release();
      await sleep(25);
    });
    expect(await waitUntil(() => note() === 'off')).toBe(true);
    expect(isSemantic()).toBe(false);
  });

  test('a choice belongs to one diff of the file: when its patch changes, the file is drawn again by the rule', async () => {
    const choices = createSemanticChoices();
    const { client, asked } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: choices });
    expect(await waitUntil(isSemantic)).toBe(true);
    await flip();
    expect(note()).toBe('off');
    const changed = PATCH.replace('index 3919e2c..8d27a5f', 'index 3919e2c..8d27a5e');
    await act(async () => root!.render(view({ semDiffClient: client, semanticChoices: choices, patch: changed })));
    expect(await waitUntil(() => asked.length === 2 && isSemantic())).toBe(true);
    expect(note()).toBe('semantic');
    expect(choices.get(semanticChoiceKey(PATH, changed))).toBeUndefined();
  });

  test('Current or Original shown: the engine is not asked; back on Diff it is, and the answer is drawn', async () => {
    const choices = createSemanticChoices();
    const { client, asked } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: choices, bodyOverride: <div>Current text</div> }, { old: OLD, new: NEW }, false);
    await act(async () => {
      await sleep(100);
    });
    expect(drawn).toBeNull();
    expect(asked).toEqual([]);
    // Reading the whole file before coming back does not count against the diff drawn on return.
    document.dispatchEvent(new Event('wheel'));
    await act(async () => root!.render(view({ semDiffClient: client, semanticChoices: choices })));
    expect(await waitUntil(isSemantic)).toBe(true);
    expect(asked).toEqual([PATH]);
    expect(note()).toBe('semantic');
  });

  test('"Show moved & renamed code" switched off and on while Current shows: back on Diff the tab follows the setting, once', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { client } = fakeClient(MOVED, gate);
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices() });
    document.dispatchEvent(new Event('wheel'));
    await act(async () => {
      release();
      await sleep(25);
    });
    // Landed after the person started reading: offered off.
    expect(await waitUntil(() => note() === 'off')).toBe(true);
    await act(async () => root!.render(view({ semDiffClient: client, semanticChoices: createSemanticChoices(), bodyOverride: <div>Current text</div> })));
    // The setting off and on again, as App does it: a new set of choices with each switch.
    await act(async () => configStore.set('diffSemantic', false));
    await act(async () => configStore.set('diffSemantic', true));
    const choices = createSemanticChoices();
    await act(async () => root!.render(view({ semDiffClient: client, semanticChoices: choices })));
    expect(await waitUntil(isSemantic)).toBe(true);
    expect(note()).toBe('semantic');
    // That switch was answered: a later answer, landing after the person started reading, is offered off.
    let releaseLater = () => {};
    const later = fakeClient(MOVED, new Promise<void>((resolve) => { releaseLater = resolve; }));
    const changed = PATCH.replace('index 3919e2c..8d27a5f', 'index 3919e2c..8d27a5e');
    await act(async () => root!.render(view({ semDiffClient: later.client, semanticChoices: choices, patch: changed })));
    expect(await waitUntil(() => later.asked.length === 1)).toBe(true);
    document.dispatchEvent(new Event('wheel'));
    await act(async () => {
      releaseLater();
      await sleep(25);
    });
    expect(await waitUntil(() => note() === 'off')).toBe(true);
    expect(isSemantic()).toBe(false);
  });

  test('switched on with the tab open and the engine finds nothing: a later answer after reading is offered off', async () => {
    configStore.set('diffSemantic', false);
    const first = fakeClient(null);
    const choices = createSemanticChoices();
    await mount({ semDiffClient: first.client, semanticChoices: choices });
    await act(async () => configStore.set('diffSemantic', true));
    expect(await waitUntil(() => first.asked.length === 1)).toBe(true);
    await act(async () => {
      await sleep(25);
    });
    expect(note()).toBeNull();
    document.dispatchEvent(new Event('wheel'));
    const second = fakeClient();
    await act(async () => root!.render(view({ semDiffClient: second.client, semanticChoices: choices })));
    expect(await waitUntil(() => note() === 'off')).toBe(true);
    expect(isSemantic()).toBe(false);
  });

  test('"Show moved & renamed code" off: the engine is not asked and the tab is plain, with no switch', async () => {
    configStore.set('diffSemantic', false);
    const { client, asked } = fakeClient();
    await mount({ semDiffClient: client, semanticChoices: createSemanticChoices() });
    await act(async () => {
      await sleep(50);
    });
    expect(asked).toEqual([]);
    expect(isSemantic()).toBe(false);
    expect(document.querySelector('[data-semantic-switch], [data-semantic-file-badge]')).toBeNull();
  });

  test('an added file, a file the engine does not read, or no engine: plain, the engine not asked', async () => {
    for (const props of [{ status: 'added' as const }, { filePath: 'notes.txt' }, { semDiffClient: null }]) {
      const { client, asked } = fakeClient();
      await mount({ semDiffClient: client, semanticChoices: createSemanticChoices(), ...props });
      await act(async () => {
        await sleep(50);
      });
      expect(asked).toEqual([]);
      expect(isSemantic()).toBe(false);
      await act(async () => root!.unmount());
      root = null;
      drawn = null;
    }
  });

  // happy-dom has no layout: each painted row sits at its `data-row` (ROW px a row), every other
  // box is the VIEW px tall viewport, and the scroll position is held here.
  describe('with rows placed on screen', () => {
    const ROW = 30;
    const VIEW = 200;
    let scrollTop = 0;
    let scrollHeight = 17 * ROW;
    // When set, the scroll length is the painted rows' plus any bottom padding in the page, as a browser's would be.
    let lengthFromRows = false;
    // Read in beforeEach: this body also runs in the unit lane, where the suite is skipped and there is no HTMLElement.
    let saved!: { rect: typeof HTMLElement.prototype.getBoundingClientRect; scrollTo: typeof HTMLElement.prototype.scrollTo };
    const paddingOf = (el: Element | null) => Number.parseFloat((el as HTMLElement | null)?.style.paddingBottom ?? '') || 0;
    const allPadding = () => [...document.querySelectorAll('*')].reduce((sum, el) => sum + paddingOf(el), 0);
    const paintedLength = () => [...document.querySelectorAll('[data-stand-in-rows] > [data-row]')].reduce((most, row) => Math.max(most, Number(row.getAttribute('data-row')) + 1), 0) * ROW;

    beforeEach(() => {
      scrollTop = 0;
      scrollHeight = 17 * ROW;
      lengthFromRows = false;
      saved = { rect: HTMLElement.prototype.getBoundingClientRect, scrollTo: HTMLElement.prototype.scrollTo };
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        const at = this.getAttribute('data-row');
        const top = at == null ? 0 : Number(at) * ROW - scrollTop;
        const height = at == null ? VIEW : ROW;
        return { top, bottom: top + height, height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON() {} } as DOMRect;
      };
      HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number) {
        if (typeof options === 'object' && typeof options?.top === 'number') scrollTop = options.top;
      } as typeof HTMLElement.prototype.scrollTo;
      Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true, get: () => scrollTop, set: () => {} });
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => (lengthFromRows ? paintedLength() + allPadding() : scrollHeight) });
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEW });
    });

    afterEach(() => {
      HTMLElement.prototype.getBoundingClientRect = saved.rect;
      HTMLElement.prototype.scrollTo = saved.scrollTo;
      delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    });

    // dropAnchor moved from the top to the end, the header comment and hoistSail edited: four
    // changes, the second a run of removed lines that starts inside the closed moved block. The
    // other three start on a line no operation covers, which the fork draws as `context`.
    const TOOLS = 'src/tools.ts';
    const TOOLS_OLD = '// harbor tools, v1\n\nexport function dropAnchor(depth: number) {\n  return depth * 3;\n}\n\nexport function chainLength(depth: number) {\n  return depth * 2;\n}\n\nexport function hoistSail(knots: number) {\n  return knots > 20;\n}\n';
    const TOOLS_NEW = '// harbor tools, v2\n\nexport function chainLength(depth: number) {\n  return depth * 2;\n}\n\nexport function hoistSail(knots: number) {\n  return knots > 25;\n}\n\nexport function dropAnchor(depth: number) {\n  return depth * 3;\n}\n';
    const TOOLS_PATCH = [
      `diff --git a/${TOOLS} b/${TOOLS}`,
      'index 062abea..a3dc024 100644',
      `--- a/${TOOLS}`,
      `+++ b/${TOOLS}`,
      '@@ -1,13 +1,13 @@',
      '-// harbor tools, v1',
      '-',
      '-export function dropAnchor(depth: number) {',
      '-  return depth * 3;',
      '-}',
      '+// harbor tools, v2',
      ' ',
      ' export function chainLength(depth: number) {',
      '   return depth * 2;',
      ' }',
      ' ',
      ' export function hoistSail(knots: number) {',
      '-  return knots > 20;',
      '+  return knots > 25;',
      '+}',
      '+',
      '+export function dropAnchor(depth: number) {',
      '+  return depth * 3;',
      ' }',
      '',
    ].join('\n');
    const TOOLS_MOVED: SemDiffResult = {
      semanticOperations: [{ type: 'moved', lines: { old: [{ start: 3, end: 5, spanIndex: 0 }], new: [{ start: 11, end: 13, spanIndex: 0 }] } }] as never,
      semanticFolds: [{ old: { start: 3, end: 5 }, operations: [0], counts: { moved: 3, edited: 0, removed: 0 } }] as never,
      patch: `diff --git a/${TOOLS} b/${TOOLS}\n--- a/${TOOLS}\n+++ b/${TOOLS}\n@@ -1,13 +1,13 @@\n-// harbor tools, v1\n+// harbor tools, v2\n \n-export function dropAnchor(depth: number) {\n-  return depth * 3;\n-}\n-\n export function chainLength(depth: number) {\n   return depth * 2;\n }\n \n export function hoistSail(knots: number) {\n-  return knots > 20;\n+  return knots > 25;\n }\n+\n+export function dropAnchor(depth: number) {\n+  return depth * 3;\n+}\n`,
      summary: { counts: { moved: 1 } } as never,
    };
    // Where each change's row (or the fold row standing for it) is painted, centred in the view.
    const centred = (row: number) => Math.max(0, row * ROW - VIEW / 2 + ROW / 2);
    const press = async (shift = false) => {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: shift ? 'N' : 'n', shiftKey: shift, bubbles: true }));
      });
    };

    test('N and Shift+N walk every change, the closed moved block included, and never stop on it', async () => {
      const { client } = fakeClient(TOOLS_MOVED);
      await mount({ patch: TOOLS_PATCH, filePath: TOOLS, diffStyle: 'unified', changeNavigation: true, semDiffClient: client, semanticChoices: createSemanticChoices() }, { old: TOOLS_OLD, new: TOOLS_NEW });
      expect(await waitUntil(isSemantic)).toBe(true);
      expect(document.querySelectorAll('[data-semantic-fold]')).toHaveLength(1);
      expect(document.querySelector('[data-line-index^="0,"]')?.getAttribute('data-line-type')).toBe('context');
      // The rows: header -/+ (0, 1), blank, the fold (3), a removed blank, five context, hoistSail -/+ (10, 11), }, then dropAnchor added (13..16).
      const stops: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        await press();
        stops.push(scrollTop);
      }
      expect(stops).toEqual([centred(0), centred(3), centred(10), centred(13)]);
      const back: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        await press(true);
        back.push(scrollTop);
      }
      expect(back).toEqual([centred(10), centred(3), centred(0)]);
    });

    // The same tools with three edited header lines above the moved block: in split view the rows above
    // it pair up, so its split rows (its `data-row-range` there) fall behind its unified ones.
    const DRIFT = 'src/rigging.ts';
    const DRIFT_OLD = '// harbor tools, v1\n// owner: Ada Novak\n// port: north\n\nexport function dropAnchor(depth: number) {\n  return depth * 3;\n}\n\nexport function chainLength(depth: number) {\n  return depth * 2;\n}\n\nexport function hoistSail(knots: number) {\n  return knots > 20;\n}\n';
    const DRIFT_NEW = '// harbor tools, v2\n// owner: Bob Tully\n// port: south\n\nexport function chainLength(depth: number) {\n  return depth * 2;\n}\n\nexport function hoistSail(knots: number) {\n  return knots > 25;\n}\n\nexport function dropAnchor(depth: number) {\n  return depth * 3;\n}\n';
    const DRIFT_HUNK = '@@ -1,15 +1,15 @@\n-// harbor tools, v1\n-// owner: Ada Novak\n-// port: north\n+// harbor tools, v2\n+// owner: Bob Tully\n+// port: south\n \n-export function dropAnchor(depth: number) {\n-  return depth * 3;\n-}\n-\n export function chainLength(depth: number) {\n   return depth * 2;\n }\n \n export function hoistSail(knots: number) {\n-  return knots > 20;\n+  return knots > 25;\n }\n+\n+export function dropAnchor(depth: number) {\n+  return depth * 3;\n+}\n';
    const DRIFT_PATCH = `diff --git a/${DRIFT} b/${DRIFT}\nindex 51c2e0a..9b1d7f3 100644\n--- a/${DRIFT}\n+++ b/${DRIFT}\n${DRIFT_HUNK}`;
    const DRIFT_MOVED: SemDiffResult = {
      semanticOperations: [{ type: 'moved', lines: { old: [{ start: 5, end: 7, spanIndex: 0 }], new: [{ start: 13, end: 15, spanIndex: 0 }] } }] as never,
      semanticFolds: [{ old: { start: 5, end: 7 }, operations: [0], counts: { moved: 3, edited: 0, removed: 0 } }] as never,
      patch: `diff --git a/${DRIFT} b/${DRIFT}\n--- a/${DRIFT}\n+++ b/${DRIFT}\n${DRIFT_HUNK}`,
      summary: { counts: { moved: 1 } } as never,
    };
    // Where each change lands on screen: the header's removed lines, the fold, hoistSail's line, dropAnchor added.
    const DRIFT_STOPS = {
      // Removed and added side by side: header 0..2, blank 3, the fold 4, a removed blank 5, five context, hoistSail 11, } 12, added 13..16.
      split: { stops: [0, 4, 11, 13], rows: 17 },
      // Header removed 0..2 and added 3..5, blank 6, the fold 7, a removed blank 8, five context, hoistSail -/+ 14, 15, } 16, added 17..20.
      unified: { stops: [0, 7, 14, 17], rows: 21 },
    } as const;

    for (const layout of ['split', 'unified'] as const) {
      test(`with edited lines above the closed moved block, N and Shift+N land on it in ${layout} view`, async () => {
        const { stops: want, rows } = DRIFT_STOPS[layout];
        scrollHeight = rows * ROW;
        const { client } = fakeClient(DRIFT_MOVED);
        await mount({ patch: DRIFT_PATCH, filePath: DRIFT, diffStyle: layout, changeNavigation: true, semDiffClient: client, semanticChoices: createSemanticChoices() }, { old: DRIFT_OLD, new: DRIFT_NEW });
        expect(await waitUntil(isSemantic)).toBe(true);
        const fold = document.querySelector('[data-semantic-fold]')!;
        expect(Number(fold.getAttribute('data-row'))).toBe(want[1]);
        // The trap: in split view the fold's row range is split rows, behind the unified row its change starts on (7).
        expect(fold.getAttribute('data-row-range')).toBe(layout === 'split' ? '4,6' : '7,9');
        const stops: number[] = [];
        for (let i = 0; i < 4; i += 1) {
          await press();
          stops.push(scrollTop);
        }
        expect(stops).toEqual(want.map(centred));
        const back: number[] = [];
        for (let i = 0; i < 3; i += 1) {
          await press(true);
          back.push(scrollTop);
        }
        expect(back).toEqual([want[2], want[1], want[0]].map(centred));
      });
    }

    // The plain drawing of buoys.ts is 11 rows, the semantic one 9 (the moved block folded to one row).
    const FILE_COMMENT: CodeAnnotation = {
      id: 'f1', type: 'comment', scope: 'file', filePath: PATH, lineStart: 0, lineEnd: 0, side: 'new', text: 'Charlie Dunn: why move the buoys?', createdAt: 1,
    };
    const content = () => document.querySelector<HTMLElement>('[data-diff-content]')!;
    const banner = () => content().previousElementSibling as HTMLElement | null;
    // Which elements carry a bottom padding (the popover's focus guards carry a 0px one of their own).
    const padded = () => [...document.querySelectorAll<HTMLElement>('*')].filter((el) => paddingOf(el) > 0);
    const scrollTheTab = async (top: number) => {
      scrollTop = top;
      await act(async () => content().parentElement!.dispatchEvent(new Event('scroll')));
    };
    /** Drawn plain at the top, scrolled to the end, then switched on: the drawing comes out shorter, so the length is held. */
    async function holdAtTheEnd(annotations: CodeAnnotation[] = []) {
      lengthFromRows = true;
      const { client } = fakeClient();
      await mount({ semDiffClient: client, semanticChoices: createSemanticChoices(), annotations });
      expect(await waitUntil(isSemantic)).toBe(true);
      await flip();
      expect(isSemantic()).toBe(false);
      expect(padded()).toEqual([]);
      scrollTop = 11 * ROW - VIEW;
      await flip();
      expect(isSemantic()).toBe(true);
      // Held, then trimmed once the height settles to what keeps the place reachable: 2 rows.
      expect(await waitUntil(() => paddingOf(content()) === 2 * ROW)).toBe(true);
      expect(padded()).toEqual([content()]);
    }

    test('the switch flipped at the end of the file keeps the place: the diff is padded while it redraws, and let go after a scroll up', async () => {
      await holdAtTheEnd();
      await scrollTheTab(0);
      expect(padded()).toEqual([]);
    });

    test('with a file comment above the diff, the hold pads the diff itself, never the comment, and lets go of it', async () => {
      await holdAtTheEnd([FILE_COMMENT]);
      expect(banner()?.textContent).toContain('why move the buoys?');
      expect(paddingOf(banner())).toBe(0);
      await scrollTheTab(0);
      expect(padded()).toEqual([]);
    });

    test('a hold is let go when the tab moves to another file', async () => {
      await holdAtTheEnd([FILE_COMMENT]);
      const other = 'src/anchors.ts';
      await act(async () => root!.render(view({ semDiffClient: fakeClient().client, semanticChoices: createSemanticChoices(), filePath: other, patch: PATCH.replaceAll(PATH, other) })));
      expect(padded()).toEqual([]);
    });

    test('a file comment added while the length is held leaves no padding behind on the next flip', async () => {
      await holdAtTheEnd();
      const choices = createSemanticChoices();
      await act(async () => root!.render(view({ semDiffClient: fakeClient().client, semanticChoices: choices, annotations: [FILE_COMMENT] })));
      expect(banner()?.textContent).toContain('why move the buoys?');
      // Flipped again while the hold is live: it carries on on the diff, and settles to nothing as the file comes out longer.
      await flip();
      expect(isSemantic()).toBe(false);
      expect(paddingOf(banner())).toBe(0);
      expect(await waitUntil(() => padded().length === 0)).toBe(true);
    });
  });
});
