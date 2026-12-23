/**
 * The PR page's Changes rail over a diff its tree cannot hold one row per file for (tests/helpers/colliding-paths-diff:
 * the file `docs` deleted while `docs/index.md` and `docs/guide/intro.md` are added, and a symlink turned into a file,
 * the same path twice). What regresses: a changed file with no row or with two, the rail and the diffs below it in
 * different orders (j/k walks the diffs, so it would skip around the rail), or the deleted `docs` file's row reading
 * as something other than its path. The browser spec (inbox-pull-requests.spec.ts, "every changed file stays in the
 * review") covers the same in the window; this one runs in the light tier.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseDiffToFiles } from '@plannotator/core/diff-files';
import { markFirstCodePainted } from '@plannotator/review-editor/utils/firstCodePaint';
import { COLLIDING_PATHS_DIFF } from '../../../tests/helpers/colliding-paths-diff';
import { reviewFiles } from '../pulls/reviewFiles';
import { PullChangesTree } from './PullChangesTree';

markFirstCodePainted();

const hasDom = typeof document !== 'undefined';
let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function draw() {
  const { files, patch } = reviewFiles(COLLIDING_PATHS_DIFF);
  const picked: string[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(<PullChangesTree files={files} viewed={new Set()} showViewed comments={[]} activePath={null} head={null} onSelect={(path) => picked.push(path)} />),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const rows = [...host.querySelector<HTMLElement>('[data-changes-tree]')!.shadowRoot!.querySelectorAll<HTMLElement>('[data-type="item"][data-item-type="file"]')];
  return { rows, patch, picked };
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

describe.skipIf(!hasDom)('the PR rail over a path that is a file and a folder', () => {
  test('one row per changed file: the tree, folders first, then the rows it cannot hold; the diffs in the same order', async () => {
    const { rows, patch } = await draw();
    const rail = rows.map((row) => row.getAttribute('title') ?? '');
    // Git has README.md first. The tree puts its folders first (docs/, src/), then the root files; the second half of
    // `a-link` and the deleted file `docs`, which share a path with a row already drawn, come after it.
    expect(rail).toEqual(['docs/guide/intro.md', 'docs/index.md', 'src/app.ts', 'src/extraordinarily-long-module-file-name-for-the-rail-12.ts', 'a-link', 'aaa.ts', 'README.md', 'a-link', 'docs']);
    // Every parsed file has exactly one row: none lost, none drawn twice.
    expect([...rail].sort()).toEqual(parseDiffToFiles(COLLIDING_PATHS_DIFF).map((file) => file.path).sort());
    // The viewer draws the rebuilt diff in its order, one diff per path: the rail's order, so j/k walks the rail.
    expect([...new Set(parseDiffToFiles(patch).map((file) => file.path))]).toEqual([...new Set(rail)]);
    // The two `a-link` rows are its two halves.
    expect(rows.filter((row) => row.getAttribute('title') === 'a-link').map((row) => row.querySelector('[data-item-section="git"]')?.textContent).sort()).toEqual(['A', 'D']);
  });

  test('the deleted `docs` row says its path and opens the `docs` file, not the folder of the same name', async () => {
    const { rows, picked } = await draw();
    const docs = rows.find((row) => row.getAttribute('title') === 'docs')!;
    // (An invisible zero-width space keeps its tree key apart from the folder `docs/`; it is not read or seen.)
    expect(docs.getAttribute('aria-label')!.replace(/​/g, '')).toBe('docs');
    expect(docs.querySelector('[data-item-section="git"]')?.textContent).toBe('D');
    await act(async () => docs.click());
    expect(picked).toEqual(['docs']);
  });
});
