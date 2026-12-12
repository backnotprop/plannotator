/**
 * The all-files view (what `review --patch-file` opens on) hands its renderer
 * a CRLF file whose blank context row lost its leading space as five rows a
 * side, numbered as in the file. Before, the renderer skipped that row: four
 * rows a side and every later line one too low.
 *
 * CodeView is a stand-in that keeps the items it is given; each item's
 * `fileDiff` is the real parse of the patch.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act, useCallback, useImperativeHandle, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { FileDiffMetadata } from '@pierre/diffs';
import type { DiffFile } from '../types';

const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

let given: Array<{ fileDiff: FileDiffMetadata }> = [];

mock.module('../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module('../hooks/usePierreTheme', () => ({
  buildLineBgOverrides: () => '',
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: 'light', css: '' }),
}));

type Item = { id: string; type: 'diff'; fileDiff: FileDiffMetadata };
mock.module('@pierre/diffs/react', () => ({
  CodeView: React.forwardRef(function MockCodeView(props: { initialItems?: Item[]; className?: string; containerRef?: React.Ref<HTMLDivElement> }, ref: React.ForwardedRef<unknown>) {
    const itemsRef = useRef(new Map((props.initialItems ?? []).map((item) => [item.id, item])));
    given = [...itemsRef.current.values()];
    useImperativeHandle(ref, () => ({
      addItems: () => {},
      getItem: (id: string) => itemsRef.current.get(id),
      updateItem: () => true,
      updateItemId: () => true,
      scrollTo: () => {},
      setSelectedLines: () => {},
      getSelectedLines: () => null,
      clearSelectedLines: () => {},
      getInstance: () => ({
        getRenderedItems: () => [],
        getScrollTop: () => 0,
        getScrollHeight: () => 0,
        getHeight: () => 0,
        getTopForItem: () => 0,
        scrollTo: () => {},
      }),
    }));
    return <div ref={props.containerRef} className={props.className} />;
  }),
  EditProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useStableCallback: <T extends (...args: never[]) => unknown>(callback: T): T => {
    const callbackRef = useRef(callback);
    callbackRef.current = callback;
    return useCallback(((...args: Parameters<T>) => callbackRef.current(...args)) as T, []);
  },
}));

mock.module('./ToolbarHost', () => ({
  ToolbarHost: React.forwardRef(function MockToolbarHost(_props, ref) {
    useImperativeHandle(ref, () => ({ handleLineSelectionEnd: () => {}, openLineAnnotation: () => {}, handleTokenClick: () => {}, startEdit: () => {} }));
    return null;
  }),
}));

const { AllFilesCodeView } = await import('./AllFilesCodeView');

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;

const file: DiffFile = {
  path: 'src/pier.ts',
  patch: [
    'diff --git a/src/pier.ts b/src/pier.ts',
    'index 1111111..2222222 100644',
    '--- a/src/pier.ts',
    '+++ b/src/pier.ts',
    '@@ -1,5 +1,5 @@',
    ' export const PIER = "north";',
    '',
    '-export const DEPTH = 7;',
    '+export const DEPTH = 8;',
    ' export const LIGHTS = 4;',
    ' export const CRANES = 2;',
    '',
  ].join('\r\n'),
  additions: 1,
  deletions: 1,
  status: 'modified',
};

/** The parsed rows as `kind old/new`, in order (a change row names only its own side). */
function rowsOf(diff: FileDiffMetadata): string[] {
  const rows: string[] = [];
  for (const hunk of diff.hunks) {
    let oldLine = hunk.deletionStart;
    let newLine = hunk.additionStart;
    for (const part of hunk.hunkContent) {
      if (part.type === 'context') {
        for (let i = 0; i < part.lines; i += 1) rows.push(`context ${oldLine++}/${newLine++}`);
      } else {
        for (let i = 0; i < part.deletions; i += 1) rows.push(`del ${oldLine++}`);
        for (let i = 0; i < part.additions; i += 1) rows.push(`add ${newLine++}`);
      }
    }
  }
  return rows;
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  given = [];
});

afterAll(() => {
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
});

describe.if(hasDom)('all files: a CRLF patch with a bare blank context row', () => {
  test('the renderer is handed five rows a side, the change on line 3', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <AllFilesCodeView
          files={[file]}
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
          onContentHeightChange={() => {}}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(given).toHaveLength(1);
    expect(rowsOf(given[0]!.fileDiff)).toEqual(['context 1/1', 'context 2/2', 'del 3', 'add 3', 'context 4/4', 'context 5/5']);
  });
});
