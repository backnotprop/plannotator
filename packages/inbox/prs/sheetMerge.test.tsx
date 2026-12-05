/**
 * Bulk Merge on the Pull requests board (approval "inbox-pr-board-bulk": a confirm before merging, "merge the green ones
 * and tell me about the rest"). What regresses:
 *  - a merge sent on the first click, or a confirm that a click elsewhere or Escape does not drop;
 *  - the confirm not listing what merges and what stays, with why;
 *  - PRs merged at once instead of one after another, or a refusal sent again by itself;
 *  - the report not naming what merged and each refusal in the forge's words, or a refused pick leaving the selection;
 *  - a phone without its "Tap again" words;
 *  - the confirm not saying which linked machine merges a pick (with its own sign-in there).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No gh: the window's fetch is stubbed.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { SheetPageProps } from './SheetPage';

const hasDom = typeof document !== 'undefined';
const { SheetPage } = (hasDom ? await import('./SheetPage') : {}) as typeof import('./SheetPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { forgetBulkRuns, CONFIRM_PAUSE_MS } = (hasDom ? await import('./bulkActions') : {}) as typeof import('./bulkActions');

const NOW = Date.parse('2026-11-09T12:00:00Z');

function pull(number: number, fields: Partial<InboxPull> = {}): InboxPull {
  const repo = fields.repo ?? 'northwind/ledger';
  return {
    key: `github.com/${repo}#${number}`,
    platform: 'github',
    host: 'github.com',
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title: `Change ${number}`,
    author: 'dana',
    mine: true,
    requested: false,
    state: 'open',
    base: 'main',
    head: `b${number}`,
    head_repo: repo,
    head_sha: String(number).padStart(40, 'a'),
    additions: number,
    deletions: 1,
    files: 1,
    review: 'approved',
    approved_by: 'jun',
    reviewers: ['jun'],
    checks: 'success',
    conflicts: false,
    updated_at: '2026-11-08T09:00:00.000Z',
    merged_at: null,
    ...fields,
  };
}

// ledger: a stack of #4 (merged), #5 and #6; #7 green; #8 failing. web: #20 green.
const MODEL: InboxPullsAnswer = {
  fetched_at: '2026-11-09T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'dana' }],
  pulls: [
    pull(4, { state: 'merged', merged_at: '2026-11-08T10:00:00.000Z' }),
    pull(5, { base: 'b4' }),
    pull(6, { base: 'b5' }),
    pull(7),
    pull(8, { checks: 'failure' }),
    pull(20, { repo: 'northwind/web' }),
  ],
  links: {},
  projects: { 'github.com/northwind/ledger': ['prj_ledger'], 'github.com/northwind/web': ['prj_web'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
};
const key = (n: number, repo = 'northwind/ledger') => `github.com/${repo}#${n}`;

/** Every merge the window asked for, in order, each answered when the test says. */
let sent: { key: string; head_sha: string; confirmed: unknown; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  sent = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/pulls/merge')) return Response.json({});
    const body = JSON.parse(String(init?.body ?? '{}'));
    return new Promise<Response>((resolve) => {
      sent.push({ key: body.key, head_sha: body.head_sha, confirmed: body.confirmed, answer: (status, answer) => resolve(Response.json(answer, { status })) });
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  // A test may leave a merge unanswered: the window's one run at a time (bulkActions.ts) starts clean.
  forgetBulkRuns();
  setSystemTime();
});

/** The person's pause before a confirm's second press (no press within CONFIRM_PAUSE_MS of the first confirms). */
const later = () => setSystemTime(new Date(Date.now() + CONFIRM_PAUSE_MS));

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

function draw(over: Partial<SheetPageProps> = {}) {
  const refreshed: number[] = [];
  const props: SheetPageProps = {
    mode: 'pane',
    model: MODEL,
    error: null,
    loading: false,
    phone: false,
    view: 'open',
    risk: {},
    now: NOW,
    layout: 'grid',
    onLayout: () => {},
    onView: () => {},
    onOpenPull: () => {},
    onOpenStack: () => {},
    onMerged: () => refreshed.push(1),
    ...over,
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<div className="pn-inbox"><SidebarProvider><SheetPage {...props} /></SidebarProvider></div>));
  const redraw = (changes: Partial<SheetPageProps>) => act(() => root!.render(<div className="pn-inbox"><SidebarProvider><SheetPage {...props} {...changes} /></SidebarProvider></div>));
  return { refreshed, redraw };
}

const click = (el: HTMLElement) => act(() => el.click());
const tile = (k: string) => $(`[data-pr-tile="${k}"]`)!;
const rows = (kind: string) => $$(`[data-pr-merge-row="${kind}"]`).map((r) => r.textContent);
const pickedTiles = () => $$('[data-pr-tile][aria-checked="true"]').map((t) => t.dataset.prTile).sort();
const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

/** Select, then pick #6 (waits on #5), #5, #7, #8 (failing) and #20. */
function pickFive() {
  click($('[data-pr-select="select"]')!);
  for (const k of [key(5), key(6), key(7), key(8), key(20, 'northwind/web')]) click(tile(k));
}

test('Merge counts the green ones; the first click only asks, listing what merges and what stays; a click elsewhere or Escape drops it', () => {
  if (!hasDom) return;
  draw();
  pickFive();
  const merge = $('[data-pr-merge]')!;
  expect(merge.textContent).toBe('Merge 3');
  expect($('[data-pr-merge-hint]')!.textContent).toBe('2 can’t merge now; they stay selected.');

  click(merge);
  expect(sent).toEqual([]);
  expect($('[data-pr-merge]')!.textContent).toBe('Confirm merge');
  expect($('[data-pr-merge-hint]')!.textContent).toBe('Click again to merge 3 pull requests. A merge can’t be undone.');
  expect(rows('merge')).toEqual(['#5Change 5', '#7Change 7', '#20Change 20']);
  expect(rows('skip')).toEqual(['#6 can’t merge now: it lands after #5.', '#8 can’t merge now: its checks are failing.']);

  act(() => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  expect($('[data-pr-merge]')!.textContent).toBe('Merge 3');
  expect($('[data-pr-merge-list]')).toBeNull();

  click($('[data-pr-merge]')!);
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect($('[data-pr-merge]')!.textContent).toBe('Merge 3');
  // Only the confirm went: select mode and the picks stay.
  expect(pickedTiles()).toHaveLength(5);
  expect(sent).toEqual([]);
});

test('the second click merges one after another at the heads seen; a refusal is reported in its words, never sent again, and stays picked', async () => {
  if (!hasDom) return;
  const { refreshed } = draw();
  pickFive();
  click($('[data-pr-merge]')!);
  later();
  click($('[data-pr-merge]')!);

  // One at a time: the next waits for the answer before it.
  expect(sent.map((s) => s.key)).toEqual([key(5)]);
  expect(sent[0]).toMatchObject({ head_sha: pull(5).head_sha, confirmed: true });
  expect($('[data-pr-merging]')!.textContent).toBe('Merging 1 of 3…');
  expect($('[data-pr-select="done"]')!.hasAttribute('disabled')).toBe(true);
  sent[0]!.answer(200, { ok: true, key: key(5), method: 'merge', url: '' });
  await settle();
  expect(sent.map((s) => s.key)).toEqual([key(5), key(7)]);
  expect($('[data-pr-merging]')!.textContent).toBe('Merging 2 of 3…');
  sent[1]!.answer(409, { error: 'GitHub won’t merge it now: the branch is behind its base.', code: 'pull_not_mergeable' });
  await settle();
  sent[2]!.answer(200, { ok: true, key: key(20, 'northwind/web'), method: 'squash', url: '' });
  await settle();

  expect(sent).toHaveLength(3);
  expect(rows('merged')).toEqual(['Merged #5, #20.']);
  expect(rows('refused')).toEqual(['#7 GitHub won’t merge it now: the branch is behind its base.']);
  expect(rows('skipped')).toEqual(['#6 Not merged: it lands after #5.', '#8 Not merged: its checks are failing.']);
  // What merged left Open (#20 alone; #5 stays in its stack's pod as a merged layer); the rest stay picked.
  expect($(`[data-pr-tile="${key(20, 'northwind/web')}"]`)).toBeNull();
  expect(tile(key(5)).dataset.state).toBe('merged');
  expect(pickedTiles()).toEqual([key(6), key(7), key(8)].sort());
  expect($('[data-pr-picked]')!.textContent).toBe('3 selected');
  expect(refreshed).toEqual([1]);
  await settle();
  expect(sent).toHaveLength(3);
});

test('a refreshed head or destination invalidates an open merge confirmation', () => {
  if (!hasDom) return;
  const { redraw } = draw();
  click($('[data-pr-select="select"]')!);
  click(tile(key(7)));
  click($('[data-pr-merge]')!);
  expect($('[data-pr-merge]')!.textContent).toBe('Confirm merge');

  const updated = (changes: Partial<InboxPull>) => ({ ...MODEL, pulls: MODEL.pulls.map((p) => p.number === 7 ? { ...p, ...changes } : p) });
  redraw({ model: updated({ head_sha: 'b'.repeat(40) }) });
  expect($('[data-pr-merge]')!.textContent).toBe('Merge 1');
  click($('[data-pr-merge]')!);
  expect(sent).toEqual([]);

  redraw({ model: updated({ head_sha: 'b'.repeat(40), base: 'release' }) });
  expect($('[data-pr-merge]')!.textContent).toBe('Merge 1');
  click($('[data-pr-merge]')!);
  expect(sent).toEqual([]);
  later();
  click($('[data-pr-merge]')!);
  expect(sent[0]).toMatchObject({ key: key(7), head_sha: 'b'.repeat(40) });
});

test('a double-click or a held Enter only arms Merge N and Approve N; a press of its own after the pause sends once', () => {
  if (!hasDom) return;
  const posts: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({});
    posts.push(new URL(String(url), 'http://x').pathname);
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  const press = (el: HTMLElement, detail: number) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })));
  for (const verb of ['merge', 'approve'] as const) {
    posts.length = 0;
    draw({ model: { ...MODEL, pulls: MODEL.pulls.map((p) => (p.number === 7 ? { ...p, mine: false, requested: true, author: 'bob-tully' } : p)) } });
    click($('[data-pr-select="select"]')!);
    click(tile(key(7)));
    const button = () => $(`[data-pr-${verb}]`)!;
    // A double-click: its first click arms; its second does nothing, then or later.
    press(button(), 1);
    press(button(), 2);
    expect(button().getAttribute(`data-pr-${verb}`)).toBe('confirm');
    // A held Enter: each repeat is stopped before it clicks; a press too soon after the first does nothing.
    const held = () => {
      const repeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
      act(() => void button().dispatchEvent(repeat));
      return repeat.defaultPrevented;
    };
    expect(held()).toBe(true);
    press(button(), 0);
    expect(posts).toEqual([]);
    later();
    expect(held()).toBe(true);
    press(button(), 2);
    expect(posts).toEqual([]);
    press(button(), 1);
    expect(posts).toEqual([verb === 'merge' ? '/api/inbox/pulls/merge' : '/api/inbox/pulls/review']);
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    forgetBulkRuns();
  }
});

test('a phone: the sheet says Tap again, and nothing merges before the second tap', () => {
  if (!hasDom) return;
  draw({ phone: true, mode: 'page' });
  click($('[data-pr-select="select"]')!);
  click(tile(key(7)));
  click(tile(key(20, 'northwind/web')));
  const sheet = $('.ib-prs-picksheet')!;
  click(sheet.querySelector<HTMLElement>('[data-pr-merge]')!);
  expect(sheet.querySelector('[data-pr-merge-hint]')!.textContent).toBe('Tap again to merge 2. A merge can’t be undone.');
  expect(sent).toEqual([]);
  later();
  click(sheet.querySelector<HTMLElement>('[data-pr-merge]')!);
  expect(sent.map((s) => s.key)).toEqual([key(7)]);
});

test('picks a linked machine merges: the confirm says which machine merges them; with none, no line', () => {
  if (!hasDom) return;
  const MINI = 'ibx_01K0000000000000000000000B';
  draw({ model: { ...MODEL, pulls: MODEL.pulls.map((p) => (p.number === 5 || p.number === 7 ? { ...p, machine: MINI } : p)), machines: { [MINI]: { read_at: null, pending: false, name: 'Mini' } } } });
  pickFive();
  click($('[data-pr-merge]')!);
  expect($('[data-pr-merge-hint]')!.textContent).toBe('Click again to merge 3 pull requests. A merge can’t be undone. Mini merges #5, #7 with its own sign-in.');
});

test('Approve N: asks once like Merge, then approves each others’ PR at the head seen through the review route; the person’s own and a linked machine’s stay picked with why', async () => {
  if (!hasDom) return;
  const MINI = 'ibx_01K0000000000000000000000B';
  const reviews: { key: string; head_sha: string; action: unknown; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/pulls/review') || init?.method !== 'POST') return Response.json({});
    const body = JSON.parse(String(init?.body ?? '{}'));
    return new Promise<Response>((resolve) => reviews.push({ key: body.key, head_sha: body.head_sha, action: body.action, answer: (status, answer) => resolve(Response.json(answer, { status })) }));
  }) as unknown as typeof fetch;
  // #7 and #20 are someone else's; #8 the person's own; #5 someone else's on Mini.
  const others = (n: number) => n === 7 || n === 20 || n === 5;
  const { refreshed } = draw({ model: { ...MODEL, pulls: MODEL.pulls.map((p) => (others(p.number) ? { ...p, mine: false, requested: true, author: 'bob-tully', ...(p.number === 5 ? { machine: MINI } : {}) } : p)), machines: { [MINI]: { read_at: null, pending: false, name: 'Mini' } } } });
  click($('[data-pr-select="select"]')!);
  for (const k of [key(5), key(7), key(8), key(20, 'northwind/web')]) click(tile(k));
  expect($('[data-pr-approve]')!.textContent).toBe('Approve 2');

  click($('[data-pr-approve]')!);
  expect(reviews).toEqual([]);
  expect($('[data-pr-approve]')!.textContent).toBe('Confirm');
  // Merge stays as it was (#8's checks fail): only one confirm is open.
  expect($('[data-pr-merge]')!.textContent).toBe('Merge 3');
  expect($('[data-pr-merge-hint]')!.textContent).toBe('Click again to approve 2 pull requests. An approval can’t be taken back here.');
  expect(rows('merge')).toEqual(['#7Change 7', '#20Change 20']);
  expect(rows('skip')).toEqual(['#5 Approve it on Mini.', '#8 You can\'t approve your own pull request on GitHub.']);

  later();
  click($('[data-pr-approve]')!);
  expect(reviews.map((r) => [r.key, r.head_sha, r.action])).toEqual([[key(7), pull(7).head_sha, 'approve']]);
  expect($('[data-pr-merging]')!.textContent).toBe('Approving 1 of 2…');
  reviews[0]!.answer(200, { ok: true, prUrl: pull(7).url, submission: { status: 'complete' } });
  await settle();
  reviews[1]!.answer(422, { error: 'GitHub: Can not approve your own pull request', code: 'pull_review_failed' });
  await settle();

  expect(reviews).toHaveLength(2);
  expect(rows('approved')).toEqual(['Approved #7.']);
  expect(rows('refused')).toEqual(['#20 GitHub: Can not approve your own pull request']);
  expect(pickedTiles()).toEqual([key(5), key(8), key(20, 'northwind/web')].sort());
  expect(refreshed).toEqual([1]);
});

test("a phone's one-row sheet keeps Merge · Review · Hide · Close with Close last and no Approve; the desktop bar has Approve; an Approve armed wide drops on the phone", () => {
  if (!hasDom) return;
  globalThis.fetch = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
  // #20 is a contributor's PR waiting on the person; #7 is the person's own, green and approved.
  const model = { ...MODEL, pulls: MODEL.pulls.map((p) => (p.number === 20 ? { ...p, mine: false, requested: true, author: 'bob-tully', review: 'review_required' as const, approved_by: null } : p)) };
  const controls = (inside: string) =>
    [...$(inside)!.children].map((el) => ['merge', 'approve', 'review', 'hide', 'close'].find((verb) => (el as HTMLElement).hasAttribute(`data-pr-${verb}`)) ?? el.className);
  const { redraw } = draw({ model, phone: true, mode: 'page' });
  click($('[data-pr-select="select"]')!);
  click(tile(key(20, 'northwind/web')));
  expect(controls('.ib-prs-pickrow')).toEqual(['review', 'hide', 'close']);
  click(tile(key(7)));
  expect(controls('.ib-prs-pickrow')).toEqual(['merge', 'review', 'hide', 'close']);
  expect($('[data-pr-approve]')).toBeNull();

  // The same picks on a desktop: Approve 1 beside Merge 1, in the bar.
  redraw({ model, phone: false });
  expect(controls('.ib-prs-acts')).toEqual(['ib-prs-picked', 'merge', 'approve', 'review', 'hide', 'close']);
  expect($('[data-pr-approve]')!.textContent).toBe('Approve 1');
  click($('[data-pr-approve]')!);
  expect($('[data-pr-approve]')!.textContent).toBe('Confirm');

  // Narrowed to a phone while armed: no approval list or words stay on the sheet, and nothing can be confirmed.
  redraw({ model, phone: true });
  expect(controls('.ib-prs-pickrow')).toEqual(['merge', 'review', 'hide', 'close']);
  expect($('[data-pr-merge-list]')).toBeNull();
  expect($('[data-pr-merge-hint]')?.textContent ?? '').not.toContain('approve');
  // Wide again: Approve asks afresh.
  redraw({ model, phone: false });
  expect($('[data-pr-approve]')!.textContent).toBe('Approve 1');
});
