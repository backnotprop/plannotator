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
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '@plannotator/ui/config';
import type { CodeAnnotation } from '@plannotator/ui/types';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';
import { createSemanticChoices, semanticChoiceKey, type SemanticChoices } from '../semDiff/semanticChoices';

interface Drawn {
  cacheKey?: string;
  isPartial?: boolean;
  semanticOperations?: unknown[];
  semanticFolds?: unknown[];
}
let drawn: Drawn | null = null;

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
  FileDiff: function MockFileDiff({ fileDiff }: { fileDiff: Drawn }) {
    drawn = fileDiff;
    return null;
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

  async function mount(props: Partial<React.ComponentProps<typeof DiffViewer>>) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ oldContent: OLD, newContent: NEW }), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(view(props));
      await sleep(25);
    });
    // The whole texts are in: Pierre has the full (not partial) diff.
    expect(await waitUntil(() => drawn?.isPartial === false)).toBe(true);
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
});
