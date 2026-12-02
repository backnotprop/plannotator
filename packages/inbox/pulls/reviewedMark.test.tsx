/**
 * The Reviewed mark in the window (reviewedMarks.ts, ReviewedMark.tsx): Reviews' rows and row menu, and the PR page's
 * toggle. What regresses:
 *  - a marked row without its "Reviewed" mark in the PR icon's place, or one whose PR moved on still saying "Reviewed"
 *    (not "New commits");
 *  - a mark moving the row to another group;
 *  - the row menu offering the wrong item, or its item writing anything but the row's open PRs with `on`;
 *  - the mark not showing at once, or a refused write leaving it on without a word;
 *  - the PR page's toggle not pressed while marked at the head, or pressed with new commits.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No gh: the window's fetch is stubbed.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { InboxToastModel } from '../components/Toast';

const hasDom = typeof document !== 'undefined';
const { ReviewsList, ReviewsMenu, reviewLinksOf } = (hasDom ? await import('./ReviewsList') : {}) as typeof import('./ReviewsList');
const { PullBar } = (hasDom ? await import('./PullLaunchpad') : {}) as typeof import('./PullLaunchpad');
const marks = (hasDom ? await import('./reviewedMarks') : {}) as typeof import('./reviewedMarks');
const { reviewsOfPulls } = (hasDom ? await import('./reviewsTestState') : {}) as typeof import('./reviewsTestState');

const head = (n: number) => String(n).padStart(40, 'a');

function pull(number: number, fields: Partial<InboxPull> = {}): InboxPull {
  const repo = 'northwind/ledger';
  return {
    key: `github.com/${repo}#${number}`,
    platform: 'github',
    host: 'github.com',
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title: `Change ${number}`,
    author: 'jun',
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
    reviewers: ['dana'],
    checks: 'success',
    conflicts: false,
    updated_at: '2026-11-16T09:00:00.000Z',
    merged_at: null,
    ...fields,
  };
}

// #7 and #8 ask for the person's review (On you); #9 is theirs, approved (Ready to land).
const MODEL: InboxPullsAnswer = {
  fetched_at: '2026-12-02T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'dana' }],
  pulls: [pull(7), pull(8), pull(9, { mine: true, requested: false, review: 'approved' })],
  links: {},
  projects: { 'github.com/northwind/ledger': ['prj_ledger'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
  hidden: [],
};
const key = (n: number) => `github.com/northwind/ledger#${n}`;
const mark = (sha: string) => ({ at: '2026-12-02T10:00:00.000Z', sha });

let sent: { url: string; body: Record<string, unknown>; answer: (status: number, body: Record<string, unknown>) => void }[] = [];
let toasts: Omit<InboxToastModel, 'id'>[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  sent = [];
  toasts = [];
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
  marks.forgetReviewedMarks();
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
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
const rowEl = (n: number) => $(`[data-reviews-row="${rowOf(n).id}"]`)!;
const groupOf = (n: number) => rowEl(n).closest('.ib-group')?.getAttribute('aria-label') ?? rowEl(n).closest('.ib-group')?.textContent?.slice(0, 20);

function Reviews() {
  return (
    <ReviewsMenu className="ib-lbody" rows={answer!.rows} links={reviewLinksOf(MODEL, answer!)} phone={false} onTarget={() => {}} onHide={() => {}} onMarkReviewed={(pulls, on) => void marks.markReviewedWithToast(pulls, on, (toast) => toasts.push(toast))}>
      <ReviewsList answer={answer!} model={MODEL} rows={answer!.rows} filter="all" projectNames={new Map()} selected={null} phone={false} onOpen={() => {}} onNew={() => {}} />
    </ReviewsMenu>
  );
}

const openMenu = (n: number) =>
  act(async () => {
    rowEl(n).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
  });

test('marked rows say Reviewed, or New commits once their PR moved on, and stay in their groups', async () => {
  if (!hasDom) return;
  mount(<Reviews />);
  const before = [7, 8].map(groupOf);
  expect(before.every(Boolean)).toBe(true);
  expect($('[data-reviewed-look]')).toBeNull();
  // Unmarked, a row keeps its PR icon, hidden from a screen reader as before.
  expect(rowEl(7).querySelector('.ib-rvr-mark [data-card-mark-kind="pr"]')).not.toBeNull();
  expect(rowEl(7).querySelector('.ib-rvr-mark')!.getAttribute('aria-hidden')).toBe('true');
  await act(async () => marks.takeReviewedMarks({ [key(7)]: mark(head(7)), [key(8)]: mark('f'.repeat(40)) }));
  expect(rowEl(7).getAttribute('data-reviewed-look')).toBe('reviewed');
  expect(rowEl(8).getAttribute('data-reviewed-look')).toBe('new_commits');
  // The mark takes the PR icon's place at the row's front, named by its word; nothing is added at the row's end.
  for (const [n, word] of [[7, 'Reviewed'], [8, 'New commits']] as const) {
    const front = rowEl(n).querySelector('.ib-rvr-mark')!;
    expect(front.getAttribute('aria-hidden')).toBeNull();
    expect(front.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe(word);
    expect(front.querySelector('[data-card-mark-kind="pr"]')).toBeNull();
    expect(rowEl(n).querySelector('.ib-rvr-end .ib-rvr-rv')).toBeNull();
  }
  expect([7, 8].map(groupOf)).toEqual(before);
  expect(rowEl(7).parentElement).toBe(rowEl(8).parentElement);
});

test("the row menu marks the row's open PR at once and sends it; marked, it offers Mark not reviewed", async () => {
  if (!hasDom) return;
  mount(<Reviews />);
  await openMenu(7);
  expect($('[data-reviews-mark="off"]')).toBeNull();
  await act(async () => $('[data-reviews-mark="on"]')!.click());
  expect(rowEl(7).getAttribute('data-reviewed-look')).toBe('reviewed');
  expect(sent.map((s) => [new URL(s.url, 'http://x').pathname, s.body.keys, s.body.on])).toEqual([['/api/inbox/pulls/reviewed', [key(7)], true]]);
  await act(async () => sent[0]!.answer(200, { marked_reviewed: { [key(7)]: mark(head(7)) } }));
  await settle();

  await openMenu(7);
  expect($('[data-reviews-mark="on"]')).toBeNull();
  await act(async () => $('[data-reviews-mark="off"]')!.click());
  expect(rowEl(7).getAttribute('data-reviewed-look')).toBeNull();
  expect(sent[1]!.body).toMatchObject({ keys: [key(7)], on: false });
});

test('a refused mark goes back off, and the toast says the server words', async () => {
  if (!hasDom) return;
  mount(<Reviews />);
  await openMenu(8);
  await act(async () => $('[data-reviews-mark="on"]')!.click());
  expect(rowEl(8).getAttribute('data-reviewed-look')).toBe('reviewed');
  await act(async () => sent[0]!.answer(409, { error: 'Code review is off.', code: 'code_review_off' }));
  await settle();
  expect(rowEl(8).getAttribute('data-reviewed-look')).toBeNull();
  expect(toasts.map((t) => [t.icon, t.lead])).toEqual([['warn', 'Code review is off.']]);
});

test("the PR page's Reviewed toggle: pressed while marked at its head, unpressed with new commits, and pressing marks it", async () => {
  if (!hasDom) return;
  const stack = rowOf(7).stacks[0]!;
  mount(<PullBar stack={stack} pr={pull(7)} phone={false} stacked={false} onClose={() => {}} />);
  const toggle = () => $('[data-pulls-reviewed]')!;
  expect(toggle().textContent).toBe('Reviewed');
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  await act(async () => marks.takeReviewedMarks({ [key(7)]: mark('f'.repeat(40)) }));
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-pressed')).toBe('true');
  expect(sent[0]!.body).toMatchObject({ keys: [key(7)], on: true, heads: { [key(7)]: head(7) } });
  await act(async () => sent[0]!.answer(200, { marked_reviewed: { [key(7)]: mark(head(7)) } }));
  await settle();
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  expect(sent[1]!.body).toMatchObject({ keys: [key(7)], on: false });
});

test('a closed PR has no toggle', () => {
  if (!hasDom) return;
  const stack = rowOf(7).stacks[0]!;
  mount(<PullBar stack={stack} pr={pull(7, { state: 'closed' })} phone={false} stacked={false} onClose={() => {}} />);
  expect($('[data-pulls-reviewed]')).toBeNull();
});
