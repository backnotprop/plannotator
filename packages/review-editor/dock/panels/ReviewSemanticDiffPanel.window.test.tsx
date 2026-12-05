import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SemanticDiffChange, SemanticDiffOkResponse } from '@plannotator/shared/semantic-diff-types';
import { ReviewStateProvider, type ReviewState } from '../ReviewStateContext';
import { setSemanticDiffSource } from '../../semDiff/semanticDiffSource';
import { ReviewSemanticDiffPanel } from './ReviewSemanticDiffPanel';

const hasDom = typeof document !== 'undefined';
let host: HTMLDivElement | null = null;
let root: Root | null = null;
const originalObserver = globalThis.IntersectionObserver;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  setSemanticDiffSource(null);
  globalThis.IntersectionObserver = originalObserver;
});

const rows = (filePath: string, count: number): SemanticDiffChange[] =>
  Array.from({ length: count }, (_, index) => ({
    entityId: null,
    changeType: 'added',
    entityType: 'function',
    entityName: `decl${index}`,
    oldEntityName: null,
    filePath,
    oldFilePath: null,
    startLine: index + 1,
    endLine: index + 1,
    oldStartLine: null,
    oldEndLine: null,
    structuralChange: true,
  }));

const state = {
  semanticDiffAvailable: true,
  rawPatch: '',
  files: [],
  onSemanticDiffLoadError: () => false,
  onSemanticDiffLoadSuccess: () => {},
  openDiffFile: () => {},
  onLineSelection: () => {},
} as unknown as ReviewState;

test.skipIf(!hasDom)('the Semantic diff tab mounts a bounded number of rows across its files, and more when the end of the list scrolls into view', async () => {
  const watching: IntersectionObserverCallback[] = [];
  globalThis.IntersectionObserver = class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe() { watching.push(this.callback); }
    disconnect() { watching.splice(watching.indexOf(this.callback), 1); }
    unobserve() {}
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;
  const changes = [...rows('src/a.ts', 80), ...rows('src/b.ts', 5000), ...rows('src/c.ts', 10)];
  const data: SemanticDiffOkResponse = {
    status: 'ok',
    summary: { fileCount: 3, added: changes.length, modified: 0, deleted: 0, moved: 0, renamed: 0, reordered: 0, binary: 0, orphan: 0, total: changes.length },
    changes,
    binaryChanges: [],
  };
  setSemanticDiffSource(async () => data);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<ReviewStateProvider value={state}><ReviewSemanticDiffPanel /></ReviewStateProvider>);
  });
  const mounted = () => host!.querySelectorAll('.semantic-diff-row').length;
  expect(mounted()).toBe(100);
  // a.ts whole, b.ts in part, c.ts not yet.
  expect(host!.querySelectorAll('.semantic-diff-file')).toHaveLength(2);
  // The summary still counts every row.
  expect(host!.querySelector('.semantic-diff-summary')!.textContent).toContain(`${changes.length} added`);
  await act(async () => watching.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
  expect(mounted()).toBe(200);
});
