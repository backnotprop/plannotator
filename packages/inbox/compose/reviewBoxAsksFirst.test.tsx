/**
 * New review asks what first (option A; ReviewFirst.tsx). What regresses:
 *  - the plain door opening on To and Start review (an agent first) instead of Local's folder, changes and two ways;
 *  - Open the diff sending anything, or opening other work than the folder and changes picked;
 *  - Review with an agent putting To on another project's agent (the one last sent to) instead of the folder picked;
 *  - Pull request and Walkthrough changing: they are today's box, with no folder row and no Open the diff;
 *  - a phone's two ways stacked, or Cancel twice (the bar has it);
 *  - a folder the Inbox has not seen offered to an agent (its changes are unknown: only Open the diff, which opens it
 *    whole, as the Reviews +'s "Another folder…" does);
 *  - focus landing nowhere when the first step opens (its first stop is the choice in force, Local), or when it goes
 *    (Walkthrough and Review with an agent: the words, as today's box; back on Local: the Local choice);
 *  - a box reopened on kept words (today's box, no first step) losing To's move to an agent with changes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { StartThreadInput } from '../api';
import { forgetUnsentReview, keepUnsentReview } from './reviewBox';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./ComposeDialog') : {}) as typeof import('./ComposeDialog');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: string[] = [];
let closed = 0;
// Files changed per project the changes route answers (2 when not named).
let changed: Record<string, number> = {};
const live = (session: string) => ({ session, host: 'claude-code', started_at: '2026-11-03T08:00:00.000Z', last_seen_at: '2026-11-03T09:59:00.000Z', busy: false, idle_since: null, last_thread: null });
const transport = (started: StartThreadInput[]) => ({
  sessions: async () => ({
    serverSession: 's',
    home: '/home/charlie',
    projects: [
      { project: { id: 'prj_f', name: 'fern-api', root: '/home/charlie/fern-api' }, sessions: [live('ses_fern')] },
      { project: { id: 'prj_h', name: 'harbor', root: '/home/charlie/harbor' }, sessions: [live('ses_harbor')] },
    ],
  }),
  startThread: async (input: StartThreadInput) => (started.push(input), { thread_id: 'thr_box' }),
  drafts: false,
  uploads: false,
});

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posts = [];
  closed = 0;
  changed = {};
  window.localStorage.clear();
  window.history.replaceState(null, '', '/#');
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1');
    if (init?.method === 'POST') {
      posts.push(url.pathname);
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/reviews/changes')) return Response.json({ git: true, files: changed[url.searchParams.get('project') ?? ''] ?? 2, additions: 10, deletions: 2, branch: 'tide-tables', base: 'main' });
    // The folder browser's own read ("Another folder…"): any folder typed is there, with nothing under it.
    if (url.pathname.endsWith('/launch/folders')) return Response.json({ path: url.searchParams.get('path'), exists: true, state: 'folder', folders: [] });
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

function open(started: StartThreadInput[], phone = false, lastSent: string | null = 'ses_fern') {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <ComposeDialog request={{ review: {} }} phone={phone} current={{ id: 'prj_h', root: '/home/charlie/harbor', name: 'harbor' }} lastSent={lastSent} home="/home/charlie" transport={transport(started) as never} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => (closed += 1)} />
        </div>
      </SidebarProvider>,
    );
  });
}

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const has = (selector: string) => !!document.querySelector(selector);
const click = (selector: string) => act(async () => el(selector).click());

test.skipIf(!hasDom)('the plain door asks what first: Local, the folder in view, its changes, and two ways forward; no agent yet', async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  expect(el<HTMLInputElement>('[data-review-choice="local"]').checked).toBe(true);
  expect(el('[data-review-folder]').getAttribute('data-review-folder')).toBe('prj_h');
  expect(el('[data-review-size]').textContent).toContain('2 files');
  expect([has('[data-review-open-diff]'), has('[data-review-with-agent]')]).toEqual([true, true]);
  expect([has('[data-compose-to]'), has('[data-compose-send]'), has('[data-compose-text]'), has('[data-compose-thread-row]')]).toEqual([false, false, false, false]);
  expect(started).toEqual([]);
});

test.skipIf(!hasDom)('Open the diff opens the review page on the folder and changes picked, closes the box, and sends nothing', async () => {
  const started: StartThreadInput[] = [];
  const cases: [string, RegExp][] = [
    ['uncommitted', /#reviews&local=prj_h$/],
    ['last', /#reviews&local=prj_h&changes=last$/],
    ['branch', /#reviews&local=prj_h&branch=tide-tables$/],
  ];
  for (const [changes, hash] of cases) {
    window.history.replaceState(null, '', '/#');
    open(started);
    await settle();
    await click(`[data-review-choice="${changes}"]`);
    await settle();
    await click('[data-review-open-diff]');
    expect([changes, window.location.hash]).toEqual([changes, expect.stringMatching(hash)]);
    act(() => root!.unmount());
    root = null;
  }
  expect(closed).toBe(3);
  expect(started).toEqual([]);
  expect(posts).toEqual([]);
});

test.skipIf(!hasDom)("Review with an agent: today's box with To in the folder picked, never the agent last sent to in another project", async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  await click('[data-review-with-agent]');
  await settle();
  expect(el('[data-compose-to]').getAttribute('data-compose-to')).toBe('ses_harbor');
  expect([has('[data-review-open-diff]'), has('[data-compose-text]')]).toEqual([false, true]);
  await click('[data-compose-send]');
  await settle();
  expect(started).toHaveLength(1);
  expect(started[0]!.to).toEqual({ host: 'claude-code', session: 'ses_harbor' });
  expect(started[0]!.body.indexOf('Please send me a guided review of the uncommitted changes in harbor')).toBe(0);
  expect(started[0]!.review).toMatchObject({ kind: 'local', changes: 'uncommitted', ask: 'guide' });
});

test.skipIf(!hasDom)('Review with an agent in a folder with no agent: To stays empty (not fern-api\'s agent), and the box is still of that folder', async () => {
  const started: StartThreadInput[] = [];
  // Only harbor's agent is live, and it is the one last sent to; the folder in view is fern-api.
  host = document.createElement('div');
  document.body.appendChild(host);
  const harborOnly = { ...transport(started), sessions: async () => ({ serverSession: 's', home: '/home/charlie', projects: [{ project: { id: 'prj_f', name: 'fern-api', root: '/home/charlie/fern-api' }, sessions: [] }, { project: { id: 'prj_h', name: 'harbor', root: '/home/charlie/harbor' }, sessions: [live('ses_harbor')] }] }) };
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <ComposeDialog request={{ review: {} }} phone={false} current={{ id: 'prj_f', root: '/home/charlie/fern-api', name: 'fern-api' }} lastSent="ses_harbor" home="/home/charlie" transport={harborOnly as never} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />
        </div>
      </SidebarProvider>,
    );
  });
  await settle();
  expect(el('[data-review-folder]').getAttribute('data-review-folder')).toBe('prj_f');
  await click('[data-review-with-agent]');
  await settle();
  expect(document.querySelector('[data-compose-to]')?.getAttribute('data-compose-to')).not.toBe('ses_harbor');
  expect(el('[data-review-size]').textContent).toContain('2 files');
  expect(el<HTMLInputElement>('[data-compose-thread-name] input').value).toContain('Review fern-api:');
  await click('[data-compose-send]');
  await settle();
  expect(started).toEqual([]);
});

test.skipIf(!hasDom)("another folder from the menu: the summary and Open the diff follow it", async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  await click('[data-review-folder]');
  const fern = [...document.querySelectorAll<HTMLElement>('[data-compose-folders] [role="option"]')].find((row) => row.textContent?.includes('fern-api'))!;
  await act(async () => fern.click());
  await settle();
  expect(el('[data-review-folder]').getAttribute('data-review-folder')).toBe('prj_f');
  await click('[data-review-open-diff]');
  expect(window.location.hash).toMatch(/#reviews&local=prj_f$/);
  expect(started).toEqual([]);
});

test.skipIf(!hasDom)("Pull request and Walkthrough are today's box: no folder row, no Open the diff", async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  for (const kind of ['pr', 'walkthrough']) {
    await click(`[data-review-choice="${kind}"]`);
    await settle();
    expect([kind, has('[data-review-folder-row]'), has('[data-review-open-diff]'), has('[data-compose-send]'), has('[data-compose-text]')]).toEqual([kind, false, false, true, true]);
  }
  expect(has('[data-compose-to]')).toBe(true);
  // Back on Local it asks first again.
  await click('[data-review-choice="local"]');
  await settle();
  expect([has('[data-review-open-diff]'), has('[data-compose-send]')]).toEqual([true, false]);
});

test.skipIf(!hasDom)('the first step opens with focus on its first stop: the choice in force, Local', async () => {
  open([]);
  await settle();
  expectFocusOn(el('[data-review-choice="local"]'), 'the Local choice');
});

test.skipIf(!hasDom)('Walkthrough from the first step lands in the words (they were not there at the click)', async () => {
  open([]);
  await settle();
  await click('[data-review-choice="walkthrough"]');
  await settle();
  expectFocusOn(el('[data-compose-text] textarea'), 'the words');
});

test.skipIf(!hasDom)('back on Local from the words, it asks again with focus on the Local choice, not lost to the page', async () => {
  open([]);
  await settle();
  await click('[data-review-choice="walkthrough"]');
  await settle();
  act(() => el('[data-compose-text] textarea').focus());
  await click('[data-review-choice="local"]');
  await settle();
  expect(has('[data-compose-text]')).toBe(false);
  expectFocusOn(el('[data-review-choice="local"]'), 'the Local choice');
});

test.skipIf(!hasDom)("Review with an agent lands in the words, as a box opened on today's box does", async () => {
  open([]);
  await settle();
  await click('[data-review-with-agent]');
  await settle();
  expectFocusOn(el('[data-compose-text] textarea'), 'the words');
});

test.skipIf(!hasDom)('a folder the Inbox has not seen ("Another folder…"): only Open the diff, which opens it whole; nothing is offered to an agent, nothing sent', async () => {
  const started: StartThreadInput[] = [];
  open(started);
  await settle();
  await click('[data-review-folder]');
  const other = [...document.querySelectorAll<HTMLElement>('[data-compose-folders] [role="option"]')].find((row) => row.textContent?.includes('Another folder'))!;
  await act(async () => other.click());
  await settle();
  const field = el<HTMLInputElement>('[data-home-folders-path]');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '~/code/quill-docs/');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 200))));
  await settle();
  await click('[data-home-folder-start]');
  await settle();
  // Its changes are not known (not one of the Inbox's projects): no Changes choice, and no way to an agent.
  expect(el('[data-review-folder]').getAttribute('data-review-folder')).toBe('~/code/quill-docs');
  expect([has('[data-review-choice="uncommitted"]'), has('[data-review-with-agent]'), has('[data-compose-send]')]).toEqual([false, false, false]);
  // ⌘Enter sends nothing while the first step shows.
  await act(async () => void el('[data-review-first]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })));
  await click('[data-review-open-diff]');
  expect(decodeURIComponent(window.location.hash)).toMatch(/#reviews&local=&folder=~\/code\/quill-docs$/);
  expect([closed, started.length, posts.length]).toEqual([1, 0, 0]);
});

test.skipIf(!hasDom)("a box reopened on kept words is today's box: To filled in on a project with no changes moves to an agent in a project with some", async () => {
  changed = { prj_h: 0, prj_f: 3 };
  keepUnsentReview({ body: 'focus on the retries', threadName: null, kind: 'local', pick: null, link: '' });
  const started: StartThreadInput[] = [];
  open(started, false, null);
  await settle();
  expect(has('[data-review-open-diff]')).toBe(false);
  expect(el('[data-compose-to]').getAttribute('data-compose-to')).toBe('ses_fern');
  expect(el('[data-review-size]').textContent).toContain('3 files');
  expect(el('[data-compose-send]').classList.contains('ib-dis')).toBe(false);
});

test.skipIf(!hasDom)('a phone: the two ways side by side in one row, and Cancel only in the bar', async () => {
  open([], true);
  await settle();
  const foot = el('[data-review-first]');
  expect([...foot.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Review with an agent', 'Open the diff']);
  expect(document.querySelectorAll('[data-compose-cancel]')).toHaveLength(1);
});
