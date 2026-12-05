import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FileTree } from './FileTree';
import { markFirstCodePainted } from '../utils/firstCodePaint';
import type { DiffFile } from '../types';
import { key, searchInput, typeInSearch } from './treeKeys.testing';
import { expectFocusOn } from '../../../tests/helpers/focus';

markFirstCodePainted();

const hasDom = typeof document !== 'undefined';
let host: HTMLDivElement | null = null;
let root: Root | null = null;

const file = (path: string): DiffFile => ({ path, patch: '@@ -1 +1 @@\n-old\n+new', additions: 1, deletions: 0, status: 'modified' });

// fern-api: a folder with a nested folder, a sibling folder and a root file.
const files: DiffFile[] = [
  file('src/routes/users.ts'),
  file('src/routes/orders.ts'),
  file('src/routes/auth/session.ts'),
  file('src/db/pool.ts'),
  file('README.md'),
];

type TreeProps = Partial<React.ComponentProps<typeof FileTree>>;

/** The review's own wiring: one viewed set, changed by the folder menu as App's handler changes it. */
function Review({ initial = [], ...props }: TreeProps & { initial?: string[] }) {
  const [viewed, setViewed] = useState(() => new Set(initial));
  return (
    <FileTree
      files={files}
      activeFileIndex={4}
      onSelectFile={() => {}}
      annotations={[]}
      stagedFiles={new Set()}
      repoRoot="/work/fern-api"
      viewedFiles={viewed}
      onSetFilesViewed={(paths, mark) =>
        setViewed((prev) => {
          const next = new Set(prev);
          for (const path of paths) (mark ? next.add(path) : next.delete(path));
          return next;
        })
      }
      {...props}
    />
  );
}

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
const rowEls = (el: HTMLElement) => [...shadow(el).querySelectorAll<HTMLElement>('[data-type="item"]')];
const rowPaths = (el: HTMLElement) => rowEls(el).map((r) => r.dataset.itemPath!);
const row = (el: HTMLElement, path: string) => rowEls(el).find((r) => r.dataset.itemPath === path)!;
const muted = (el: HTMLElement) => rowEls(el).filter((r) => r.dataset.itemMuted === 'true').map((r) => r.dataset.itemPath);
const trail = (el: HTMLElement, path: string) =>
  [...row(el, path).querySelectorAll('[data-item-section="trail"] > span')].map((cell) => cell.textContent);
const menuItems = () => [...document.querySelectorAll<HTMLElement>('.review-tree-menu [role="menuitem"]')];
const menuText = () => menuItems().map((item) => item.textContent);

async function rightClick(el: HTMLElement, path: string) {
  await act(async () => row(el, path).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, button: 2, clientX: 10, clientY: 10 })));
  await settle();
}

async function choose(label: string) {
  const item = menuItems().find((i) => i.textContent === label);
  expect(item).toBeDefined();
  await act(async () => item!.click());
  await settle();
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

describe.skipIf(!hasDom)('Changes tree: a folder marks its files viewed from its right-click menu', () => {
  test('a folder offers to mark the files under it not yet viewed, nested folders included, above Copy path', async () => {
    const el = await mount(<Review initial={['src/routes/users.ts']} />);
    const routes = rowPaths(el).find((p) => p.endsWith('routes/'))!;
    await rightClick(el, routes);
    expect(menuText()).toEqual(['Mark 2 files viewed', 'Copy path', 'Copy full path']);
    await choose('Mark 2 files viewed');
    expect(menuItems()).toHaveLength(0);
    const dimmed = muted(el).map((p) => p!.split('/').pop());
    expect(dimmed.sort()).toEqual(['orders.ts', 'session.ts', 'users.ts']);
    expect(muted(el).some((p) => p!.endsWith('pool.ts') || p!.endsWith('README.md'))).toBe(false);
  });

  test('a folder whose files are all viewed offers the reverse, and it unmarks every one', async () => {
    const el = await mount(<Review initial={['src/routes/users.ts', 'src/routes/orders.ts', 'src/routes/auth/session.ts']} />);
    const routes = rowPaths(el).find((p) => p.endsWith('routes/'))!;
    await rightClick(el, routes);
    expect(menuText()[0]).toBe('Mark 3 files not viewed');
    await choose('Mark 3 files not viewed');
    expect(muted(el)).toEqual([]);
  });

  test('one file left reads "1 file"', async () => {
    const el = await mount(<Review initial={['src/routes/users.ts', 'src/routes/orders.ts']} />);
    await rightClick(el, rowPaths(el).find((p) => p.endsWith('auth/'))!);
    expect(menuText()[0]).toBe('Mark 1 file viewed');
  });

  test('a filter: only the files it shows are counted and changed', async () => {
    const shown = new Set(['src/routes/users.ts', 'src/routes/auth/session.ts', 'README.md']);
    const el = await mount(<Review visiblePaths={shown} />);
    const routes = rowPaths(el).find((p) => p.endsWith('routes/'))!;
    await rightClick(el, routes);
    expect(menuText()[0]).toBe('Mark 2 files viewed');
    await choose('Mark 2 files viewed');
    // orders.ts is hidden by the filter and stays not viewed: shown again, it is not dimmed.
    await act(async () => root?.render(<Review visiblePaths={undefined} />));
    await settle();
    const dimmed = muted(el).map((p) => p!.split('/').pop());
    expect(dimmed.sort()).toEqual(['session.ts', 'users.ts']);
  });

  test('the tree search box narrows it too: only the files the search leaves under the folder are counted and changed', async () => {
    const el = await mount(<Review />);
    const host = el.querySelector<HTMLElement>('[data-changes-tree]')!;
    await typeInSearch(host, 'users');
    await settle();
    const routes = rowPaths(el).find((p) => p.endsWith('routes/'))!;
    expect(rowPaths(el).filter((p) => p.startsWith(routes) && !p.endsWith('/'))).toHaveLength(1);
    await rightClick(el, routes);
    expect(menuText()[0]).toBe('Mark 1 file viewed');
    await choose('Mark 1 file viewed');
    await act(async () => {
      searchInput(host).value = '';
      searchInput(host).dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    });
    await settle();
    expect(muted(el).map((p) => p!.split('/').pop())).toEqual(['users.ts']);
  });

  test('the reverse counts exactly what it changes: every file under the folder, including ones viewed before', async () => {
    const el = await mount(<Review initial={['src/routes/users.ts', 'src/routes/orders.ts']} />);
    const routes = rowPaths(el).find((p) => p.endsWith('routes/'))!;
    await rightClick(el, routes);
    await choose('Mark 1 file viewed');
    await rightClick(el, routes);
    expect(menuText()[0]).toBe('Mark 3 files not viewed');
    await choose('Mark 3 files not viewed');
    expect(muted(el)).toEqual([]);
  });

  test('with Hide viewed on, marking a focused folder by keyboard moves focus to the next row, or the one before when it was last', async () => {
    // Rows: src/, src/db/, pool.ts, src/routes/, …: db/ and its one file go, focus lands on routes/.
    const el = await mount(<Review hideViewedFiles />);
    const db = rowPaths(el).find((p) => p.endsWith('db/'))!;
    await act(async () => row(el, db).focus());
    await act(async () => {
      key(row(el, db), 'F10', { shiftKey: true });
    });
    await settle();
    await choose('Mark 1 file viewed');
    await settle();
    expect(rowPaths(el)).not.toContain(db);
    expectFocusOn(row(el, 'src/routes/'), 'the routes row');

    await act(async () => root?.unmount());
    host?.remove();
    // Rows: src/, src/routes/, users.ts, src/zz/, pool.ts: zz/ is last, so focus goes back to users.ts.
    const last = await mount(<Review hideViewedFiles files={[file('src/routes/users.ts'), file('src/zz/pool.ts')]} activeFileIndex={0} />);
    expect(rowPaths(last)).toEqual(['src/', 'src/routes/', 'src/routes/users.ts', 'src/zz/', 'src/zz/pool.ts']);
    await act(async () => row(last, 'src/zz/').focus());
    await act(async () => {
      key(row(last, 'src/zz/'), 'F10', { shiftKey: true });
    });
    await settle();
    await choose('Mark 1 file viewed');
    await settle();
    expect(rowPaths(last)).not.toContain('src/zz/');
    expectFocusOn(row(last, 'src/routes/users.ts'), 'the users.ts row');
  });

  test('a collapsed group heading marks its files and its count follows', async () => {
    // Generated starts folded when grouped by kind; its heading counts what is viewed.
    const withLock = [...files, file('bun.lock')];
    const el = await mount(<Review files={withLock} groupByKind />);
    expect(row(el, 'Generated/').getAttribute('aria-expanded')).toBe('false');
    expect(trail(el, 'Generated/')[0]).toBe('0/1');
    await rightClick(el, 'Generated/');
    // A heading has no path to copy: the viewed row alone.
    expect(menuText()).toEqual(['Mark 1 file viewed']);
    await choose('Mark 1 file viewed');
    expect(trail(el, 'Generated/')[0]).toBe('1/1');
    expect(trail(el, 'Code/')[0]).toBe('0/4');
  });

  test('the menu key on a focused folder row opens the same menu', async () => {
    const el = await mount(<Review />);
    const db = rowPaths(el).find((p) => p.endsWith('db/'))!;
    await act(async () => row(el, db).focus());
    await act(async () => {
      key(row(el, db), 'F10', { shiftKey: true });
    });
    await settle();
    expect(menuText()[0]).toBe('Mark 1 file viewed');
  });

  test('with the Viewed controls turned off, or without a way to change viewed files, a folder has no menu', async () => {
    const el = await mount(<Review showViewedControls={false} />);
    await rightClick(el, rowPaths(el).find((p) => p.endsWith('routes/'))!);
    expect(menuItems()).toHaveLength(0);
    await act(async () => root?.render(<Review onSetFilesViewed={undefined} />));
    await settle();
    await rightClick(el, rowPaths(el).find((p) => p.endsWith('routes/'))!);
    expect(menuItems()).toHaveLength(0);
  });
});
