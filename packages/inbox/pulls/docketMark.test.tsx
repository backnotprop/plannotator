/**
 * The docket in the window (docket.ts, DocketMark.tsx): Reviews' rows and row menu, the Docket view's list, its line
 * over the list, the board beside it, and the PR page's toggle. What regresses:
 *  - the row menu not leading with Add to docket (then Mark reviewed), or its item writing anything but the row's open
 *    PRs with `on`; a refused write leaving the row in the docket without a word;
 *  - a row in the docket without its clipboard in the PR icon's place (the icon's slot, nothing added before it), or a
 *    row not in it with one; its name not "Docket", "Docket · Reviewed" or "Docket · New commits" as the row's Reviewed
 *    look is; the PR's state words no longer said; a stack's or a layer's row not drawn the same way;
 *  - the Docket view showing rows not in it, an empty docket saying anything but "Nothing in your docket";
 *  - the line over the list not saying "Docket · N of M reviewed";
 *  - the board beside the list not following the Docket view, or following it when another view is on;
 *  - the PR page's Docket toggle not pressed while the PR is in the docket, or not writing it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No gh: the window's fetch is stubbed.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { InboxToastModel } from '../components/Toast';
import type { Route } from '../app/route';

const hasDom = typeof document !== 'undefined';
const { ReviewsList, ReviewsMenu, reviewLinksOf } = (hasDom ? await import('./ReviewsList') : {}) as typeof import('./ReviewsList');
const { PullBar } = (hasDom ? await import('./PullLaunchpad') : {}) as typeof import('./PullLaunchpad');
const { PullScopeLine } = (hasDom ? await import('./PullFilter') : {}) as typeof import('./PullFilter');
const { useBoardInProject } = (hasDom ? await import('../prs/useSheetPulls') : {}) as typeof import('../prs/useSheetPulls');
const docket = (hasDom ? await import('./docket') : {}) as typeof import('./docket');
const marks = (hasDom ? await import('./reviewedMarks') : {}) as typeof import('./reviewedMarks');
const { reviewsOfPulls } = (hasDom ? await import('./reviewsTestState') : {}) as typeof import('./reviewsTestState');
const { reviewRowsIn } = (hasDom ? await import('./reviewsModel') : {}) as typeof import('./reviewsModel');

const head = (n: number) => String(n).padStart(40, 'a');
const key = (n: number) => `github.com/harbor/api#${n}`;
const IN = { at: '2026-12-02T10:00:00.000Z' };

function pull(number: number, fields: Partial<InboxPull> = {}): InboxPull {
  const repo = 'harbor/api';
  return {
    key: key(number),
    platform: 'github',
    host: 'github.com',
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title: `Change ${number}`,
    author: 'bob-tully',
    mine: false,
    requested: true,
    state: 'open',
    base: 'main',
    head: `b${number}`,
    head_repo: repo,
    head_sha: head(number),
    additions: number,
    deletions: 1,
    files: 1,
    review: null,
    approved_by: null,
    reviewers: ['charlie-dunn'],
    checks: 'success',
    conflicts: false,
    updated_at: '2026-12-02T09:00:00.000Z',
    merged_at: null,
    ...fields,
  };
}

const MODEL: InboxPullsAnswer = {
  fetched_at: '2026-12-02T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }],
  pulls: [pull(7), pull(8), pull(9, { mine: true, requested: false, review: 'approved' })],
  links: {},
  projects: { 'github.com/harbor/api': ['prj_harbor'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
  hidden: [],
};

let sent: { url: string; body: Record<string, unknown>; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
let toasts: Omit<InboxToastModel, 'id'>[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  sent = [];
  toasts = [];
  docket.forgetDocket();
  marks.forgetReviewedMarks();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({});
    const body = JSON.parse(String(init?.body ?? '{}'));
    return new Promise<Response>((resolve) => {
      sent.push({ url: String(url), body, answer: (status, answer) => resolve(Response.json(answer, { status })) });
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
  docket.forgetDocket();
  marks.forgetReviewedMarks();
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<div className="pn-inbox">{node}</div>));
}

const answer = hasDom ? reviewsOfPulls(MODEL) : null;
const rowOf = (n: number) => answer!.rows.find((r) => r.pull_keys.includes(key(n)))!;
const rowEl = (n: number) => $(`[data-reviews-row="${rowOf(n).id}"]`);
const shownKeys = () => $$('[data-reviews-row]').map((el) => answer!.rows.find((r) => r.id === el.getAttribute('data-reviews-row'))!.pull_keys.join());

/** The list in a view, drawn again by the test as the page would on each change. */
function Reviews({ filter }: { filter: 'all' | 'docket' }) {
  const shown = docket.useDocket();
  const rows = reviewRowsIn(answer!, null, filter, shown);
  return (
    <ReviewsMenu className="ib-lbody" rows={answer!.rows} links={reviewLinksOf(MODEL, answer!)} phone={false} onTarget={() => {}} onHide={() => {}} onMarkReviewed={() => {}} onDocket={(pulls, on) => void docket.changeDocketWithToast(pulls, on, (toast) => toasts.push(toast))}>
      <ReviewsList answer={answer!} model={MODEL} rows={rows} filter={filter} projectNames={new Map()} selected={null} phone={false} onOpen={() => {}} onNew={() => {}} />
    </ReviewsMenu>
  );
}

const openMenu = (n: number) =>
  act(async () => {
    rowEl(n)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
  });

/** A row's PR-icon slot: the docket's mark in it (in place of the PR's icon), else null. */
const slotMark = (row: Element) => row.querySelector('.ib-rvr-l1 > .ib-rvr-mark > [data-docket-mark]');

test('the row menu leads with Add to docket; a press puts the row in at once, its mark in the PR icon’s place, and sends its PR', async () => {
  if (!hasDom) return;
  mount(<Reviews filter="all" />);
  expect($('[data-docket-mark]')).toBeNull();
  await openMenu(7);
  expect($$('[data-reviews-menu] [role="menuitem"]').map((item) => item.textContent)).toEqual(['Add to docket', 'Mark reviewed', 'Hide pull request']);
  expect($('[data-reviews-docket="off"]')).toBeNull();
  await act(async () => $('[data-reviews-docket="on"]')!.click());
  // In the PR icon's slot, in its place (nothing before the slot); named, the PR's state still said; the other rows have none.
  const line = rowEl(7)!.querySelector('.ib-rvr-l1')!;
  expect(line.firstElementChild!.classList.contains('ib-rvr-mark')).toBe(true);
  expect(slotMark(rowEl(7)!)!.getAttribute('aria-label')).toBe('Docket');
  expect(line.querySelector('.ib-rvr-mark')!.getAttribute('aria-hidden')).toBeNull();
  expect(line.querySelector('.ib-rvr-mark [data-card-mark-kind="pr"]')).toBeNull();
  expect(line.textContent).toContain('Open pull request');
  expect(rowEl(8)!.querySelector('[data-docket-mark]')).toBeNull();
  expect(rowEl(8)!.querySelector('.ib-rvr-mark [data-card-mark-kind="pr"]')).not.toBeNull();
  expect(sent.map((s) => [new URL(s.url, 'http://x').pathname, s.body.keys, s.body.on])).toEqual([['/api/inbox/pulls/docket', [key(7)], true]]);
  await act(async () => sent[0]!.answer(200, { docket: { [key(7)]: IN } }));
  await settle();

  await openMenu(7);
  expect($$('[data-reviews-menu] [role="menuitem"]').map((item) => item.textContent)).toEqual(['Remove from docket', 'Mark reviewed', 'Hide pull request']);
  await act(async () => $('[data-reviews-docket="off"]')!.click());
  expect(rowEl(7)!.querySelector('[data-docket-mark]')).toBeNull();
  expect(sent[1]!.body).toMatchObject({ keys: [key(7)], on: false });
});

test('a docket row also marked: the clipboard keeps the place, the Reviewed look a dot on it, named with both words', async () => {
  if (!hasDom) return;
  await act(async () => docket.takeDocket({ [key(7)]: IN, [key(8)]: IN }));
  // 7 marked at its head now (Reviewed); 8 marked at an older head (New commits).
  const mark = (sha: string) => ({ at: IN.at, sha });
  await act(async () => marks.takeReviewedMarks({ [key(7)]: mark(head(7)), [key(8)]: mark('f'.repeat(40)) }));
  mount(<Reviews filter="all" />);
  for (const [n, look, word] of [[7, 'reviewed', 'Docket · Reviewed'], [8, 'new_commits', 'Docket · New commits']] as const) {
    const front = slotMark(rowEl(n)!)!;
    expect(front.getAttribute('aria-label')).toBe(word);
    expect(front.querySelector('[data-docket-dot]')!.getAttribute('data-docket-dot')).toBe(look);
    // One mark in the slot: the Reviewed mark's own check is not drawn beside it.
    expect(rowEl(n)!.querySelector('.ib-rvr-rv')).toBeNull();
    expect(rowEl(n)!.getAttribute('data-reviewed-look')).toBe(look);
  }
  // Out of the docket: its Reviewed look's own mark is back in the slot.
  await act(async () => docket.takeDocket({ [key(7)]: IN }));
  expect(rowEl(8)!.querySelector('[data-docket-mark]')).toBeNull();
  expect(rowEl(8)!.querySelector('.ib-rvr-mark .ib-rvr-rv')!.getAttribute('aria-label')).toBe('New commits');
});

test('a refused change takes the row back out, and the toast says the server words', async () => {
  if (!hasDom) return;
  mount(<Reviews filter="all" />);
  await openMenu(8);
  await act(async () => $('[data-reviews-docket="on"]')!.click());
  expect(rowEl(8)!.querySelector('[data-docket-mark]')).not.toBeNull();
  await act(async () => sent[0]!.answer(409, { error: 'Code review is off.', code: 'code_review_off' }));
  await settle();
  expect(rowEl(8)!.querySelector('[data-docket-mark]')).toBeNull();
  expect(toasts.map((t) => [t.icon, t.lead])).toEqual([['warn', 'Code review is off.']]);
});

test('the Docket view shows only the rows in the docket; with none, "Nothing in your docket"', async () => {
  if (!hasDom) return;
  mount(<Reviews filter="docket" />);
  expect($$('[data-reviews-row]')).toHaveLength(0);
  expect($('[data-pulls-empty="view-docket"]')!.textContent).toBe('Nothing in your docket');
  await act(async () => docket.takeDocket({ [key(7)]: IN, [key(8)]: IN }));
  expect(shownKeys().sort()).toEqual([key(7), key(8)]);
  expect($$('[data-reviews-row] [data-docket-mark]')).toHaveLength(2);
});

test('while Others is still being read, the Docket view says it is reading, not "Nothing in your docket"', () => {
  if (!hasDom) return;
  const reading: InboxPullsAnswer = { ...MODEL, hosts: [{ ...MODEL.hosts[0]!, others_pending: true }] };
  mount(<ReviewsList answer={answer!} model={reading} rows={[]} filter="docket" projectNames={new Map()} selected={null} phone={false} onOpen={() => {}} onNew={() => {}} />);
  expect($('[data-pulls-empty="reading"]')).not.toBeNull();
  expect($('[data-pulls-empty="view-docket"]')).toBeNull();
});

test('a stack with one layer in the docket: the stack row has the mark in its icon’s place; unfolded, only that layer row has its own', async () => {
  if (!hasDom) return;
  const stackedModel: InboxPullsAnswer = { ...MODEL, pulls: [pull(20), pull(21, { base: 'b20' })] };
  const stackedAnswer = reviewsOfPulls(stackedModel);
  const stackRow = stackedAnswer.rows.find((r) => r.pull_keys.includes(key(21)))!;
  expect(stackRow.pull_keys.sort()).toEqual([key(20), key(21)]);
  await act(async () => docket.takeDocket({ [key(21)]: IN }));
  mount(<ReviewsList answer={stackedAnswer} model={stackedModel} rows={stackedAnswer.rows} filter="all" projectNames={new Map()} selected={null} phone={false} onOpen={() => {}} onNew={() => {}} />);
  const stackEl = $(`[data-reviews-row="${stackRow.id}"]`)!;
  expect(slotMark(stackEl)!.getAttribute('aria-label')).toBe('Docket');
  // The stack's words are still said after it.
  expect(stackEl.querySelector('.ib-rvr-l1')!.textContent).toContain('A stack of 2 pull requests');
  await act(async () => $(`[data-reviews-stack-toggle="${stackRow.id}"]`)!.click());
  const layer = (n: number) => $(`[data-reviews-layer="${key(n)}"]`)!;
  // A layer's row: the mark in its PR icon's slot, the tree line before it untouched; the other layer keeps its PR icon.
  expect(layer(21).classList.contains('ib-rvr-child')).toBe(true);
  expect(slotMark(layer(21))!.getAttribute('aria-label')).toBe('Docket');
  expect(layer(21).querySelector('.ib-rvr-l1')!.textContent).toContain('Open pull request');
  expect(layer(20).querySelector('[data-docket-mark]')).toBeNull();
  expect(layer(20).querySelector('.ib-rvr-mark [data-card-mark-kind="pr"]')).not.toBeNull();
});

test('the line over the Docket view: "Docket · N of M reviewed" and its ×', () => {
  if (!hasDom) return;
  let cleared = 0;
  mount(<PullScopeLine filter="docket" projectName={null} docket={{ reviewed: 3, of: 7 }} triggerRef={{ current: null }} onClear={() => cleared++} />);
  expect($('[data-pulls-scope]')!.textContent).toBe('Docket· 3 of 7 reviewed');
  act(() => $('[data-pulls-filter-clear]')!.click());
  expect(cleared).toBe(1);
});

test('the board beside the list follows the Docket view, the stack whole, and no other view', async () => {
  if (!hasDom) return;
  const stacked: InboxPullsAnswer = { ...MODEL, pulls: [...MODEL.pulls, pull(20), pull(21, { base: 'b20' })] };
  let route: Pick<Route, 'page' | 'project' | 'reviews' | 'view'> = { page: 'reviews', project: null, view: 'docket' };
  function Board() {
    const board = useBoardInProject(stacked, route as Route, new Map(), []);
    return <p data-board={board.docket ? 'docket' : 'all'}>{board.board!.pulls.map((p) => p.number).join(',')}</p>;
  }
  await act(async () => docket.takeDocket({ [key(7)]: IN, [key(21)]: IN }));
  mount(<Board />);
  expect($('[data-board]')!.textContent).toBe('7,20,21');
  expect($('[data-board]')!.getAttribute('data-board')).toBe('docket');
  // Beside a thread opened from the Docket view.
  route = { page: 'inbox', project: null, reviews: { project: null, view: 'docket' } };
  act(() => root!.render(<Board />));
  expect($('[data-board]')!.textContent).toBe('7,20,21');
  route = { page: 'reviews', project: null, view: 'mine' };
  act(() => root!.render(<Board />));
  expect($('[data-board]')!.textContent).toBe('7,8,9,20,21');
});

test("the PR page's Docket toggle: pressed while the PR is in the docket; pressing puts it in and takes it out", async () => {
  if (!hasDom) return;
  const stack = rowOf(7).stacks[0]!;
  mount(<PullBar stack={stack} pr={pull(7)} phone={false} stacked={false} onClose={() => {}} />);
  const toggle = () => $('[data-pulls-docket]')!;
  expect(toggle().textContent).toBe('Docket');
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  // Beside Reviewed, before it.
  expect(toggle().nextElementSibling!.hasAttribute('data-pulls-reviewed')).toBe(true);
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-pressed')).toBe('true');
  expect(sent[0]!.body).toMatchObject({ keys: [key(7)], on: true });
  await act(async () => sent[0]!.answer(200, { docket: { [key(7)]: IN } }));
  await settle();
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  expect(sent[1]!.body).toMatchObject({ keys: [key(7)], on: false });
});
