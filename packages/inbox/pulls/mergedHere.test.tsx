/**
 * A bulk Merge from Reviews' picks, as each row merges and after (mergedHere.ts, mergedTurn.ts, reviewPicks.tsx). What
 * regresses:
 *  - the list read again at once after the run, so the rows that merged leave before anyone sees them merged; or read
 *    never (a timer lost, or dropped as the page goes, leaving the list stale), or twice; the person's refresh made to wait;
 *  - a row that merged here still pickable while picking goes on (a click or Select all picking a row with no box);
 *  - the turn into merged moving anything under reduced motion, or rows answered together turning all at once.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No gh: the window's fetch is stubbed.
 */
import { afterEach, beforeEach, expect, jest, setSystemTime, test } from 'bun:test';
import { act, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ReviewsList, ReviewsMenu, reviewLinksOf } = (hasDom ? await import('./ReviewsList') : {}) as typeof import('./ReviewsList');
const { ReviewsPickBar } = (hasDom ? await import('./ReviewsPickBar') : {}) as typeof import('./ReviewsPickBar');
const { ReviewPicksContext, useReviewPicks } = (hasDom ? await import('./reviewPicks') : {}) as typeof import('./reviewPicks');
const { forgetBulkRuns, CONFIRM_PAUSE_MS } = (hasDom ? await import('../prs/bulkActions') : {}) as typeof import('../prs/bulkActions');
const { forgetMergedHere, useReadAfterHold, MERGED_TIMING, noteMergedHere, useMergedHereMarks, mergedHoldLeft } = (hasDom ? await import('./mergedHere') : {}) as typeof import('./mergedHere');
const { reviewsOfPulls } = (hasDom ? await import('./reviewsTestState') : {}) as typeof import('./reviewsTestState');
const { HOLD_TIMING } = (hasDom ? await import('./heldReviews') : {}) as typeof import('./heldReviews');
const minMs = HOLD_TIMING?.minMs;

const head = (n: number) => String(n).padStart(40, 'a');
const key = (n: number) => `github.com/harbor/api#${n}`;

function pull(number: number): InboxPull {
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
    updated_at: `2026-12-02T09:0${number}:00.000Z`,
    merged_at: null,
  };
}

const MODEL: InboxPullsAnswer = {
  fetched_at: '2026-12-02T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }],
  pulls: [pull(7), pull(8), pull(9)],
  links: {},
  projects: { 'github.com/harbor/api': ['prj_harbor'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
  hidden: [],
};
/** What the forge says once the list is read again: what merged is gone from the open list. */
let afterRead: InboxPullsAnswer = MODEL;

let sent: { body: Record<string, unknown>; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
let reads = 0;
let opened: string[] = [];
let animations: { el: HTMLElement; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
let reduce = false;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedAnimate: typeof HTMLElement.prototype.animate;
let savedMatchMedia: typeof window.matchMedia;

beforeEach(() => {
  if (!hasDom) return;
  sent = [];
  reads = 0;
  opened = [];
  animations = [];
  reduce = false;
  afterRead = MODEL;
  // The list takes a new read's order at once (heldReviews.ts), so what leaves is gone as soon as it is read.
  HOLD_TIMING.minMs = 0;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({});
    const body = JSON.parse(String(init?.body ?? '{}'));
    return new Promise<Response>((resolve) => sent.push({ body, answer: (status, answer) => resolve(Response.json(answer, { status })) }));
  }) as unknown as typeof fetch;
  savedAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    animations.push({ el: this, keyframes, options });
    return { cancel() {} } as Animation;
  } as typeof HTMLElement.prototype.animate;
  savedMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({ media: query, matches: query.includes('prefers-reduced-motion: reduce') && reduce, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  HTMLElement.prototype.animate = savedAnimate;
  window.matchMedia = savedMatchMedia;
  jest.useRealTimers();
  HOLD_TIMING.minMs = minMs!;
  forgetBulkRuns();
  forgetMergedHere();
  setSystemTime();
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
/** Promises only: the fake clock moves when a test says so. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
const rowId = (n: number) => reviewsOfPulls(MODEL).rows.find((r) => r.pull_keys.includes(key(n)))!.id;
const rowEl = (n: number) => $(`[data-reviews-row="${rowId(n)}"]`);
const click = (el: Element, init: MouseEventInit = {}) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
const bulk = (name: string) => $(`[data-reviews-pick-bar] [data-reviews-bulk="${name}"]`);
const picked = () => $$('[data-reviews-row][aria-pressed="true"]').map((el) => el.getAttribute('data-reviews-row'));
/** A row drawn merged: the merged PR icon in its mark's place, no box. */
const mergedLook = (n: number) => !!rowEl(n)?.querySelector('.ib-rvr-mark > [data-card-mark="merged"]') && !rowEl(n)!.querySelector('.ib-pick-mark');
const tick = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

/** The page's list, its picks and its reads as PullsPage wires them: a read takes what the forge says now. */
function Page() {
  const [model, setModel] = useState(MODEL);
  const col = useRef<HTMLElement>(null);
  const shown = useMemo(() => reviewsOfPulls(model), [model]);
  const picks = useReviewPicks(shown.rows, 'all', col);
  const readAfter = useReadAfterHold(() => {
    reads += 1;
    setModel(afterRead);
  });
  return (
    <section ref={col} className="ib-listcol ib-narrow ib-prlist" data-reviews-picking={picks.view.on ? '' : undefined}>
      {picks.view.on && <ReviewsPickBar picks={picks} model={model} phone={false} onRan={readAfter.later} onHide={async () => true} />}
      <button type="button" data-test-refresh="" onClick={readAfter.now} />
      <ReviewsMenu className="ib-lbody" rows={shown.rows} links={reviewLinksOf(model, shown)} phone={false} onTarget={() => {}} onHide={() => {}} onMarkReviewed={() => {}} onDocket={() => {}} onSelect={picks.start} onClickCapture={picks.onClickCapture}>
        <ReviewPicksContext.Provider value={picks.view}>
          <ReviewsList answer={shown} model={model} rows={shown.rows} filter="all" projectNames={new Map()} selected={null} phone={false} onOpen={(row) => opened.push(row.id)} onNew={() => {}} />
        </ReviewPicksContext.Provider>
      </ReviewsMenu>
    </section>
  );
}

function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<div className="pn-inbox"><Page /></div>));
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
  await act(async () => sent[i]!.answer(200, { ok: true, key: sent[i]!.body.key as string, method: 'merge', url: '' }));
  await settle();
};

test('after a Merge the rows stay, merged, until the hold after the last one ends; then the list is read again and they leave', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  mount();
  await mergePicked(7, 8);
  afterRead = { ...MODEL, pulls: [pull(9)] };
  await answerMerged(0);
  await answerMerged(1);

  expect($('[data-reviews-pick-bar]')).toBeNull();
  tick(MERGED_TIMING.staggerMs);
  expect(mergedLook(7) && mergedLook(8)).toBe(true);
  expect(reads).toBe(0);
  // The hold counts from the last row's turn.
  tick(MERGED_TIMING.holdMs - 1);
  expect(reads).toBe(0);
  expect(mergedLook(7) && mergedLook(8)).toBe(true);
  tick(1);
  tick(0);
  expect(reads).toBe(1);
  expect(rowEl(7)).toBeNull();
  expect(rowEl(8)).toBeNull();
  expect(rowEl(9)).not.toBeNull();
  tick(10_000);
  expect(reads).toBe(1);
});

test('the person’s refresh during the hold reads at once, and no second read follows; leaving the page reads then, once', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  mount();
  await mergePicked(7, 8);
  afterRead = { ...MODEL, pulls: [pull(9)] };
  await answerMerged(0);
  await answerMerged(1);
  tick(300);
  click($('[data-test-refresh]')!);
  tick(0);
  expect(reads).toBe(1);
  expect(rowEl(7)).toBeNull();
  tick(10_000);
  expect(reads).toBe(1);

  // Again, and the page goes before the hold ends: it reads as it goes, and nothing after.
  act(() => root!.unmount());
  root = null;
  forgetMergedHere();
  forgetBulkRuns();
  sent = [];
  reads = 0;
  afterRead = MODEL;
  mount();
  await mergePicked(7);
  await answerMerged(0);
  act(() => root!.unmount());
  root = null;
  expect(reads).toBe(1);
  tick(10_000);
  expect(reads).toBe(1);
});

test('while picking goes on after a refusal, a row that merged here can’t be picked: not by a click, a group’s box or Select all', async () => {
  if (!hasDom) return;
  mount();
  await mergePicked(7, 8);
  await answerMerged(0);
  await act(async () => sent[1]!.answer(409, { error: 'GitHub won’t merge it now: the branch is behind its base.', code: 'pull_not_mergeable' }));
  await settle();

  // In the list's order: #8 merged, #7 refused.
  expect(sent.map((s) => s.body.key)).toEqual([key(8), key(7)]);
  expect($('[data-reviews-pick-bar]')).not.toBeNull();
  expect(mergedLook(8)).toBe(true);
  expect(picked()).toEqual([rowId(7)]);
  // A click on it opens it, as any row that can't be picked; it never joins the picks.
  click(rowEl(8)!);
  expect(opened).toEqual([rowId(8)]);
  expect(picked()).toEqual([rowId(7)]);
  expect(rowEl(8)!.hasAttribute('aria-pressed')).toBe(false);
  click($('[data-reviews-pick-bar] [data-pick-box]')!);
  expect(picked().sort()).toEqual([rowId(7), rowId(9)].sort());
  const group = rowEl(7)!.closest('[data-pulls-group]')!;
  const box = group.querySelector<HTMLElement>(':scope > .ib-pick-box')!;
  click(box);
  expect(picked()).toEqual([]);
  click(box);
  expect(picked().sort()).toEqual([rowId(7), rowId(9)].sort());
  expect(mergedLook(8)).toBe(true);
});

const turns = () => animations.filter(({ el }) => el.parentElement?.classList.contains('ib-rvr-mark')).map(({ el, keyframes, options }) => ({ row: el.closest('[data-reviews-row]')!.getAttribute('data-reviews-row'), from: keyframes[0], delay: options.delay }));

test('each row turns into merged as its answer comes, a beat after one answered with it; reduced motion: nothing moves', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  mount();
  await mergePicked(7, 8);
  await answerMerged(0);
  // In the list's order: #8 first.
  expect(turns()).toEqual([{ row: rowId(8), from: { opacity: 0, transform: 'scale(0.9)' }, delay: 0 }]);
  // The second answer at the same moment: its row turns `staggerMs` after the first, its box ticked until then.
  await answerMerged(1);
  expect(turns().map(({ row }) => row)).toEqual([rowId(8)]);
  expect(rowEl(7)!.querySelector('.ib-rvr-mark > .ib-pick-mark')).not.toBeNull();
  tick(MERGED_TIMING.staggerMs);
  expect(turns().map(({ row, delay }) => [row, delay])).toEqual([
    [rowId(8), 0],
    [rowId(7), 0],
  ]);
  expect(animations.filter(({ el }) => el.matches('[data-ship-words]'))).toHaveLength(2);

  act(() => root!.unmount());
  root = null;
  forgetMergedHere();
  forgetBulkRuns();
  sent = [];
  animations = [];
  reduce = true;
  mount();
  await mergePicked(7, 8);
  await answerMerged(0);
  await answerMerged(1);
  tick(MERGED_TIMING.staggerMs);
  expect(mergedLook(7) && mergedLook(8)).toBe(true);
  expect(animations.length).toBeGreaterThan(0);
  expect(animations.flatMap(({ keyframes }) => keyframes).some((frame) => 'transform' in frame)).toBe(false);
});

test('three merges answered at once: until the last turn, each row shows its ticked box or its merged icon, never an empty place', async () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  mount();
  await mergePicked(7, 8, 9);
  await answerMerged(0);
  await answerMerged(1);
  await answerMerged(2);
  // Every pick went: picking is over and its bar gone.
  expect($('[data-reviews-pick-bar]')).toBeNull();
  // A merged icon waiting on a delayed animation is not yet seen (it fills backwards from nothing).
  const seen = (n: number) => {
    const row = rowEl(n)!;
    if (row.querySelector('.ib-rvr-mark > .ib-pick-mark [data-on], .ib-rvr-mark > .ib-pick-mark[data-on]')) return 'box';
    const icon = row.querySelector('.ib-rvr-mark > [data-card-mark="merged"]');
    if (icon && turns().every((turn) => turn.row !== rowId(n) || !turn.delay)) return 'merged';
    return 'empty';
  };
  for (let step = 0; step <= 3 * MERGED_TIMING.staggerMs; step += 10) {
    expect([7, 8, 9].map(seen)).not.toContain('empty');
    tick(10);
  }
  expect([7, 8, 9].map(seen)).toEqual(['merged', 'merged', 'merged']);
});

test('thirty merges answered at once: each row turns within turnWaitMs of its answer, and the hold outlasts the last turn', () => {
  if (!hasDom) return;
  let marks = new Map() as ReturnType<typeof useMergedHereMarks>;
  function Probe() {
    useReadAfterHold(() => {});
    marks = useMergedHereMarks();
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Probe />));
  act(() => {
    for (let n = 100; n < 130; n += 1) noteMergedHere(pull(n));
  });
  const all = [...marks.values()];
  expect(all).toHaveLength(30);
  expect(Math.max(...all.map((mark) => mark.delay))).toBeLessThanOrEqual(MERGED_TIMING.turnWaitMs);
  // As the last row turns, the hold still has its whole time left: no row leaves still ticked.
  const lastTurn = Math.max(...all.map((mark) => mark.turnAt));
  expect(mergedHoldLeft(lastTurn)).toBeGreaterThanOrEqual(MERGED_TIMING.holdMs);
});
