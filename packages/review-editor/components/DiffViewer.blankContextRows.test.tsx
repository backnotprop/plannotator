/**
 * A CRLF patch whose blank context row lost its leading space (the row is
 * just "\r\n", as `review --patch-file` gets it from a patch an editor
 * trimmed) draws all five rows a side, numbered as in the file, with nothing
 * logged. Before, the renderer skipped that row: four rows a side, every
 * later line one too low, and `Invalid firstChar` in the console.
 *
 * Rendered with the REAL @pierre/diffs, since the rows and numbers are what
 * it draws. DOM-gated (DOM_TESTS=1) and run by .github/workflows/test.yml's
 * "Run diff-renderer DOM tests (isolated, real @pierre/diffs)" step.
 */
import { afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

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

mock.module('./ToolbarHost', () => ({
  ToolbarHost: React.forwardRef(function MockToolbarHost() {
    return null;
  }),
}));

const { DiffViewer } = await import('./DiffViewer');

const hasDom = typeof document !== 'undefined';

const PATCH = [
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
].join('\r\n');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every drawn code row as `type line`, in order, looking inside shadow roots. */
function drawnRows(container: HTMLElement): string[] {
  const rows: string[] = [];
  const visit = (node: ParentNode) => {
    for (const el of node.querySelectorAll('*')) {
      const type = el.getAttribute('data-line-type');
      const line = el.getAttribute('data-line');
      if (type && line != null) rows.push(`${type} ${line}`);
      const shadow = (el as HTMLElement).shadowRoot;
      if (shadow) visit(shadow);
    }
  };
  visit(container);
  return rows;
}

describe.if(hasDom)('DiffViewer: a CRLF patch with a bare blank context row (DOM, real Pierre)', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;
  const originalError = console.error;

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
    console.error = originalError;
  });

  test('draws five rows a side, numbered as in the file, and logs nothing', async () => {
    const errors: string[] = [];
    console.error = (...args: unknown[]) => void errors.push(args.map(String).join(' '));
    // A static patch has no file behind it.
    globalThis.fetch = (async () => new Response(JSON.stringify({ oldContent: null, newContent: null }), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <DiffViewer
          patch={PATCH}
          filePath="src/pier.ts"
          diffStyle="unified"
          annotations={[]}
          selectedAnnotationId={null}
          scrollTargetAnnotation={null}
          pendingSelection={null}
          isFocused
          onLineSelection={() => {}}
          onAddAnnotation={() => {}}
          onAddFileComment={() => {}}
          onEditAnnotation={() => {}}
          onSelectAnnotation={() => {}}
          onDeleteAnnotation={() => {}}
        />,
      );
    });
    for (let turn = 0; turn < 400 && !drawnRows(host).some((row) => row.startsWith('change-addition')); turn += 1) {
      await act(async () => {
        await sleep(25);
      });
    }
    // Unified: a context row carries its new line number; the change shows on line 3 of each side.
    expect(drawnRows(host)).toEqual(['context 1', 'context 2', 'change-deletion 3', 'change-addition 3', 'context 4', 'context 5']);
    expect(errors.filter((line) => /firstChar|invalid rawLine|line count mismatch/.test(line))).toEqual([]);
  });
});
