/**
 * DOM coverage (DOM_TESTS=1) for picking a run of commits in the Commits
 * panel (#4681): a plain click reviews one commit, a shift-click on a second
 * commit reviews every commit between the two (both included) as one diff.
 *
 * Regressions guarded:
 *  - shift-click opening one commit instead of the range, or a range with its
 *    ends swapped (oldest must be the LOWER row, whatever order they were
 *    picked in);
 *  - a shift-click with nothing picked yet, or on the picked commit itself,
 *    doing anything but a plain one-commit pick;
 *  - the range extending from the wrong row (the first commit picked stays
 *    the anchor while the range grows or shrinks);
 *  - a plain click after a range not going back to one commit;
 *  - the range not marked on every row it covers, or marking rows outside it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CommitListEntry } from '@plannotator/shared/types';
import { CommitsPanel } from './CommitsPanel';
import type { ReviewPanelHeaderModel } from './ReviewPanelHeader';

const hasDom = typeof document !== 'undefined';
let host: HTMLDivElement | null = null;
let root: Root | null = null;

const SUBJECTS = ['Tidy the berth table', 'Add crane schedule', 'Merge tide work', 'Raise tide limit', 'Start harbor'];
const COMMITS: CommitListEntry[] = SUBJECTS.map((subject, index) => ({
  sha: String(index + 1).repeat(40).slice(0, 40),
  shortSha: String(index + 1).repeat(7),
  subject,
  author: index % 2 ? 'Bob Tully' : 'Charlie Dunn',
  authorEmail: index % 2 ? 'bob.tully@example.invalid' : 'charlie.dunn@example.invalid',
  committedAt: Date.UTC(2026, 10, 30 - index),
  isHead: index === 0,
  isPastBase: false,
}));
const sha = (row: number) => COMMITS[row].sha;

const HEADER: ReviewPanelHeaderModel = { view: 'commits', showCommits: true, onSelectView: () => {} };

/** The panel as App drives it: the selection comes back as the diff on screen. */
function Harness({ picks }: { picks: string[] }) {
  const [single, setSingle] = React.useState<string | null>(sha(0));
  const [range, setRange] = React.useState<{ oldest: string; newest: string } | null>(null);
  return (
    <CommitsPanel
      commits={COMMITS}
      base={null}
      hasMore={false}
      isLoading={false}
      isLoadingMore={false}
      error={null}
      header={HEADER}
      activeCommitSha={range ? null : single}
      activeRange={range}
      onSelectCommit={(picked) => { picks.push(`commit:${picked}`); setRange(null); setSingle(picked); }}
      onSelectRange={(oldest, newest) => { picks.push(`commits:${oldest}..${newest}`); setRange({ oldest, newest }); }}
      onShowMore={() => {}}
      onRetry={() => {}}
    />
  );
}

async function mount(picks: string[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(<Harness picks={picks} />));
  return host;
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  host = null;
  root = null;
  if (hasDom) document.body.innerHTML = '';
});

const rows = (el: HTMLElement) =>
  SUBJECTS.map((subject) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(subject))!);
const selectedRows = (el: HTMLElement) =>
  rows(el).flatMap((row, index) => (row.getAttribute('aria-current') === 'true' ? [index] : []));

async function click(target: HTMLElement, shiftKey = false) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey }));
  });
}

describe.skipIf(!hasDom)('picking a run of commits', () => {
  test('shift-click reviews every commit between the two as one diff, oldest first', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    await click(rows(el)[1]);
    await click(rows(el)[3], true);
    expect(picks).toEqual([`commit:${sha(1)}`, `commits:${sha(3)}..${sha(1)}`]);
    expect(selectedRows(el)).toEqual([1, 2, 3]);
    expect(el.querySelector('[data-commit-count]')?.textContent).toBe('3 of 5 commits');
  });

  test('every row inside a range is current, not only its ends', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    const single = rows(el)[0].getAttribute('aria-current');
    await click(rows(el)[4], true);
    expect(selectedRows(el)).toEqual([0, 1, 2, 3, 4]);
    // The middle rows carry the very state a single picked row does.
    for (const row of rows(el).slice(1, 4)) {
      expect(row.getAttribute('aria-current')).toBe(single);
      expect(row.className).toContain('bg-[var(--sidebar-fill-strong)]');
    }
  });

  test('picked bottom-up, the ends come out the same way round', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    await click(rows(el)[4]);
    await click(rows(el)[2], true);
    expect(picks.at(-1)).toBe(`commits:${sha(4)}..${sha(2)}`);
    expect(selectedRows(el)).toEqual([2, 3, 4]);
  });

  test('the first commit picked stays the anchor while the range changes', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    await click(rows(el)[2]);
    await click(rows(el)[4], true);
    await click(rows(el)[0], true);
    expect(picks.at(-1)).toBe(`commits:${sha(2)}..${sha(0)}`);
    expect(selectedRows(el)).toEqual([0, 1, 2]);
  });

  test('with nothing picked by hand, the commit on screen is the anchor', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    // Row 0 (HEAD) is on screen as the panel opens, as the auto-select leaves it.
    await click(rows(el)[2], true);
    expect(picks).toEqual([`commits:${sha(2)}..${sha(0)}`]);
  });

  test('shift-click on the picked commit itself is a plain pick', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    await click(rows(el)[0], true);
    expect(picks).toEqual([`commit:${sha(0)}`]);
    expect(selectedRows(el)).toEqual([0]);
  });

  test('a plain click after a range goes back to one commit', async () => {
    const picks: string[] = [];
    const el = await mount(picks);
    await click(rows(el)[1]);
    await click(rows(el)[3], true);
    await click(rows(el)[2]);
    expect(picks.at(-1)).toBe(`commit:${sha(2)}`);
    expect(selectedRows(el)).toEqual([2]);
    expect(el.querySelector('[data-commit-count]')?.textContent).toBe('5 commits');
  });
});
