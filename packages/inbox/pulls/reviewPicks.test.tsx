/**
 * Picking Reviews' rows and the picks' bar (reviewPicks.tsx, ReviewsPickBar.tsx, prs/bulkActions.ts). What regresses:
 *  - Select missing from a row's menu, or picking moving a title: the box must take the PR icon's slot, nothing added
 *    before it; a click opening a row while picking; Shift's range, a group's box or Escape not doing what the thread
 *    list's do;
 *  - Approve or Merge going on the first click, going to any route but the single action's, at any head but the one
 *    the window showed, or more than once per PR; an approval not marking the PR reviewed; the person's own PR approved;
 *  - a stack's upper layer merged before the one under it; a refusal leaving the picks, or losing its words; what went
 *    staying picked; the summary toast not counting both;
 *  - a second action, or a pick, starting while a run goes;
 *  - Close asking first, or its toast's Undo not reopening what it closed.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No gh: the window's fetch is stubbed.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act, useMemo, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { InboxToastModel } from '../components/Toast';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ReviewsList, ReviewsMenu, reviewLinksOf } = (hasDom ? await import('./ReviewsList') : {}) as typeof import('./ReviewsList');
const { ReviewsPickBar } = (hasDom ? await import('./ReviewsPickBar') : {}) as typeof import('./ReviewsPickBar');
const { ReviewPicksContext, useReviewPicks } = (hasDom ? await import('./reviewPicks') : {}) as typeof import('./reviewPicks');
const marks = (hasDom ? await import('./reviewedMarks') : {}) as typeof import('./reviewedMarks');
const docket = (hasDom ? await import('./docket') : {}) as typeof import('./docket');
const { forgetBulkRuns, CONFIRM_PAUSE_MS } = (hasDom ? await import('../prs/bulkActions') : {}) as typeof import('../prs/bulkActions');
const { forgetClosed } = (hasDom ? await import('../prs/closedUndo') : {}) as typeof import('../prs/closedUndo');
const { forgetMergedHere, MERGED_TIMING } = (hasDom ? await import('./mergedHere') : {}) as typeof import('./mergedHere');
const { reviewsOfPulls } = (hasDom ? await import('./reviewsTestState') : {}) as typeof import('./reviewsTestState');
const { HOLD_TIMING } = (hasDom ? await import('./heldReviews') : {}) as typeof import('./heldReviews');

const head = (n: number) => String(n).padStart(40, 'a');
const key = (n: number) => `github.com/harbor/api#${n}`;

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
    updated_at: `2026-12-02T09:0${number}:00.000Z`,
    merged_at: null,
    ...fields,
  };
}

// #5 and #6 are a stack (#6 on #5's branch); #7 and #8 ask for the person's review; #9 is the person's own.
const MODEL: InboxPullsAnswer = {
  fetched_at: '2026-12-02T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }],
  pulls: [pull(5), pull(6, { base: 'b5' }), pull(7), pull(8), pull(9, { mine: true, requested: false, review: 'approved' })],
  links: {},
  projects: { 'github.com/harbor/api': ['prj_harbor'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
  hidden: [],
};

let sent: { path: string; body: Record<string, unknown>; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
let toasts: Omit<InboxToastModel, 'id'>[] = [];
let ran = 0;
let opened: string[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  sent = [];
  toasts = [];
  ran = 0;
  opened = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({});
    const body = JSON.parse(String(init?.body ?? '{}'));
    return new Promise<Response>((resolve) => {
      sent.push({ path: new URL(String(url), 'http://x').pathname, body, answer: (status, answer) => resolve(Response.json(answer, { status })) });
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
  marks.forgetReviewedMarks();
  docket.forgetDocket();
  forgetBulkRuns();
  forgetClosed();
  forgetMergedHere();
  setSystemTime();
});

/** The person's pause before a confirm's second press (no press within CONFIRM_PAUSE_MS of the first confirms). */
const later = () => setSystemTime(new Date(Date.now() + CONFIRM_PAUSE_MS));

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const answer = hasDom ? reviewsOfPulls(MODEL) : null;
const rowOf = (n: number) => answer!.rows.find((r) => r.pull_keys.includes(key(n)))!;
const rowEl = (n: number) => $(`[data-reviews-row="${rowOf(n).id}"]`)!;
const picked = () => $$('[data-reviews-row][aria-pressed="true"]').map((el) => answer!.rows.find((r) => r.id === el.getAttribute('data-reviews-row'))!.pull_keys.map((k) => Number(k.split('#')[1])).join('+'));
const click = (el: Element, init: MouseEventInit = {}) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
const bulk = (name: string) => $(`[data-reviews-pick-bar] [data-reviews-bulk="${name}"]`);
const failWords = (n: number) => rowEl(n).querySelector('[data-reviews-fail-words]')?.textContent?.replace(/^, /, '') ?? null;
/** A row drawn merged: the merged PR icon in its mark's place, and its words ("Merged 12:01 PM"); else null. */
const mergedLook = (n: number) => (rowEl(n).querySelector('.ib-rvr-mark [data-card-mark="merged"]') ? (rowEl(n).querySelector('[data-ship-words]')?.textContent?.replace(/^, /, '') ?? '') : null);

/** The page's list with its picks, as PullsPage wires them; `model` the list as last read. */
function Page({ model = MODEL }: { model?: InboxPullsAnswer }) {
  const col = useRef<HTMLElement>(null);
  const shown = useMemo(() => (model === MODEL ? answer! : reviewsOfPulls(model)), [model]);
  const picks = useReviewPicks(shown.rows, 'all', col);
  return (
    <section ref={col} className="ib-listcol ib-narrow ib-prlist" data-reviews-picking={picks.view.on ? '' : undefined}>
      {picks.view.on && <ReviewsPickBar picks={picks} model={model} phone={false} onToast={(toast) => toasts.push(toast)} onRan={() => (ran += 1)} onHide={async () => true} />}
      <ReviewsMenu className="ib-lbody" rows={shown.rows} links={reviewLinksOf(model, shown)} phone={false} onTarget={() => {}} onHide={() => {}} onMarkReviewed={() => {}} onDocket={() => {}} onSelect={picks.start} onClickCapture={picks.onClickCapture}>
        <ReviewPicksContext.Provider value={picks.view}>
          <ReviewsList answer={shown} model={model} rows={shown.rows} filter="all" projectNames={new Map()} selected={null} phone={false} onOpen={(row) => opened.push(row.id)} onNew={() => {}} />
        </ReviewPicksContext.Provider>
      </ReviewsMenu>
    </section>
  );
}

/** The list read again: the same page with another answer. */
const redraw = (model: InboxPullsAnswer) => act(() => root!.render(<div className="pn-inbox"><Page model={model} /></div>));

function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<div className="pn-inbox"><Page /></div>));
  // #9 (the person's own, asking no one) is in the folded Open, not reviewed: unfold it.
  const fold = $('[data-reviews-fold="not_reviewed"]')!;
  if (fold.getAttribute('aria-expanded') !== 'true') act(() => fold.click());
}

async function selectFromMenu(n: number) {
  await act(async () => {
    rowEl(n).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
  });
  await act(async () => $('[data-reviews-select]')!.click());
}

async function openMore() {
  const more = bulk('more')!;
  act(() => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.click();
  });
  await settle();
}

test('Select in a row’s menu starts picking with that row; the box takes the PR icon’s slot; a click picks, Shift a range, a group’s box its rows; Escape ends it', async () => {
  if (!hasDom) return;
  mount();
  const lineOf = (n: number) => rowEl(n).querySelector('.ib-rvr-l1')!;
  const before = [5, 7, 8, 9].map((n) => [...lineOf(n).children].map((el) => el.className));
  await act(async () => {
    rowEl(7).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
  });
  expect($$('[data-reviews-menu] [role="menuitem"]').map((item) => item.textContent)).toEqual(['Add to docket', 'Mark reviewed', 'Select', 'Hide pull request']);
  await act(async () => $('[data-reviews-select]')!.click());

  expect($('[data-reviews-pick-bar]')).not.toBeNull();
  expect(picked()).toEqual(['7']);
  // Every row's line has the same parts in the same order: the box is inside the slot, where the PR's icon was.
  expect([5, 7, 8, 9].map((n) => [...lineOf(n).children].map((el) => el.className))).toEqual(before);
  expect(lineOf(7).querySelector('.ib-rvr-mark > .ib-pick-mark')!.hasAttribute('data-on')).toBe(true);
  expect(lineOf(8).querySelector('.ib-rvr-mark > .ib-pick-mark')!.hasAttribute('data-on')).toBe(false);
  expect(lineOf(8).querySelector('[data-card-mark-kind="pr"]')).toBeNull();

  // A click picks and opens nothing; Shift and a click picks the range from the last one pressed.
  click(rowEl(7));
  expect(picked()).toEqual([]);
  click(rowEl(5));
  const order = $$('[data-reviews-row]').map((el) => el.getAttribute('data-reviews-row'));
  const last = $$('[data-reviews-row]').at(-1)!;
  click(last, { shiftKey: true });
  expect(picked()).toHaveLength(order.indexOf(last.getAttribute('data-reviews-row')) - order.indexOf(rowOf(5).id) + 1);
  expect(opened).toEqual([]);

  // A group's box: all of its rows, then none.
  const group = rowEl(7).closest('[data-pulls-group]')!;
  const box = group.querySelector<HTMLElement>(':scope > .ib-pick-box')!;
  expect(box.getAttribute('aria-label')).toBe(`Select all in ${group.getAttribute('aria-label')}`);
  click(box);
  click(box);
  expect(group.querySelectorAll('[data-reviews-row][aria-pressed="true"]')).toHaveLength(0);

  act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect($('[data-reviews-pick-bar]')).toBeNull();
  expect($('.ib-pick-mark')).toBeNull();
  click(rowEl(8));
  expect(opened).toEqual([rowOf(8).id]);
  // ⌘ and a click starts picking too.
  click(rowEl(8), { metaKey: true });
  expect(picked()).toEqual(['8']);
});

test('Approve asks once, then approves each PR through the review route at the head shown, marks it reviewed; the person’s own PR stays with the PR page’s words', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(7);
  click(rowEl(9));
  expect(bulk('approve')!.textContent).toBe('Approve');
  click(bulk('approve')!);
  expect(sent).toEqual([]);
  expect(bulk('approve')!.textContent).toBe('Confirm');
  expect($('[data-reviews-confirm="approve"] .ib-rvpick-say')!.textContent).toBe('Click again to approve 1 pull request. An approval can’t be taken back here.');
  expect($$('[data-reviews-confirm] [data-pr-merge-row]').map((li) => li.textContent)).toEqual(['#7Change 7', '#9 You can\'t approve your own pull request on GitHub.']);

  later();
  click(bulk('approve')!);
  expect(sent.map((s) => s.path)).toEqual(['/api/inbox/pulls/review']);
  expect(sent[0]!.body).toMatchObject({ key: key(7), action: 'approve', head_sha: head(7), body: '', fileComments: [] });
  await act(async () => sent[0]!.answer(200, { ok: true, prUrl: pull(7).url, submission: { status: 'complete' } }));
  await settle();

  expect(sent).toHaveLength(1);
  expect(marks.reviewedMarksNow()[key(7)]?.sha).toBe(head(7));
  expect(picked()).toEqual(['9']);
  expect(failWords(9)).toBe('You can\'t approve your own pull request on GitHub.');
  expect(rowEl(9).hasAttribute('data-reviews-failed')).toBe(true);
  expect(toasts.at(-1)).toMatchObject({ lead: 'Approved 1 pull request', detail: '#7 · 1 not approved, still selected' });
  expect(ran).toBe(1);
  // Done takes the bar away: the focus goes to the row still picked, never to the page.
  $('[data-reviews-pick-done]')!.focus();
  click($('[data-reviews-pick-done]')!);
  await settle();
  expectFocusOn(rowEl(9));
});

test('Merge goes one PR at a time at the heads shown, a stack bottom-up; refusals stay picked with the forge’s words; nothing else starts meanwhile', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(5);
  click(rowEl(7));
  click(rowEl(8));
  click(bulk('merge')!);
  expect(sent).toEqual([]);
  expect($('[data-reviews-confirm="merge"] .ib-rvpick-say')!.textContent).toBe('Click again to merge 3 pull requests. A merge can’t be undone.');
  expect($$('[data-reviews-confirm] [data-pr-merge-row="skip"]').map((li) => li.textContent)).toEqual(['#6 can’t merge now: it lands after #5.']);
  later();
  click(bulk('merge')!);

  // In the list's order (#8, #7, then the stack's #5): the first now, each next after the one before answers.
  expect(sent.map((s) => [s.path, s.body.key, s.body.head_sha, s.body.confirmed])).toEqual([['/api/inbox/pulls/merge', key(8), head(8), true]]);
  // While it runs: how far it is, no other action, Done held, and a press picks nothing.
  expect($('[data-reviews-running]')!.textContent).toBe('Merging 1 of 3…');
  expect(bulk('approve')).toBeNull();
  expect(bulk('merge')).toBeNull();
  expect($('[data-reviews-pick-done]')!.hasAttribute('disabled')).toBe(true);
  click(rowEl(9));
  expect(picked()).not.toContain('9');

  await act(async () => sent[0]!.answer(200, { ok: true, key: key(8), method: 'merge', url: '' }));
  await settle();
  expect(sent.map((s) => s.body.key)).toEqual([key(8), key(7)]);
  await act(async () => sent[1]!.answer(409, { error: 'GitHub won’t merge it now: the branch is behind its base.', code: 'pull_not_mergeable' }));
  await settle();
  await act(async () => sent[2]!.answer(200, { ok: true, key: key(5), method: 'merge', url: '' }));
  await settle();

  expect(sent.map((s) => s.body.key)).toEqual([key(8), key(7), key(5)]);
  expect(picked().sort()).toEqual(['5+6', '7']);
  expect(failWords(7)).toBe('GitHub won’t merge it now: the branch is behind its base.');
  expect(failWords(5)).toBe('#6 Not merged: it lands after #5.');
  expect(failWords(8)).toBeNull();
  // What merged shows merged; picking goes on for what stayed.
  expect(mergedLook(8)).toMatch(/^Merged /);
  expect(mergedLook(7)).toBeNull();
  expect($('[data-reviews-pick-bar]')).not.toBeNull();
  expect(toasts.at(-1)).toMatchObject({ icon: 'check', lead: 'Merged 2 pull requests', detail: '#8, #5 · 2 not merged, still selected' });
  expect(ran).toBe(1);
  // The next pick lets the words go (#8 merged here: it can't be picked).
  click(rowEl(9));
  expect(failWords(7)).toBeNull();
});

test('a Merge that takes every pick ends picking: each row shows merged (its icon and "Merged <time>") from its turn, until the list is read again', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(8);
  click(rowEl(7));
  click(bulk('merge')!);
  later();
  click(bulk('merge')!);
  await act(async () => sent[0]!.answer(200, { ok: true, key: key(8), method: 'merge', url: '' }));
  await settle();
  // The first one merged while the run goes on: it shows merged at once, the other still picked.
  expect(mergedLook(8)).toMatch(/^Merged /);
  expect(rowEl(8).querySelector('.ib-pick-mark')).toBeNull();
  expect(rowEl(7).getAttribute('aria-pressed')).toBe('true');
  await act(async () => sent[1]!.answer(200, { ok: true, key: key(7), method: 'merge', url: '' }));
  await settle();

  expect($('[data-reviews-pick-bar]')).toBeNull();
  // Answered a beat after #8, #7 keeps its ticked box until its turn.
  await act(() => new Promise((done) => setTimeout(done, MERGED_TIMING.staggerMs + 20)));
  expect($$('.ib-pick-mark')).toHaveLength(0);
  expect([7, 8].map(mergedLook).every((words) => words?.startsWith('Merged '))).toBe(true);
  expect(mergedLook(5)).toBeNull();
  expect(toasts.at(-1)).toMatchObject({ icon: 'check', lead: 'Merged 2 pull requests', detail: '#8, #7' });
  expect(ran).toBe(1);

  // The list read again (here it still says open): its answer, not the merge, decides from then on.
  redraw({ ...MODEL, pulls: MODEL.pulls.map((p) => ({ ...p })) });
  await settle();
  expect(mergedLook(7)).toBeNull();
  expect(mergedLook(8)).toBeNull();
});

test('the list read again after a Merge, without the PR that merged: the refused one is still there, picked, with the forge’s words', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(8);
  click(rowEl(7));
  click(bulk('merge')!);
  later();
  click(bulk('merge')!);
  await act(async () => sent[0]!.answer(200, { ok: true, key: key(8), method: 'merge', url: '' }));
  await settle();
  await act(async () => sent[1]!.answer(409, { error: 'GitHub won’t merge it now: the branch is behind its base.', code: 'pull_not_mergeable' }));
  await settle();
  expect(sent.map((s) => s.body.key)).toEqual([key(8), key(7)]);
  expect(ran).toBe(1);

  // The read the run asked for: #8 merged, so it is no longer in the list (once the list takes a new order, at once here).
  const minMs = HOLD_TIMING.minMs;
  HOLD_TIMING.minMs = 0;
  try {
    redraw({ ...MODEL, pulls: MODEL.pulls.filter((p) => p.number !== 8) });
    await settle();
  } finally {
    HOLD_TIMING.minMs = minMs;
  }
  expect($(`[data-reviews-row="${rowOf(8).id}"]`)).toBeNull();
  expect(rowEl(7).getAttribute('aria-pressed')).toBe('true');
  expect(rowEl(7).querySelector('[data-reviews-fail-words]')?.getAttribute('title')).toBe('GitHub won’t merge it now: the branch is behind its base.');
  expect(failWords(7)).toBe('GitHub won’t merge it now: the branch is behind its base.');
  expect(picked()).toEqual(['7']);
  expect(toasts.at(-1)).toMatchObject({ lead: 'Merged 1 pull request', detail: '#8 · 1 not merged, still selected' });
});

test('a double-click or a held Enter only arms Approve and Merge; a press of its own after the pause sends once', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(7);
  const press = (el: HTMLElement, detail: number) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })));
  const held = (el: HTMLElement) => {
    const repeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    act(() => void el.dispatchEvent(repeat));
    return repeat.defaultPrevented;
  };
  for (const verb of ['approve', 'merge'] as const) {
    press(bulk(verb)!, 1);
    press(bulk(verb)!, 2);
    expect(bulk(verb)!.textContent).toBe('Confirm');
    expect(held(bulk(verb)!)).toBe(true);
    press(bulk(verb)!, 0);
    later();
    expect(held(bulk(verb)!)).toBe(true);
    press(bulk(verb)!, 2);
    expect(sent).toEqual([]);
  }
  bulk('merge')!.focus();
  press(bulk('merge')!, 1);
  expect(sent.map((s) => [s.path, s.body.key])).toEqual([['/api/inbox/pulls/merge', key(7)]]);
  // The run took the bar's buttons from under the focus: it is on the count, not the page.
  await settle();
  expect(document.activeElement?.hasAttribute('data-reviews-pick-count')).toBe(true);
});

test('arming in a narrow column moves nothing: the bar keeps its step, Merge is Confirm’s width from the start, and the second press there confirms', async () => {
  if (!hasDom) return;
  // A column where the bar fits at its full step only while no button says "Confirm": measured again once armed, it
  // would step down and Docket would go into the ⋯, sliding Merge left under the second press.
  const owner = (name: 'scrollWidth' | 'clientWidth') => {
    let proto: object | null = HTMLElement.prototype;
    while (proto && !Object.getOwnPropertyDescriptor(proto, name)) proto = Object.getPrototypeOf(proto);
    return proto!;
  };
  const saved = (['scrollWidth', 'clientWidth'] as const).map((name) => [name, owner(name), Object.getOwnPropertyDescriptor(owner(name), name)!] as const);
  const isBar = (el: Element) => el.hasAttribute('data-reviews-pick-bar');
  const wide = (el: Element) => (el.getAttribute('data-fit') === 'full' && (el.textContent ?? '').includes('Confirm') ? 320 : 290);
  Object.defineProperty(owner('clientWidth'), 'clientWidth', { configurable: true, get(this: Element) { return isBar(this) ? 300 : saved[1]![2].get!.call(this); } });
  Object.defineProperty(owner('scrollWidth'), 'scrollWidth', { configurable: true, get(this: Element) { return isBar(this) ? wide(this) : saved[0]![2].get!.call(this); } });
  try {
    mount();
    await selectFromMenu(7);
    const bar = $('[data-reviews-pick-bar]')!;
    expect(bar.getAttribute('data-fit')).toBe('full');
    expect(bulk('docket')).not.toBeNull();
    const merge = bulk('merge')!;
    const before = [...bar.children].map((el) => el.getAttribute('data-reviews-bulk') ?? el.className);
    // Already as wide as the wider of "Merge" and "Confirm".
    expect(merge.getAttribute('data-size-as')).toBe('Confirm');

    click(merge);
    expect(merge.textContent).toBe('Confirm');
    expect(merge.getAttribute('data-size-as')).toBe('Merge');
    expect(bar.getAttribute('data-fit')).toBe('full');
    expect([...bar.children].map((el) => el.getAttribute('data-reviews-bulk') ?? el.className).filter((name) => name !== 'ib-rvpick-note')).toEqual(before);
    expect(bulk('merge')).toBe(merge);

    later();
    click(merge);
    expect(sent.map((s) => [s.path, s.body.key])).toEqual([['/api/inbox/pulls/merge', key(7)]]);
  } finally {
    for (const [name, proto, descriptor] of saved) Object.defineProperty(proto, name, descriptor);
  }
});

test('a confirm whose picks or heads change is dropped: changed back, it is not armed again', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(7);
  click(bulk('approve')!);
  expect(bulk('approve')!.textContent).toBe('Confirm');
  // Another pick, then not: the same picks as when it armed, and no confirm.
  click(rowEl(8));
  click(rowEl(8));
  expect(bulk('approve')!.textContent).toBe('Approve');
  expect($('[data-reviews-confirm]')).toBeNull();

  click(bulk('merge')!);
  expect(bulk('merge')!.textContent).toBe('Confirm');
  // A read that moved #7's head, then one back at the head it armed for.
  redraw({ ...MODEL, pulls: MODEL.pulls.map((p) => (p.number === 7 ? { ...p, head_sha: 'b'.repeat(40) } : p)) });
  expect(bulk('merge')!.textContent).toBe('Merge');
  redraw(MODEL);
  expect(bulk('merge')!.textContent).toBe('Merge');
  later();
  click(bulk('merge')!);
  expect(sent).toEqual([]);
  expect(bulk('merge')!.textContent).toBe('Confirm');
});

test('a group with a pick stays shown when folded, until the pick goes; a layer’s click picks its stack, each open layer shown picked', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(9);
  const fold = () => $('[data-reviews-fold="not_reviewed"]')!;
  click(fold());
  expect(rowEl(9)).not.toBeNull();
  expect(fold().getAttribute('aria-expanded')).toBe('true');
  click(rowEl(9));
  expect($(`[data-reviews-row="${rowOf(9).id}"]`)).toBeNull();
  // Folded back open for the next test's mount.
  click(fold());

  act(() => $(`[data-reviews-stack-toggle="${rowOf(5).id}"]`)!.click());
  const layer = (n: number) => $(`[data-reviews-layer="${key(n)}"]`)!;
  expect(layer(6).hasAttribute('aria-pressed')).toBe(true);
  click(layer(6));
  expect(picked()).toEqual(['5+6']);
  expect([5, 6].map((n) => [layer(n).getAttribute('aria-pressed'), !!layer(n).querySelector('.ib-rvr-mark > .ib-pick-mark[data-on]')])).toEqual([
    ['true', true],
    ['true', true],
  ]);
});

test('Close in the ⋯ closes every pick with no confirm; its toast’s Undo reopens exactly those', async () => {
  if (!hasDom) return;
  mount();
  await selectFromMenu(7);
  click(rowEl(8));
  await openMore();
  expect($$('[data-reviews-bulk-menu] [role="menuitem"]').map((item) => item.textContent)).toEqual(['Mark reviewed', 'Hide 2 pull requests', 'Close 2']);
  // #8 in the docket and #7 marked reviewed at an older commit, as the last answer said.
  const older = 'c'.repeat(40);
  act(() => {
    docket.takeDocket({ [key(8)]: { at: '2026-12-02T09:00:00.000Z' } });
    marks.takeReviewedMarks({ [key(7)]: { at: '2026-12-02T09:00:00.000Z', sha: older } });
  });
  await act(async () => $('[data-reviews-bulk-menu] [data-reviews-bulk="close"]')!.click());
  expect(sent.map((s) => [s.path, s.body.key])).toEqual([['/api/inbox/pulls/close', key(8)]]);
  await act(async () => sent[0]!.answer(200, { ok: true, key: key(8), url: '' }));
  await settle();
  await act(async () => sent[1]!.answer(200, { ok: true, key: key(7), url: '' }));
  await settle();
  const toast = toasts.at(-1)!;
  expect(toast.lead).toBe('Closed 2');
  expect(picked()).toEqual([]);
  // The next read shows them closed: the server forgot both.
  act(() => {
    docket.takeDocket({});
    marks.takeReviewedMarks({});
  });
  const ranBefore = ran;

  act(() => void toast.onUndo!());
  await settle();
  expect(sent.slice(2).map((s) => [s.path, s.body.key])).toEqual([['/api/inbox/pulls/reopen', key(8)]]);
  await act(async () => sent[2]!.answer(200, { ok: true, key: key(8), url: '' }));
  await settle();
  await act(async () => sent[3]!.answer(200, { ok: true, key: key(7), url: '' }));
  await settle();
  expect(toasts.at(-1)!.lead).toBe('Reopened 2');
  // Undo puts back what the Close took, through the docket's and the mark's own routes; #7 at the commit it was marked at.
  expect(sent.slice(4).map((s) => [s.path, s.body])).toEqual([
    ['/api/inbox/pulls/docket', expect.objectContaining({ keys: [key(8)], on: true })],
    ['/api/inbox/pulls/reviewed', expect.objectContaining({ keys: [key(7)], on: true, heads: { [key(7)]: older } })],
  ]);
  expect(docket.docketNow()[key(8)]).toBeDefined();
  expect(marks.reviewedMarksNow()[key(7)]?.sha).toBe(older);
  await act(async () => sent[4]!.answer(200, { docket: { [key(8)]: { at: '2026-12-02T12:00:00.000Z' } } }));
  await act(async () => sent[5]!.answer(200, { marked_reviewed: { [key(7)]: { at: '2026-12-02T12:00:00.000Z', sha: older } } }));
  await settle();
  expect(sent).toHaveLength(6);
  expect(ran).toBe(ranBefore + 1);
});
