/**
 * What regresses: with a search match active, the reader moves on from it, and the view throws them back to the match
 * without the match changing: when the view becomes active again (in a guide, the pointer entering the file's card,
 * as it does after a Whole file toggle from the gear) or when Whole file is toggled. A match is scrolled to only when it
 * becomes the active one (a new search, Enter / Shift+Enter), here or once a hidden view is shown.
 *
 * CodeView is a stand-in that records every jump asked of it.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act, useCallback, useImperativeHandle, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiffFile } from '../types';
import type { ReviewSearchMatch } from '../utils/reviewSearch';

const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

/** Every jump asked of CodeView: `line:<id>:<line>` or `item:<id>`. */
let jumps: string[] = [];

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
  CodeView: React.forwardRef(function MockCodeView(
    props: { initialItems?: Array<{ id: string }>; className?: string; containerRef?: React.Ref<HTMLDivElement> },
    ref: React.ForwardedRef<unknown>,
  ) {
    const itemsRef = useRef(new Map((props.initialItems ?? []).map((item) => [item.id, item])));
    useImperativeHandle(ref, () => ({
      addItems: () => {},
      getItem: (id: string) => itemsRef.current.get(id),
      updateItem: (item: { id: string }) => {
        itemsRef.current.set(item.id, item);
        return true;
      },
      updateItemId: () => true,
      scrollTo: (target: { type: string; id: string; lineNumber?: number }) => {
        jumps.push(target.type === 'line' ? `line:${target.id}:${target.lineNumber}` : `${target.type}:${target.id}`);
      },
      setSelectedLines: () => {},
      getSelectedLines: () => null,
      clearSelectedLines: () => {},
      getInstance: () => ({
        getRenderedItems: () => [],
        getScrollTop: () => 0,
        getScrollHeight: () => 0,
        getScrollAnchor: () => undefined,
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

function makeFile(path: string): DiffFile {
  return {
    path,
    patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new`,
    additions: 1,
    deletions: 1,
    status: 'modified',
  };
}
const files = [makeFile('src/a.ts'), makeFile('src/b.ts')];
const match = (id: string, filePath: string, lineNumber: number): ReviewSearchMatch => ({
  id,
  filePath,
  side: 'addition',
  lineNumber,
  text: 'new',
  matchStart: 0,
  matchEnd: 3,
  snippet: 'new',
});

let root: Root | null = null;
let host: HTMLElement | null = null;

type Props = Partial<React.ComponentProps<typeof AllFilesCodeView>>;
async function render(props: Props) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(
      <AllFilesCodeView
        files={files}
        diffStyle="unified"
        annotations={[]}
        selectedAnnotationId={null}
        scrollTargetAnnotation={null}
        pendingSelection={null}
        onLineSelection={() => {}}
        onAddAnnotationForFile={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        onDeleteAnnotation={() => {}}
        {...props}
      />,
    );
    // The jump waits one frame.
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  jumps = [];
});

afterAll(() => {
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
});

describe.if(hasDom)('a search match is scrolled to once, when it becomes the active one', () => {
  test('the view becoming active again, or Whole file turning on or off, does not jump back to the match', async () => {
    const m = match('m1', 'src/b.ts', 40);
    await render({ isActive: true, expandUnchanged: false, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    expect(jumps).toEqual(['line:src/b.ts:40']);

    // The pointer leaves for another file's card and comes back.
    await render({ isActive: false, expandUnchanged: false, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    await render({ isActive: true, expandUnchanged: false, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    // Whole file on, then off, with the view going inactive and active around it (the gear, then the diff).
    await render({ isActive: false, expandUnchanged: true, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    await render({ isActive: true, expandUnchanged: true, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    await render({ isActive: true, expandUnchanged: false, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    expect(jumps).toEqual(['line:src/b.ts:40']);
  });

  test('stepping to another match scrolls there, and stepping back through another file scrolls back', async () => {
    const m1 = match('m1', 'src/b.ts', 40);
    const m2 = match('m2', 'src/b.ts', 90);
    const elsewhere = match('m3', 'src/c.ts', 5);
    await render({ isActive: true, activeSearchMatch: m1, activeSearchMatchId: 'm1' });
    await render({ isActive: true, activeSearchMatch: m2, activeSearchMatchId: 'm2' });
    // The next match is in a file this view does not hold (the guide focuses that file's card).
    await render({ isActive: false, activeSearchMatch: elsewhere, activeSearchMatchId: 'm3' });
    await render({ isActive: true, activeSearchMatch: m1, activeSearchMatchId: 'm1' });
    expect(jumps).toEqual(['line:src/b.ts:40', 'line:src/b.ts:90', 'line:src/b.ts:40']);
  });

  test('a match that becomes active while the view is hidden is scrolled to once the view is shown', async () => {
    const m = match('m1', 'src/a.ts', 7);
    await render({ isActive: false, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    expect(jumps).toEqual([]);
    await render({ isActive: true, activeSearchMatch: m, activeSearchMatchId: 'm1' });
    expect(jumps).toEqual(['line:src/a.ts:7']);
  });
});
