/**
 * Reviews holds still while the person reads, and closing works (the owner, 2026-12-01: "the list keeps changing on me
 * while I'm like actively reading a review… I can't even close the open tab"). What regresses:
 *  - a later read moving the open row, re-sorting rows, dropping one or adding one while something is open;
 *  - a notice coming or going above the rows while something is open, or the notices said by a live region each read;
 *  - with nothing open, a new order taken while the pointer is over the list; or the hold lasting as long as the
 *    pointer rests there or focus stays in the list;
 *  - the held list silent about rows gone from the read, or a gone row pressed opening a PR the list no longer has;
 *  - a PR row that became its review row held back as new; a held list with no rows hiding every row behind the line;
 *  - the review the person just started (open beside the list) held back behind "1 new", or counted in the line;
 *  - a list left with nothing open taken up by the next one drawn;
 *  - Escape closing no PR pane, diff or local diff, or closing over words not sent; a close adding a history entry
 *    (Back reopening what was closed), or landing on an old entry with another layer selected;
 *  - a pane address the list never had opening by itself when a later read brings that PR, cleared by an answer read
 *    before it came, or never cleared after it was closed and come back to;
 *  - focus left on the page when the pane closes, instead of on the row that opened it (or the heading).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullsAnswer, InboxReviewRow, InboxReviewsAnswer } from '@plannotator/core/inbox-types';
import { reviewsOfPulls } from './reviewsTestState';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ReviewsList, ReviewsMenu } = (hasDom ? await import('./ReviewsList') : {}) as typeof import('./ReviewsList');
const { HOLD_TIMING } = (hasDom ? await import('./heldReviews') : {}) as typeof import('./heldReviews');
const { closeInPlace } = (hasDom ? await import('../app/focus') : {}) as typeof import('../app/focus');
const { settleLanding } = (hasDom ? await import('../history') : {}) as typeof import('../history');
const { useUnsentPaneWords } = (hasDom ? await import('./paneWords') : {}) as typeof import('./paneWords');
const { closeReviewsOnEscape } = (hasDom ? await import('../app/reviewsEscape') : {}) as typeof import('../app/reviewsEscape');
const { readRoute } = (hasDom ? await import('../app/route') : {}) as typeof import('../app/route');
const { UNFOUND_WAIT, useClearUnfoundStack, useFocusBackToRow } = (hasDom ? await import('./paneClose') : {}) as typeof import('./paneClose');
const { placeFocusAfterTraverse } = (hasDom ? await import('../app/traverseFocus') : {}) as typeof import('../app/traverseFocus');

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
const model = (pulls: InboxPull[], host: Partial<InboxPullsAnswer['hosts'][number]> = {}, fetchedAt = ago(1000)): InboxPullsAnswer =>
  ({ fetched_at: fetchedAt, hosts: [{ cli: 'gh', host: 'github.com', login: 'dana', ...host }], pulls, links: {}, projects: { [`github.com/${REPO}`]: ['prj_ledger'] }, cards: {} }) as InboxPullsAnswer;

let root: Root | null = null;
let host: HTMLElement | null = null;
const timing = hasDom ? { ...HOLD_TIMING } : null;
afterEach(() => {
  if (!hasDom) return;
  opened = [];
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
/** The rows the person pressed open (ReviewsList's onOpen). */
let opened: string[] = [];
function draw(m: InboxPullsAnswer, selected: string | null, rowsOf: (rows: InboxReviewRow[]) => InboxReviewRow[] = (rows) => rows) {
  const answer: InboxReviewsAnswer = { ...reviewsOfPulls(m) };
  answer.rows = rowsOf(answer.rows);
  mountNode(
    <section className="ib-listcol">
      <ReviewsMenu className="ib-lbody" rows={answer.rows} links={{}} phone={false} onTarget={() => {}}>
        <ReviewsList answer={answer} model={m} rows={answer.rows} filter="all" judgments={{}} projectNames={new Map()} selected={selected} selectedLayer={null} phone={false} onOpen={(row) => opened.push(row.id)} onNew={() => {}} />
      </ReviewsMenu>
    </section>,
  );
}
const rowOf = (n: number) => [...document.querySelectorAll<HTMLElement>('[data-reviews-row]')].find((el) => el.textContent?.includes(`Change ${n}`))!;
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
  // What came and what went, both: PR 4 waits, PR 3 is still drawn though the read no longer has it.
  expect(bar?.textContent).toContain('1 new, 1 gone');
  // The quiet line (the owner's pick): the footer's refresh mark first, Show one button with the words.
  expect(bar!.querySelector('svg')?.getAttribute('data-icon')).toBe('refresh');
  expect(bar!.tagName).toBe('BUTTON');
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

test.skipIf(!hasDom)('the hand on the list holds it only a while: a pointer resting there lets the read in; focus a click or a closed pane left there holds nothing', async () => {
  HOLD_TIMING.minMs = 20;
  HOLD_TIMING.handMs = 80;
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  draw(model([a, b]), null);
  expect(order()).toBe('2 1');
  const body = document.querySelector<HTMLElement>('.ib-lbody')!;
  act(() => body.dispatchEvent(new Event('pointerenter')));
  draw(model([{ ...a, updated_at: ago(1000) }, b]), null);
  await wait(40);
  expect(order()).toBe('2 1');
  // The pointer stays, still: past the limit the read comes in.
  await wait(120);
  await wait(40);
  expect(order()).toBe('1 2');
  act(() => body.dispatchEvent(new Event('pointerleave')));
  // Focus put on a row (a click, a closed pane giving it back): no hold.
  act(() => rowOf(1).focus());
  draw(model([{ ...a, updated_at: ago(1000) }, { ...b, updated_at: ago(10) }]), null);
  await wait(60);
  await wait(10);
  expect(order()).toBe('2 1');
  // Keys pressed in the list (moving through its rows): held, for a while too.
  act(() => rowOf(2).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  draw(model([{ ...a, updated_at: ago(5) }, { ...b, updated_at: ago(10) }]), null);
  await wait(40);
  expect(order()).toBe('2 1');
  await wait(120);
  await wait(40);
  expect(order()).toBe('1 2');
});

test.skipIf(!hasDom)('a held row the latest read no longer has: the line says it, and pressing it takes the latest read instead of opening it', async () => {
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  const c = pull(3, { updated_at: ago(1 * 3_600_000) });
  draw(model([a, b, c]), b.key);
  expect(order()).toBe('3 2* 1');
  // PR 3 merged on GitHub: the read drops it; it stays where it was, and the line says so.
  draw(model([a, b]), b.key);
  expect(order()).toBe('3 2* 1');
  expect(document.querySelector('[data-inbox-notice]')?.textContent).toContain('1 gone');
  await act(async () => rowOf(3).click());
  expect(opened).toEqual([]);
  expect(order()).toBe('2* 1');
  expect(document.querySelector('[data-inbox-notice]')).toBeNull();
  // A row the read still has opens as ever.
  await act(async () => rowOf(1).click());
  expect(opened).toEqual([a.key]);
});

test.skipIf(!hasDom)('a PR row that becomes its review row (a review started from its pane) is updated in place, not held back as new', async () => {
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  const c = pull(3, { updated_at: ago(1 * 3_600_000) });
  draw(model([a, b, c]), b.key);
  expect(order()).toBe('3 2* 1');
  // The review's thread row now stands for PR 2 (another id, the same PR), its activity the newest.
  const reviewed = (rows: InboxReviewRow[]) => rows.map((row) => (row.pull_keys.includes(b.key) ? { ...row, id: 'thr_review_2', reviewed: true, thread_id: 'thr_review_2', updated_at: ago(10) } : row));
  draw(model([a, b, c]), b.key, reviewed);
  await wait(10);
  expect(order()).toBe('3 2* 1');
  expect(document.querySelector('[data-reviews-row="thr_review_2"]')).not.toBeNull();
  expect(document.querySelector('[data-inbox-notice]')).toBeNull();
});

test.skipIf(!hasDom)('the list held by the hand on it: a review the person starts is in the list at once, open, never "1 new"; what came by itself still waits', async () => {
  HOLD_TIMING.minMs = 20;
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  draw(model([a, b]), null);
  expect(order()).toBe('2 1');
  // The pointer just used on the list (the + is pressed): the list is held.
  const body = document.querySelector<HTMLElement>('.ib-lbody')!;
  act(() => body.dispatchEvent(new Event('pointerenter')));
  // Started: its thread opens beside the list and the next read has its row; PR 5 arrived by itself in the same read.
  const started = (rows: InboxReviewRow[]) => rows.map((row) => (row.pull_keys.includes(pull(4).key) ? { ...row, id: 'thr_started', reviewed: true, thread_id: 'thr_started', updated_at: ago(10) } : row));
  draw(model([a, b, pull(4, { updated_at: ago(10) }), pull(5, { updated_at: ago(20) })]), 'thr_started', started);
  await wait(40);
  const row = document.querySelector<HTMLElement>('[data-reviews-row="thr_started"]');
  expect(row).not.toBeNull();
  expect(row!.getAttribute('aria-current')).toBe('true');
  // Only PR 5 is counted: the person's own row is never "new".
  const line = document.querySelector('[data-inbox-notice]')?.textContent ?? '';
  expect(line).toContain('1 new');
  expect(order()).not.toContain('5');
  expect(order()).toContain('4*');
  // The thread closed, the pointer still there: the started row stays, PR 5 still waits.
  draw(model([a, b, pull(4, { updated_at: ago(10) }), pull(5, { updated_at: ago(20) })]), null, started);
  await wait(40);
  expect(document.querySelector('[data-reviews-row="thr_started"]')).not.toBeNull();
  expect(order()).not.toContain('5');
  expect(document.querySelector('[data-inbox-notice]')?.textContent).toContain('1 new');
});

test.skipIf(!hasDom)('a held list with no rows (the first answer had none) takes the next read whole, never hiding it behind the line', () => {
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  draw(model([]), b.key);
  expect(order()).toBe('');
  draw(model([a, b]), b.key);
  expect(order()).toBe('2* 1');
  expect(document.querySelector('[data-inbox-notice]')).toBeNull();
});

test.skipIf(!hasDom)('a list left with nothing open under it is not taken up by the next one drawn', () => {
  const a = pull(1, { updated_at: ago(3 * 3_600_000) });
  const b = pull(2, { updated_at: ago(2 * 3_600_000) });
  draw(model([a, b]), b.key);
  expect(order()).toBe('2* 1');
  // Unmounted while the address names no pane (no hashchange to say so).
  act(() => root?.unmount());
  root = null;
  host?.remove();
  const c = pull(3, { updated_at: ago(3_600_000) });
  draw(model([a, b, c]), b.key);
  expect(order()).toBe('3 2* 1');
  expect(document.querySelector('[data-inbox-notice]')).toBeNull();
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
  // Back lands on an old entry whose list showed a layer selected (`&back=`): the list is written as the close wants it.
  const old = '#reviews&back=github.com%2Fn%2Fl%233';
  const back = { state: { ibFrom: old }, pushState: () => {}, back: () => window.history.replaceState(null, '', old) };
  closeInPlace({ page: 'reviews', project: null, thread: null, stack: null, layer: null }, back as unknown as History);
  expect(window.location.hash).toBe(old);
  settleLanding();
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(window.location.hash).toBe('#reviews');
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
  // Words typed in the pane and not sent (its Reply, a verdict's notes), focus elsewhere: the pane stays, the words too.
  mountNode(<Words unsent />);
  expect(press(document.body).taken).toBe(false);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#7');
  mountNode(<Words unsent={false} />);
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
  // An "On this computer" diff closes as its × does, back to the list.
  window.history.replaceState(null, '', '#reviews&local=prj_ledger&branch=retry');
  expect(press(document.body).taken).toBe(true);
  await wait(5);
  expect(readRoute().page).toBe('reviews');
  expect(readRoute().local ?? null).toBeNull();
});

function Words({ unsent }: { unsent: boolean }) {
  useUnsentPaneWords(unsent);
  return null;
}

function Pane({ stackId, drawn, m, open }: { stackId: string | null; drawn: string | null; m: InboxPullsAnswer | null; open: string | null }) {
  useClearUnfoundStack(stackId, drawn, m);
  const head = { current: document.querySelector<HTMLElement>('[data-head]') };
  const opener = useFocusBackToRow(open, head);
  if (open) opener.current = 'row-7';
  return null;
}

const READ = ['2026-12-01T10:00:00.000Z', '2026-12-01T10:01:00.000Z', '2026-12-01T10:02:00.000Z'] as const;
function remount() {
  act(() => root?.unmount());
  root = null;
}

test.skipIf(!hasDom)('a pane address the list never had is cleared once a newer read has settled; one that was drawn stays until closed', async () => {
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%239');
  mountNode(<Pane stackId="github.com/n/l#9" drawn={null} m={model([], { others_pending: true }, READ[0])} open={null} />);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#9');
  mountNode(<Pane stackId="github.com/n/l#9" drawn={null} m={model([], {}, READ[1])} open={null} />);
  await wait(5);
  expect(readRoute().stack ?? null).toBeNull();

  // The answer on screen when the address came (the sidebar count's, read before this PR): never clears it, nor that
  // same answer again (a cache read); a newer read does.
  remount();
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%238');
  mountNode(<Pane stackId="github.com/n/l#8" drawn={null} m={model([], {}, READ[0])} open={null} />);
  await wait(5);
  mountNode(<Pane stackId="github.com/n/l#8" drawn={null} m={model([], {}, READ[0])} open={null} />);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#8');
  mountNode(<Pane stackId="github.com/n/l#8" drawn={null} m={model([], {}, READ[1])} open={null} />);
  await wait(5);
  expect(readRoute().stack ?? null).toBeNull();

  // Drawn once, then missing from a read (keptStack.ts holds it): the address stays.
  remount();
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%235');
  mountNode(<Pane stackId="github.com/n/l#5" drawn="github.com/n/l#5" m={model([], {}, READ[0])} open={null} />);
  mountNode(<Pane stackId="github.com/n/l#5" drawn={null} m={model([], {}, READ[1])} open={null} />);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#5');
  // Closed, then Forward to it once the PR has left the list: an address like any other, cleared by a newer read.
  window.history.replaceState(null, '', '#reviews');
  mountNode(<Pane stackId={null} drawn={null} m={model([], {}, READ[1])} open={null} />);
  window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%235');
  mountNode(<Pane stackId="github.com/n/l#5" drawn={null} m={model([], {}, READ[1])} open={null} />);
  await wait(5);
  expect(readRoute().stack).toBe('github.com/n/l#5');
  mountNode(<Pane stackId="github.com/n/l#5" drawn={null} m={model([], {}, READ[2])} open={null} />);
  await wait(5);
  expect(readRoute().stack ?? null).toBeNull();
});

test.skipIf(!hasDom)('the pane closed with focus in it: focus goes back to the row that opened it, else to the list heading', async () => {
  const col = document.body.appendChild(document.createElement('section'));
  col.className = 'ib-listcol';
  col.innerHTML = '<div data-head=""><h1 tabindex="-1" data-pulls-heading="">Reviews</h1></div><div class="ib-lbody"><button data-reviews-row="row-1">One</button><button data-reviews-row="row-7" data-pulls-row="s7">Seven</button></div>';
  mountNode(<Pane stackId={null} drawn={null} m={null} open="s7" />);
  (document.activeElement as HTMLElement | null)?.blur();
  mountNode(<Pane stackId={null} drawn={null} m={null} open={null} />);
  await wait(30);
  expectFocusOn(col.querySelector('[data-reviews-row="row-7"]'), 'the row that opened the pane');
  // Its row gone from the list meanwhile: the heading, never nowhere.
  col.querySelector('[data-reviews-row="row-7"]')!.remove();
  mountNode(<Pane stackId={null} drawn={null} m={null} open="s7" />);
  (document.activeElement as HTMLElement | null)?.blur();
  mountNode(<Pane stackId={null} drawn={null} m={null} open={null} />);
  await wait(30);
  expectFocusOn(col.querySelector('[data-pulls-heading]'), 'the list heading');
  col.remove();
});

test.skipIf(!hasDom)('a pane address whose read time never moves (a host pinning it, or no host answering) is cleared after a bounded wait', async () => {
  const saved = UNFOUND_WAIT.ms;
  UNFOUND_WAIT.ms = 20;
  try {
    for (const read of [READ[0], null]) {
      remount();
      window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%234');
      const m = { ...model([], {}, READ[0]), fetched_at: read } as InboxPullsAnswer;
      mountNode(<Pane stackId="github.com/n/l#4" drawn={null} m={m} open={null} />);
      mountNode(<Pane stackId="github.com/n/l#4" drawn={null} m={{ ...m }} open={null} />);
      await wait(5);
      expect(readRoute().stack).toBe('github.com/n/l#4');
      await wait(40);
      expect(readRoute().stack ?? null).toBeNull();
    }
    // No answer yet (a first read still on its way): the address waits for it.
    remount();
    window.history.replaceState(null, '', '#reviews&stack=github.com%2Fn%2Fl%234');
    mountNode(<Pane stackId="github.com/n/l#4" drawn={null} m={null} open={null} />);
    await wait(40);
    expect(readRoute().stack).toBe('github.com/n/l#4');
  } finally {
    UNFOUND_WAIT.ms = saved;
  }
});

/** The window's own Back handler (App's popstate) over the PR pane's own close, both as the window runs them. */
function Window({ open }: { open: string | null }) {
  const head = { current: document.querySelector<HTMLElement>('[data-head]') };
  const opener = useFocusBackToRow(open, head);
  if (open) opener.current = 'row-7';
  return null;
}

test.skipIf(!hasDom)('Escape or Back from an open PR pane: the window’s Back handler leaves focus on the row that opened it, never the heading', async () => {
  const rects = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  const main = document.body.appendChild(document.createElement('main'));
  main.className = 'ib-main';
  main.innerHTML =
    '<section class="ib-listcol"><div data-head=""><h1 tabindex="-1" data-pulls-heading="">Reviews</h1></div><div class="ib-lbody"><button data-reviews-row="row-1" data-pulls-row="s1">One</button><button data-reviews-row="row-7" data-pulls-row="s7">Seven</button></div></section><section class="ib-pane"><button data-pane-button="">In the pane</button></section>';
  let shown = readRoute();
  let paneMounted = true;
  // App.tsx's onTraverse: take the address, draw, then place focus.
  const onTraverse = () => {
    const from = shown;
    settleLanding();
    shown = readRoute();
    if (paneMounted) mountNode(<Window open={shown.stack ?? null} />);
    placeFocusAfterTraverse(from);
  };
  window.addEventListener('popstate', onTraverse);
  const back = { state: { ibFrom: '#reviews' }, pushState: () => {}, back: () => {
    window.history.replaceState(null, '', '#reviews');
    window.dispatchEvent(new PopStateEvent('popstate'));
  } };
  try {
    // Escape (a key) with focus in the pane: the close is the browser's Back to the list.
    window.history.replaceState(null, '', '#reviews&stack=s7');
    shown = readRoute();
    mountNode(<Window open="s7" />);
    main.querySelector<HTMLElement>('[data-pane-button]')!.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    main.querySelector<HTMLElement>('[data-pane-button]')!.blur();
    closeInPlace({ page: 'reviews', project: null, thread: null, stack: null, layer: null }, back as unknown as History);
    await wait(60);
    expectFocusOn(main.querySelector('[data-reviews-row="row-7"]'), 'the row that opened the pane');
    await wait(1100);
    expectFocusOn(main.querySelector('[data-reviews-row="row-7"]'), 'the row that opened the pane, a second later');
    // The browser's Back before the pane's own close has put focus anywhere: the window puts it on that PR's row.
    paneMounted = false;
    remount();
    window.history.replaceState(null, '', '#reviews&stack=s7');
    shown = readRoute();
    (document.activeElement as HTMLElement | null)?.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    back.back();
    await wait(60);
    expectFocusOn(main.querySelector('[data-reviews-row="row-7"]'), 'the closed PR’s row');
    // Another page under Back still gets its heading.
    window.history.replaceState(null, '', '#board');
    shown = readRoute();
    (document.activeElement as HTMLElement | null)?.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    back.back();
    await wait(60);
    expectFocusOn(main.querySelector('[data-pulls-heading]'), 'the Reviews heading, reached from another page');
  } finally {
    window.removeEventListener('popstate', onTraverse);
    HTMLElement.prototype.getClientRects = rects;
    main.remove();
  }
});
