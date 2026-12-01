/**
 * Reviews holds still while the person reads, and closing works (the owner, 2026-12-01: "the list keeps changing on me
 * while I'm like actively reading a review… I can't even close the open tab"). What regresses:
 *  - a later read moving the open row, re-sorting rows, dropping one or adding one while something is open;
 *  - a notice coming or going above the rows while something is open, or the notices said by a live region each read;
 *  - with nothing open, a new order taken while the pointer is over the list;
 *  - Escape closing no PR pane or diff; a close adding a history entry (Back reopening what was closed);
 *  - a pane address the list never had opening by itself when a later read brings that PR;
 *  - focus left on the page when the pane closes, instead of on the row that opened it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer, InboxReviewsAnswer } from '@plannotator/core/inbox-types';
import { reviewsOfPulls } from './reviewsTestState';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ReviewsList, ReviewsMenu } = (hasDom ? await import('./ReviewsList') : {}) as typeof import('./ReviewsList');
const { HOLD_TIMING } = (hasDom ? await import('./heldReviews') : {}) as typeof import('./heldReviews');
const { closeInPlace } = (hasDom ? await import('../app/focus') : {}) as typeof import('../app/focus');
const { closeReviewsOnEscape } = (hasDom ? await import('../app/reviewsEscape') : {}) as typeof import('../app/reviewsEscape');
const { readRoute } = (hasDom ? await import('../app/route') : {}) as typeof import('../app/route');
const { useClearUnfoundStack, useFocusBackToRow } = (hasDom ? await import('./paneClose') : {}) as typeof import('./paneClose');

const REPO = 'northwind/ledger';
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
function pull(number: number, fields: Partial<InboxPull> = {}): InboxPull {
  return {
    key: `github.com/${REPO}#${number}`, platform: 'github', host: 'github.com', repo: REPO, number, url: `https://github.com/${REPO}/pull/${number}`,
    title: `Change ${number}`, author: 'tomas', mine: false, requested: true, state: 'open', base: 'main', head: `b${number}`, head_repo: REPO,
    head_sha: String(number).padStart(40, 'a'), additions: 1, deletions: 1, files: 1, review: null, approved_by: null, reviewers: [], checks: 'success',
    updated_at: ago(3_600_000), merged_at: null, ...fields,
  } as InboxPull;
}
const model = (pulls: InboxPull[], host: Partial<InboxPullsAnswer['hosts'][number]> = {}): InboxPullsAnswer =>
  ({ fetched_at: ago(1000), hosts: [{ cli: 'gh', host: 'github.com', login: 'dana', ...host }], pulls, links: {}, projects: { [`github.com/${REPO}`]: ['prj_ledger'] }, cards: {} }) as InboxPullsAnswer;

let root: Root | null = null;
let host: HTMLElement | null = null;
const timing = hasDom ? { ...HOLD_TIMING } : null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  Object.assign(HOLD_TIMING, timing);
  // Away from Reviews: the window's held list is forgotten, as a new visit's is.
  window.history.replaceState(null, '', window.location.pathname);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
});
function mountNode(node: React.ReactNode) {
  if (root) return act(() => root!.render(node));
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}
function draw(m: InboxPullsAnswer, selected: string | null) {
  const answer: InboxReviewsAnswer = reviewsOfPulls(m);
  mountNode(
    <section className="ib-listcol">
      <ReviewsMenu className="ib-lbody" rows={answer.rows} links={{}} phone={false} onTarget={() => {}}>
        <ReviewsList answer={answer} model={m} rows={answer.rows} filter="all" judgments={{}} projectNames={new Map()} selected={selected} selectedLayer={null} phone={false} onOpen={() => {}} onNew={() => {}} />
      </ReviewsMenu>
    </section>,
  );
}
const order = () => [...document.querySelectorAll<HTMLElement>('[data-reviews-row]')].map((el) => `${el.textContent?.match(/(?:Change|Renamed) (\d)/)?.[1]}${el.getAttribute('aria-current') === 'true' ? '*' : ''}`).join(' ');
const notices = () => [...document.querySelectorAll('[data-pulls-notice]')].map((el) => el.getAttribute('data-pulls-notice')).join('|');
const wait = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));

test.skipIf(!hasDom)('a row open: later reads update rows in place but move, drop and add none, and hold the notices; new rows wait behind "N new · Show"', async () => {
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  const c = pull(3, { updated_at: ago(1 * 3_600_000) });
  draw(model([a, b, c], { others_error: 'unavailable' }), b.key);
  expect(order()).toBe('3 2* 1');
  const said = notices();
  expect(said).not.toBe('');
  // No live region over the notices: a read is no news.
  expect(document.querySelector('[data-pulls-notices]')!.getAttribute('role')).toBeNull();
  // PR 1 gets a comment (it would jump to the top) and a new title; the own read fails (another notice); PR 3 drops out; PR 4 arrives.
  const a2 = { ...a, updated_at: ago(1000), title: 'Renamed 1' };
  draw(model([a2, b, pull(4, { updated_at: ago(500) })], { error: 'unavailable', last_read: ago(60_000), others_error: 'unavailable' }), b.key);
  await wait(10);
  expect(order()).toBe('3 2* 1');
  expect(document.body.textContent).toContain('Renamed 1');
  expect(notices()).toBe(said);
  const bar = document.querySelector<HTMLElement>('[data-inbox-notice]');
  expect(bar?.textContent).toContain('1 new');
  // Show takes the latest read now: PR 3 goes, PR 4 comes, the order is the read's.
  await act(async () => bar!.click());
  expect(order()).toBe('4 1 2*');
  expect(document.querySelector('[data-inbox-notice]')).toBeNull();
  expect(notices()).not.toBe(said);
});

test.skipIf(!hasDom)('the pane closed: the latest read is drawn; with nothing open, never a new order while the pointer is over the list', async () => {
  HOLD_TIMING.minMs = 20;
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  draw(model([a, b]), b.key);
  expect(order()).toBe('2* 1');
  const a2 = { ...a, updated_at: ago(1000) };
  draw(model([a2, b]), b.key);
  await wait(40);
  expect(order()).toBe('2* 1');
  // Closed: the read comes in.
  draw(model([a2, b]), null);
  await wait(40);
  expect(order()).toBe('1 2');
  // The pointer over the list: a new order waits until it leaves.
  const body = document.querySelector<HTMLElement>('.ib-lbody')!;
  act(() => body.dispatchEvent(new Event('pointerenter')));
  draw(model([a2, { ...b, updated_at: ago(10) }]), null);
  await wait(60);
  expect(order()).toBe('1 2');
  act(() => body.dispatchEvent(new Event('pointerleave')));
  await wait(60);
  expect(order()).toBe('2 1');
});

test.skipIf(!hasDom)('closing takes no history entry: Back to where it was opened when it can, else in place', () => {
  const calls: string[] = [];
  const fake = { state: { ibFrom: '#reviews' }, pushState: () => calls.push('push'), back: () => calls.push('back') };
  closeInPlace({ page: 'reviews', project: null, thread: null, stack: null, layer: null }, fake as unknown as History);
  expect(calls).toEqual(['back']);
  // That Back landed (history.ts waits for it before another).
  window.dispatchEvent(new PopStateEvent('popstate'));
  // Reached by a link: the list takes the pane's entry.
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%237');
  const length = window.history.length;
  closeInPlace({ page: 'reviews', project: null, thread: null, stack: null, layer: null });
  expect(window.location.hash).toBe('#reviews');
  expect(window.history.length).toBe(length);
});

test.skipIf(!hasDom)('Escape closes the PR pane, after anything on the page that uses the key; a held key or a field does nothing', async () => {
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%237');
  const press = (from: EventTarget, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
    Object.defineProperty(event, 'target', { value: from });
    return { event, taken: closeReviewsOnEscape(event, readRoute()) };
  };
  // A sheet's own Escape (a listener after the window's) marks it used: the pane stays.
  const sheet = press(document.body);
  expect(sheet.taken).toBe(true);
  sheet.event.preventDefault();
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#7');
  const field = document.body.appendChild(document.createElement('textarea'));
  expect(press(field).taken).toBe(false);
  field.remove();
  expect(press(document.body, { repeat: true }).taken).toBe(false);
  // A plain Escape: the pane closes, in place of its entry.
  const length = window.history.length;
  expect(press(document.body).taken).toBe(true);
  await wait(5);
  expect(readRoute().stack ?? null).toBeNull();
  expect(window.location.hash).toBe('#reviews');
  expect(window.history.length).toBe(length);
  // A diff closes back to its PR's page first.
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%237&layer=github.com%2Fn%2Fl%237');
  press(document.body);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#7');
  expect(readRoute().layer ?? null).toBeNull();
});

function Pane({ stackId, drawn, m, open }: { stackId: string | null; drawn: string | null; m: InboxPullsAnswer | null; open: string | null }) {
  useClearUnfoundStack(stackId, drawn, m);
  const head = { current: document.querySelector<HTMLElement>('[data-head]') };
  const opener = useFocusBackToRow(open, head);
  if (open) opener.current = 'row-7';
  return null;
}

test.skipIf(!hasDom)('a pane address the list never had is cleared once Others has settled; one that was drawn stays', async () => {
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%239');
  mountNode(<Pane stackId="github.com/n/l#9" drawn={null} m={model([], { others_pending: true })} open={null} />);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#9');
  mountNode(<Pane stackId="github.com/n/l#9" drawn={null} m={model([])} open={null} />);
  await wait(5);
  expect(readRoute().stack ?? null).toBeNull();
  // Drawn once, then missing from a read (keptStack.ts holds it): the address stays.
  act(() => root?.unmount());
  root = null;
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%235');
  mountNode(<Pane stackId="github.com/n/l#5" drawn="github.com/n/l#5" m={model([])} open={null} />);
  mountNode(<Pane stackId="github.com/n/l#5" drawn={null} m={model([])} open={null} />);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#5');
});

test.skipIf(!hasDom)('the pane closed with focus in it: focus goes back to the row that opened it', async () => {
  const col = document.body.appendChild(document.createElement('section'));
  col.className = 'ib-listcol';
  col.innerHTML = '<div data-head=""></div><div class="ib-lbody"><button data-reviews-row="row-1">One</button><button data-reviews-row="row-7" data-pulls-row="s7">Seven</button></div>';
  mountNode(<Pane stackId={null} drawn={null} m={null} open="s7" />);
  (document.activeElement as HTMLElement | null)?.blur();
  mountNode(<Pane stackId={null} drawn={null} m={null} open={null} />);
  await wait(30);
  expectFocusOn(col.querySelector('[data-reviews-row="row-7"]'), 'the row that opened the pane');
  col.remove();
});
