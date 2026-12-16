/**
 * A bulk Merge from Reviews' picks in the real page (PullsPage), in the Docket view and in All, with the server's
 * answers arriving during it (mergedHere.ts `useHeldWhileMerging`). What regresses:
 *  - an answer that arrives while the rows are held (the server learnt of the merge and says so by an event) taking a
 *    merged row away early, all at once: the Docket view keeps only open PRs in the docket, so it would;
 *  - the Docket line's count or the view's empty state saying something other than the rows on screen;
 *  - the board beside the list (useBoardInProject) dropping the merged PRs before the list does;
 *  - the page leaving during the hold dropping the read, so the list stays as it was;
 *  - a long run, or a merge never answered, holding the list past the cap;
 *  - a read between Confirm and the first answer leaving the held rows looking open.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No gh: the window's fetch is stubbed.
 */
import { afterEach, beforeEach, expect, jest, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { PullFilter } from './model';
import type { PullsPageProps } from './PullsPage';
import type { PullsState } from './usePulls';
import type { Route } from '../app/route';

const hasDom = typeof document !== 'undefined';
const { PullsPage } = (hasDom ? await import('./PullsPage') : {}) as typeof import('./PullsPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { forgetBulkRuns, CONFIRM_PAUSE_MS } = (hasDom ? await import('../prs/bulkActions') : {}) as typeof import('../prs/bulkActions');
const { forgetMergedHere, MERGED_TIMING } = (hasDom ? await import('./mergedHere') : {}) as typeof import('./mergedHere');
const { forgetDocket, takeDocket } = (hasDom ? await import('./docket') : {}) as typeof import('./docket');
const { useBoardInProject } = (hasDom ? await import('../prs/useSheetPulls') : {}) as typeof import('../prs/useSheetPulls');
const { reviewsOfPulls } = (hasDom ? await import('./reviewsTestState') : {}) as typeof import('./reviewsTestState');
const { HOLD_TIMING } = (hasDom ? await import('./heldReviews') : {}) as typeof import('./heldReviews');
const minMs = HOLD_TIMING?.minMs;

const REPO = 'harbor/api';
const key = (n: number) => `github.com/${REPO}#${n}`;

function pull(number: number, merged = false): InboxPull {
  return {
    key: key(number),
    platform: 'github',
    host: 'github.com',
    repo: REPO,
    number,
    url: `https://github.com/${REPO}/pull/${number}`,
    title: `Change ${number}`,
    author: 'bob-tully',
    mine: false,
    requested: true,
    state: merged ? 'merged' : 'open',
    base: 'main',
    head: `b${number}`,
    head_repo: REPO,
    head_sha: String(number).padStart(40, 'a'),
    additions: number,
    deletions: 1,
    files: 1,
    review: null,
    approved_by: null,
    reviewers: ['charlie-dunn'],
    checks: 'success',
    conflicts: false,
    updated_at: `2026-12-02T09:0${number}:00.000Z`,
    merged_at: merged ? '2026-12-02T12:00:00.000Z' : null,
  };
}

const modelOf = (pulls: InboxPull[]): InboxPullsAnswer => ({
  fetched_at: '2026-12-02T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }],
  pulls,
  links: {},
  projects: { [`github.com/${REPO}`]: ['prj_harbor'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
  hidden: [],
});
const MODEL = modelOf([pull(7), pull(8), pull(9)]);
const AT = '2026-12-01T09:00:00.000Z';
const docketOf = (...numbers: number[]) => Object.fromEntries(numbers.map((n) => [key(n), { at: AT }]));

let sent: { key: string; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
let reads = 0;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedAnimate: typeof HTMLElement.prototype.animate;

beforeEach(() => {
  if (!hasDom) return;
  sent = [];
  reads = 0;
  HOLD_TIMING.minMs = 0;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST' || !String(url).includes('merge')) return Response.json({});
    const body = JSON.parse(String(init?.body ?? '{}'));
    return new Promise<Response>((resolve) => sent.push({ key: body.key, answer: (status, answer) => resolve(Response.json(answer, { status })) }));
  }) as unknown as typeof fetch;
  savedAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = (() => ({ cancel() {} }) as Animation) as typeof HTMLElement.prototype.animate;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  HTMLElement.prototype.animate = savedAnimate;
  jest.useRealTimers();
  HOLD_TIMING.minMs = minMs!;
  forgetBulkRuns();
  forgetMergedHere();
  forgetDocket();
  setSystemTime();
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
const tick = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
const rowId = (n: number) => reviewsOfPulls(MODEL).rows.find((r) => r.pull_keys.includes(key(n)))!.id;
const rowEl = (n: number) => $(`[data-reviews-row="${rowId(n)}"]`);
const shownRows = () => $$('[data-reviews-row]').map((el) => el.getAttribute('data-reviews-row'));
const mergedLook = (n: number) => !!rowEl(n)?.querySelector('.ib-rvr-mark > [data-card-mark="merged"]');
const click = (el: Element, init: MouseEventInit = {}) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
const bulk = (name: string) => $(`[data-reviews-pick-bar] [data-reviews-bulk="${name}"]`);

/** The board beside the list, as App draws it: what it holds, and how many PRs it shows. */
function Board({ model, view }: { model: InboxPullsAnswer | null; view: PullFilter }) {
  const route = { page: 'reviews', project: null, view } as Pick<Route, 'page' | 'project' | 'reviews' | 'view'>;
  const { board } = useBoardInProject(model, route, new Map(), []);
  return <div data-test-board={board ? board.pulls.length : -1} />;
}

/** The page as App draws it, its state the latest answer: `answer` lands one (a read, or an event's), `refresh` reads. */
function draw(filter: PullFilter, readTo: () => InboxPullsAnswer, slow = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  let model = MODEL;
  let loading = false;
  const state = (): PullsState => ({
    model,
    reviews: reviewsOfPulls(model),
    error: null,
    loading,
    refresh: () => {
      reads += 1;
      if (!slow) return land(readTo());
      // The forge is asked: the answer lands when the test says (`landRead`).
      loading = true;
      render();
    },
    reload: () => {},
    reloadRows: () => {},
  });
  const props = (): PullsPageProps => ({
    state: state(),
    stackId: null,
    project: null,
    filter,
    projects: [],
    projectNames: new Map(),
    phone: false,
    onNew: () => {},
    onOpenStack: () => {},
    onScope: () => {},
    onReview: () => {},
    onOpenThread: () => {},
    onNewReview: () => {},
  });
  const render = () =>
    act(() =>
      root!.render(
        <div className="pn-inbox">
          <SidebarProvider>
            <PullsPage {...props()} />
            <Board model={model} view={filter} />
          </SidebarProvider>
        </div>,
      ),
    );
  // As usePulls takes an answer: the docket the server says first, then the rows.
  let drawn = true;
  const land = (next: InboxPullsAnswer, docket?: Record<string, { at: string }>) => {
    if (docket) takeDocket(docket);
    model = next;
    if (drawn) render();
  };
  render();
  /** The page leaves the window (an answer after it lands in App's state only). */
  const leave = () => {
    drawn = false;
    act(() => root!.unmount());
    root = null;
  };
  /** An answer arrives by itself (an event's read), and the list has its turn to take it (`minMs` 0 here). */
  const arrive = (next: InboxPullsAnswer, docket?: Record<string, { at: string }>) => {
    land(next, docket);
    tick(0);
  };
  /** A slow read's answer lands. */
  const landRead = () => {
    loading = false;
    arrive(readTo());
  };
  return { arrive, leave, landRead };
}

/** Pick these rows (⌘ and a click, then clicks), press Merge, wait, and Confirm. */
async function mergePicked(...rows: number[]) {
  click(rowEl(rows[0]!)!, { metaKey: true });
  for (const n of rows.slice(1)) click(rowEl(n)!);
  click(bulk('merge')!);
  setSystemTime(new Date(Date.now() + CONFIRM_PAUSE_MS));
  click(bulk('merge')!);
  await settle();
}
const answerMerged = async (i: number) => {
  await act(async () => sent[i]!.answer(200, { ok: true, key: sent[i]!.key, method: 'merge', url: '' }));
  await settle();
};
const MARGIN = 250;
const boardCount = () => Number($('[data-test-board]')!.getAttribute('data-test-board'));

test('Docket view: every picked row turns merged and stays, with the count and the board, until the hold ends, whatever answers arrive meanwhile', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  takeDocket(docketOf(7, 8, 9));
  const allMerged = modelOf([pull(7, true), pull(8, true), pull(9, true)]);
  const { arrive } = draw('docket', () => allMerged);
  await settle();
  expect(shownRows()).toHaveLength(3);
  expect(boardCount()).toBe(3);
  await mergePicked(7, 8, 9);
  expect(sent).toHaveLength(1);

  await answerMerged(0);
  const first = Number(sent[0]!.key.split('#')[1]);
  expect(mergedLook(first)).toBe(true);
  // The server learnt of it and says so: merged, and gone from the docket. The row stays, merged.
  arrive(modelOf([7, 8, 9].map((n) => pull(n, n === first))), docketOf(...[7, 8, 9].filter((n) => n !== first)));
  expect(shownRows()).toHaveLength(3);
  expect(mergedLook(first)).toBe(true);

  await answerMerged(1);
  await answerMerged(2);
  arrive(allMerged, {});
  expect(shownRows()).toHaveLength(3);
  // Answered together, the rows turn a beat apart.
  tick(2 * MERGED_TIMING.staggerMs);
  expect([7, 8, 9].every(mergedLook)).toBe(true);
  // What is said over the list agrees with the rows on screen; no empty view under them; the board keeps them.
  expect($('[data-pulls-scope-docket]')!.getAttribute('data-pulls-scope-docket')).toBe('0/3');
  expect($('[data-pulls-empty]')).toBeNull();
  expect(boardCount()).toBe(3);

  // The hold counts from the last answer (the clock runs on a little between it and the run's end: a margin).
  tick(MERGED_TIMING.holdMs - MARGIN);
  expect(reads).toBe(0);
  expect(shownRows()).toHaveLength(3);
  // The rows leave in the same drawing as the Docket line and the board change (never "3 gone" over the rows).
  tick(MARGIN);
  expect(reads).toBe(1);
  expect(shownRows()).toHaveLength(0);
  expect($('[data-pulls-empty="view-docket"]')).not.toBeNull();
  expect($('[data-pulls-scope-docket]')).toBeNull();
  expect(boardCount()).toBe(0);
  tick(10_000);
  expect(reads).toBe(1);
});

test('All: an answer during the hold that no longer lists the merged PRs leaves the rows, merged, until it ends', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  const rest = modelOf([pull(9)]);
  const { arrive } = draw('all', () => rest);
  await settle();
  await mergePicked(7, 8);
  await answerMerged(0);
  arrive(modelOf([sent[0]!.key === key(7) ? pull(8) : pull(7), pull(9)]));
  await answerMerged(1);
  arrive(rest);
  tick(MERGED_TIMING.staggerMs);
  expect(shownRows().sort()).toEqual([rowId(7), rowId(8), rowId(9)].sort());
  expect(mergedLook(7) && mergedLook(8)).toBe(true);

  tick(MERGED_TIMING.holdMs - MARGIN);
  expect(reads).toBe(0);
  expect(shownRows()).toHaveLength(3);
  tick(MARGIN);
  tick(0);
  expect(reads).toBe(1);
  expect(shownRows()).toEqual([rowId(9)]);
});

test('the page leaving during the hold reads the list then, once', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  takeDocket(docketOf(7, 8, 9));
  const { leave } = draw('docket', () => modelOf([pull(7, true), pull(8), pull(9)]));
  await settle();
  await mergePicked(7);
  await answerMerged(0);
  expect(reads).toBe(0);
  leave();
  expect(reads).toBe(1);
  tick(10_000);
  expect(reads).toBe(1);
});

test('a run whose last merge is never answered: the hold ends at its cap, the list and board read once', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  let rest: InboxPullsAnswer = MODEL;
  const { arrive } = draw('all', () => rest);
  await settle();
  expect(boardCount()).toBe(3);
  await mergePicked(7, 8, 9);
  await answerMerged(0);
  await answerMerged(1);
  const left = [7, 8, 9].find((n) => !sent.slice(0, 2).some((s) => s.key === key(n)))!;
  rest = modelOf([pull(left)]);
  arrive(rest);
  expect(shownRows()).toHaveLength(3);
  expect(boardCount()).toBe(3);

  // The third merge never answers: no 1.2 s after a last answer comes, but the cap from the first answer does.
  tick(MERGED_TIMING.capMs - MARGIN);
  expect(reads).toBe(0);
  expect(shownRows()).toHaveLength(3);
  tick(MARGIN);
  tick(0);
  expect(reads).toBe(1);
  expect(shownRows()).toEqual([rowId(left)]);
  expect(boardCount()).toBe(1);
  tick(20_000);
  expect(reads).toBe(1);
});

test('the page leaving mid-run, no read waiting yet, ends the hold and reads once', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  const { leave } = draw('all', () => MODEL);
  await settle();
  await mergePicked(7, 8);
  await answerMerged(0);
  expect(sent).toHaveLength(2);
  leave();
  expect(reads).toBe(1);
  tick(20_000);
  expect(reads).toBe(1);
});

test('a read during the hold still listing the merged PRs: they stay merged until the read after the hold lands, then a read decides', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  const listed = () => modelOf([pull(7), pull(8), pull(9)]);
  let readTo = () => modelOf([pull(9)]);
  const { arrive, landRead } = draw('all', () => readTo(), true);
  await settle();
  await mergePicked(7, 8);
  await answerMerged(0);
  await answerMerged(1);
  // An event's read: the forge does not know yet, the same PRs (new objects) still open.
  arrive(listed());
  tick(MERGED_TIMING.staggerMs);
  expect(mergedLook(7) && mergedLook(8)).toBe(true);

  // The hold ends and the list asks the forge: until it answers, the rows stay merged, never an open row.
  tick(MERGED_TIMING.holdMs + MARGIN);
  expect(reads).toBe(1);
  expect(shownRows()).toHaveLength(3);
  expect(mergedLook(7) && mergedLook(8)).toBe(true);
  expect(rowEl(7)!.querySelector('.ib-pick-mark')).toBeNull();

  // Its answer lands with the forge still saying open: the read decides.
  readTo = listed;
  landRead();
  expect(shownRows()).toHaveLength(3);
  expect(mergedLook(7) || mergedLook(8)).toBe(false);
});

test('a read landing between Confirm and the first answer: the held rows still turn merged', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  const { arrive } = draw('all', () => MODEL);
  await settle();
  await mergePicked(7, 8);
  // The same PRs, read again (new objects), before any merge is answered.
  arrive(modelOf([pull(7), pull(8), pull(9)]));
  await answerMerged(0);
  const first = Number(sent[0]!.key.split('#')[1]);
  expect(mergedLook(first)).toBe(true);
  await answerMerged(1);
  tick(MERGED_TIMING.staggerMs);
  expect(mergedLook(7) && mergedLook(8)).toBe(true);
  tick(MERGED_TIMING.holdMs);
  expect(reads).toBe(1);
});
