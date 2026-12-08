/**
 * New review's Branch row (the owner's pick "C · Pick a branch"; ReviewWhere.tsx, reviewWhereModel.ts). What regresses:
 *  - the row missing for a git project, or shown for a folder that is no repository;
 *  - the menu's two groups ("Checked out" with "in <folder>", "Other branches" with "not checked out") out of order,
 *    the project's own checkout not first or not the pick at first;
 *  - Uncommitted offered for a branch that is not checked out (it has none), or its Tip not saying why;
 *  - "since <base>" shown with Uncommitted or Last commit, or the base menu not starting with the default branch;
 *  - Open the diff opening other work than the pick: the own checkout, a worktree's changes (in its folder), a branch not
 *    checked out (by ref), a base picked;
 *  - the summary read anywhere but where the page reads;
 *  - Review with an agent naming other work than the pick, its `review` field without the worktree, or To on an agent
 *    outside the worktree when one works in it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { StartThreadInput } from '../api';
import { forgetUnsentReview } from './reviewBox';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./ComposeDialog') : {}) as typeof import('./ComposeDialog');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

const NOTES = '/home/charlie/harbor-release-notes';
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let reads: URLSearchParams[] = [];
let git = true;
const live = (session: string, root?: string) => ({ session, host: 'claude-code', started_at: '2026-12-08T08:00:00.000Z', last_seen_at: '2026-12-08T09:59:00.000Z', busy: false, idle_since: null, last_thread: null, ...(root ? { root } : {}) });
const transport = (started: StartThreadInput[]) => ({
  sessions: async () => ({
    serverSession: 's',
    home: '/home/charlie',
    projects: [
      { project: { id: 'prj_f', name: 'fern-api', root: '/home/charlie/fern-api' }, sessions: [live('ses_fern')] },
      { project: { id: 'prj_h', name: 'harbor', root: '/home/charlie/harbor' }, sessions: [live('ses_harbor'), live('ses_notes', NOTES)] },
    ],
  }),
  startThread: async (input: StartThreadInput) => (started.push(input), { thread_id: 'thr_box' }),
  drafts: false,
  uploads: false,
});
const row = (branch: string | null, folder: string | null, at: string) => ({ project_id: 'prj_h', kind: folder ? 'folder' : 'branch', branch, base: 'main', at, ahead: 2, ...(folder ? { folder } : {}) });
const refs = {
  project_id: 'prj_h',
  base: 'main',
  own: { folder: '/home/charlie/harbor', branch: 'main' },
  folders: [row('fix/uploader', '/home/charlie/harbor-uploader-fix', '2026-12-08T09:00:00.000Z'), row('release/0.9', NOTES, '2026-12-08T08:00:00.000Z')],
  branches: [row('chore/bump-deps', null, '2026-12-07T08:00:00.000Z'), row('feat/tide-alerts', null, '2026-12-06T08:00:00.000Z')],
};

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  reads = [];
  git = true;
  window.localStorage.clear();
  window.history.replaceState(null, '', '/#');
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://127.0.0.1');
    if (url.pathname.endsWith('/reviews/local/refs')) return git ? Response.json({ serverSession: 's', ...refs }) : Response.json({ error: 'not git', code: 'not_git' }, { status: 404 });
    if (url.pathname.endsWith('/reviews/changes')) {
      reads.push(url.searchParams);
      const named = url.searchParams.get('branch') ?? (url.searchParams.get('folder') === NOTES ? 'release/0.9' : 'main');
      return Response.json({ git, files: 3, additions: 7, deletions: 2, branch: git ? named : null, base: git ? (url.searchParams.get('base') ?? 'main') : null });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  forgetUnsentReview();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function open(started: StartThreadInput[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <ComposeDialog request={{ review: {} }} phone={false} current={{ id: 'prj_h', root: '/home/charlie/harbor', name: 'harbor' }} lastSent="ses_fern" home="/home/charlie" transport={transport(started) as never} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />
        </div>
      </SidebarProvider>,
    );
  });
}

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const has = (selector: string) => !!document.querySelector(selector);
const click = async (selector: string) => {
  await act(async () => el(selector).click());
  await settle();
};
const words = (node: Element) => [...node.querySelectorAll('b, .ib-cp-op, .ib-cp-tod, .ib-cp-rvwhere')].map((part) => part.textContent!.trim()).join(' ') || node.textContent!.replace(/\s+/g, ' ').trim();
const pickBranch = async (key: string) => {
  await click('[data-review-where="branch"]');
  await click(`[data-review-where-option="${key}"]`);
};
const lastRead = (): Record<string, string | null> => Object.fromEntries(reads[reads.length - 1]!);

test.skipIf(!hasDom)('the Branch row: the own checkout first and picked; the menu in two groups; absent for a folder that is no repository', async () => {
  open([]);
  await settle();
  expect(words(el('[data-review-where="branch"]'))).toBe('main in harbor');
  await click('[data-review-where="branch"]');
  expect(el<HTMLInputElement>('[data-review-where-menu] input').placeholder).toBe('Find a branch');
  const menu = [...el('[data-review-where-menu] .ib-cp-list').querySelectorAll('.ib-cp-cap, [role="option"]')].map(words);
  expect(menu).toEqual(['Checked out', 'main in harbor', 'fix/uploader in harbor-uploader-fix', 'release/0.9 in harbor-release-notes', 'Other branches', 'chore/bump-deps not checked out', 'feat/tide-alerts not checked out']);
  expect([...document.querySelectorAll('[data-review-where-option] .ib-cp-check svg')].length).toBe(1);
  expect(el('[data-review-where-option="own"] .ib-cp-check').children.length).toBe(1);
  // Typed words keep what matches.
  await act(async () => {
    const input = el<HTMLInputElement>('[data-review-where-menu] input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'tide');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect([...document.querySelectorAll('[data-review-where-option]')].map((o) => o.getAttribute('data-review-where-option'))).toEqual(['ref:feat/tide-alerts']);
  act(() => root!.unmount());
  root = null;
  git = false;
  open([]);
  await settle();
  expect([has('[data-review-folder-row]'), has('[data-review-where-row]')]).toEqual([true, false]);
});

test.skipIf(!hasDom)("a branch that isn't checked out: Uncommitted greyed with its Tip, Whole branch picked, read by ref", async () => {
  open([]);
  await settle();
  await pickBranch('ref:feat/tide-alerts');
  expect(words(el('[data-review-where="branch"]'))).toBe('feat/tide-alerts not checked out');
  const uncommitted = el<HTMLInputElement>('[data-review-choice="uncommitted"]');
  expect([uncommitted.disabled, el<HTMLInputElement>('[data-review-choice="branch"]').checked]).toEqual([true, true]);
  expect(lastRead()).toEqual({ project: 'prj_h', changes: 'branch', branch: 'feat/tide-alerts' });
  const label = uncommitted.closest('label')!;
  await act(async () => {
    label.dispatchEvent(new MouseEvent('mouseenter'));
    label.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  });
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 900)));
  expect(document.body.textContent).toContain("feat/tide-alerts isn't checked out anywhere, so it has no uncommitted changes.");
});

test.skipIf(!hasDom)('"since <base>" only with Whole branch; the base menu starts with the default branch, marked; a base picked is read', async () => {
  open([]);
  await settle();
  expect(has('[data-review-base]')).toBe(false);
  await click('[data-review-choice="last"]');
  expect(has('[data-review-base]')).toBe(false);
  await click('[data-review-choice="branch"]');
  expect(el('[data-review-base]').textContent).toBe('since main');
  await pickBranch('dir:' + NOTES);
  await click('[data-review-base] button');
  // The default branch first and marked; never the branch itself.
  const bases = [...document.querySelectorAll('[data-review-base] [role="option"]')].map(words);
  expect(bases).toEqual(['main default branch', 'fix/uploader', 'chore/bump-deps', 'feat/tide-alerts']);
  await click('[data-review-base] [data-review-where-option="chore/bump-deps"]');
  expect(el('[data-review-base]').textContent).toBe('since chore/bump-deps');
  expect(lastRead()).toEqual({ project: 'prj_h', changes: 'branch', folder: NOTES, base: 'chore/bump-deps' });
  // Back to Last commit: no base, none read.
  await click('[data-review-choice="last"]');
  expect({ since: has('[data-review-base]'), base: lastRead().base ?? null }).toEqual({ since: false, base: null });
});

test.skipIf(!hasDom)('Open the diff opens what was picked: the own checkout, a worktree in its folder, a branch by ref, a base', async () => {
  const cases: { pick: string | null; changes: string; base?: string; hash: string }[] = [
    { pick: null, changes: 'uncommitted', hash: '#reviews&local=prj_h' },
    { pick: 'dir:' + NOTES, changes: 'uncommitted', hash: `#reviews&local=prj_h&folder=${encodeURIComponent(NOTES)}&changes=uncommitted` },
    { pick: 'dir:' + NOTES, changes: 'last', hash: `#reviews&local=prj_h&folder=${encodeURIComponent(NOTES)}&changes=last` },
    { pick: 'dir:' + NOTES, changes: 'branch', hash: '#reviews&local=prj_h&branch=release%2F0.9' },
    { pick: 'ref:feat/tide-alerts', changes: 'last', hash: '#reviews&local=prj_h&branch=feat%2Ftide-alerts&changes=last' },
    { pick: 'ref:feat/tide-alerts', changes: 'branch', base: 'release/0.9', hash: '#reviews&local=prj_h&branch=feat%2Ftide-alerts&base=release%2F0.9' },
  ];
  for (const c of cases) {
    window.history.replaceState(null, '', '/#');
    open([]);
    await settle();
    if (c.pick) await pickBranch(c.pick);
    await click(`[data-review-choice="${c.changes}"]`);
    if (c.base) {
      await click('[data-review-base] button');
      await click(`[data-review-base] [data-review-where-option="${c.base}"]`);
    }
    // The summary is read where the page reads.
    expect({ c, folder: lastRead().folder ?? null, branch: lastRead().branch ?? null }).toEqual({ c, folder: c.pick?.startsWith('dir:') ? NOTES : null, branch: c.pick?.startsWith('ref:') ? 'feat/tide-alerts' : null });
    await click('[data-review-open-diff]');
    expect([c, window.location.hash]).toEqual([c, c.hash]);
    act(() => root!.unmount());
    root = null;
  }
});

test.skipIf(!hasDom)("Review with an agent carries the pick: a worktree's words, `review.folder` and To in that worktree", async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  await pickBranch('dir:' + NOTES);
  expect(lastRead()).toEqual({ project: 'prj_h', changes: 'uncommitted', folder: NOTES });
  await click('[data-review-with-agent]');
  expect(el('[data-compose-to]').getAttribute('data-compose-to')).toBe('ses_notes');
  await click('[data-compose-send]');
  expect(started).toHaveLength(1);
  expect(started[0]!.body.split('\n')[0]).toBe(`Please send me a guided review of the uncommitted changes in harbor (on release/0.9, in ${NOTES}), using /review-curate.`);
  expect(started[0]!.review).toEqual({ kind: 'local', changes: 'uncommitted', branch: 'release/0.9', base: 'main', folder: NOTES, ask: 'guide' });
});

test.skipIf(!hasDom)("Review with an agent on a branch that isn't checked out: its last commit by name, in the project", async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  await pickBranch('ref:feat/tide-alerts');
  await click('[data-review-choice="last"]');
  await click('[data-review-with-agent]');
  expect(el('[data-compose-to]').getAttribute('data-compose-to')).toBe('ses_harbor');
  await click('[data-compose-send]');
  expect(started[0]!.body.split('\n')[0]).toBe('Please send me a guided review of the last commit in harbor (on feat/tide-alerts), using /review-curate.');
  expect(started[0]!.review).toMatchObject({ kind: 'local', changes: 'last', branch: 'feat/tide-alerts' });
  expect(started[0]!.review).not.toHaveProperty('folder');
});
