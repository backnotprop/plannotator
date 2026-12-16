import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FileTree } from './FileTree';
import { markFirstCodePainted } from '../utils/firstCodePaint';
import type { DiffFile } from '../types';

markFirstCodePainted();

const hasDom = typeof document !== 'undefined';
let host: HTMLDivElement | null = null;
let root: Root | null = null;

const file = (path: string, status: DiffFile['status'] = 'modified'): DiffFile => ({
  path,
  patch: '@@ -1 +1 @@\n-old\n+new',
  additions: 1,
  deletions: 0,
  status,
});

// pkg/config is deleted while pkg/config/schema.ts is added: one path is both a
// file and a folder in the same change, so the tree keeps only the folder row.
const files: DiffFile[] = [
  file('pkg/config', 'deleted'),
  file('pkg/config/schema.ts', 'added'),
  file('pkg/other.ts'),
];

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mount(element: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(element));
  await settle();
  return host;
}

const shadow = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-changes-tree]')!.shadowRoot!;
const rowPaths = (el: HTMLElement) =>
  [...shadow(el).querySelectorAll<HTMLElement>('[data-type="item"]')].map((r) => r.dataset.itemPath!);

async function pressJ() {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
  });
  await settle();
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

describe.skipIf(!hasDom)('FileTree: a path that is both a file and a folder', () => {
  test('the same-path file keeps a row after the tree and j reaches it', async () => {
    const selected: number[] = [];
    const el = await mount(
      <FileTree
        files={files}
        activeFileIndex={2}
        onSelectFile={(index) => selected.push(index)}
        annotations={[]}
        stagedFiles={new Set()}
        viewedFiles={new Set()}
        enableKeyboardNav
      />,
    );

    const paths = rowPaths(el).map((p) => p.replace('\u2215', '/').replace('\u200b', ''));
    expect(paths).toContain('pkg/config/');
    expect(paths).toContain('pkg/config/schema.ts');
    // The deleted file is the loose row after the tree, not a second folder row.
    expect(paths[paths.length - 1]).toBe('pkg/config');
    expect(paths.indexOf('pkg/config')).toBeGreaterThan(paths.indexOf('pkg/config/schema.ts'));

    await pressJ();
    // Active is pkg/other.ts, the last tree row: the next row is the loose one.
    expect(selected).toEqual([0]);
  });
});
