/**
 * A stack's page offers the PR page's row for the whole stack (the owner, 2026-12-03: "treat stacked PRs like normal
 * PRs"; StackActions.tsx). What regresses:
 *  - Open the diff opening anything but the whole stack on its top open layer, or a row no longer opening its own layer;
 *  - Guided review or Picture it not opening the New review box with the stack's open layers (a merged one left out),
 *    or Picture it not asking for a Picture page;
 *  - a stack already in review getting a second thread from here instead of its own thread;
 *  - a thread that only named a PR, or that reviews one member, taken for the stack's review thread: the row would
 *    ask that thread (posting a guide request into it) instead of starting a whole-stack review;
 *  - Guided review or Picture it drawn where neither can work from this computer (dead buttons): a repository that is
 *    no project here, a linked machine's stack;
 *  - the row drawn inside the page's header (a second header row);
 *  - Start a thread offered for a stack (that thread becomes one PR's page).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPullStacks, inboxReviewRows, type InboxPull, type InboxPullLink, type InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { PullViewScope } from '../pulls/viewScope';
import { forgetUnsentReview, reviewBoxPulls, type ReviewBoxPull } from '../compose/reviewBox';
import type { ComposeSent } from '../compose/composeResults';

const hasDom = typeof document !== 'undefined';
const { StackPage } = (hasDom ? await import('./StackPage') : {}) as typeof import('./StackPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');

const NOW = Date.parse('2026-12-03T12:00:00Z');
const REPO = 'harbor/ledger';
const key = (n: number) => `github.com/${REPO}#${n}`;
const pr = (number: number, head: string, base: string, over: Partial<InboxPull> = {}): InboxPull => ({
  key: key(number),
  platform: 'github',
  host: 'github.com',
  repo: REPO,
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  title: `Change ${number}`,
  author: 'charlie-dunn',
  mine: true,
  requested: false,
  state: 'open',
  base,
  head,
  head_repo: REPO,
  head_sha: String(number).padStart(40, 'a'),
  additions: 1,
  deletions: 1,
  files: 1,
  review: null,
  approved_by: null,
  reviewers: [],
  checks: 'success',
  conflicts: false,
  updated_at: '2026-12-03T10:00:00Z',
  merged_at: null,
  ...over,
});
// main ← #1 (merged) ← #2 ← #3 ← #4.
const layers = [pr(1, 'one', 'main', { state: 'merged', merged_at: '2026-12-02T10:00:00Z' }), pr(2, 'two', 'one'), pr(3, 'three', 'two'), pr(4, 'four', 'three')];
const PROJECTS = { [`github.com/${REPO}`]: ['proj-ledger'] };

let host: HTMLDivElement;
let root: Root;
let opened: { key: string; scope?: PullViewScope }[];
let boxes: { pick: ReviewBoxPull; opener: HTMLElement; ask?: 'picture_it' }[];
let threads: string[];
let posts: string[];
let savedFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  window.localStorage.clear();
  opened = [];
  boxes = [];
  threads = [];
  posts = [];
  savedFetch = globalThis.fetch;
  // No thread is readable: a live thread's page then opens it on a press (the launchpad's rule). A write is recorded.
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') posts.push(String(url));
    return Response.json({ error: 'not here' }, { status: 404 });
  }) as unknown as typeof fetch;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root.unmount());
  host.remove();
  globalThis.fetch = savedFetch;
});

// Reviews' rows as the server makes them (core `inboxReviewRows`) from the same links: no thread has sent a review yet.
function draw(pulls: InboxPull[] = layers, board: Partial<Pick<InboxPullsAnswer, 'links' | 'projects'>> = { links: {}, projects: PROJECTS }) {
  const stack = inboxPullStacks(pulls)[0]!;
  const reviews = { rows: inboxReviewRows({ threads: [], stacks: [stack], links: board.links ?? {}, pulls }) };
  act(() =>
    root.render(
      <SidebarProvider>
        <StackPage
          stack={stack}
          loading={false}
          board={{ pulls, ...board }}
          repoLabel="ledger"
          phone={false}
          now={NOW}
          onBack={() => {}}
          onOpenLayer={(pull, scope) => opened.push({ key: pull.key, ...(scope ? { scope } : {}) })}
          review={{
            onNewReview: (pick, opener, ask) => boxes.push({ pick, opener, ...(ask ? { ask } : {}) }),
            onOpenThread: (id) => threads.push(id),
            onOpenGuide: () => {},
            onOpenPicture: () => {},
            onAsked: () => {},
            reviews,
          }}
        />
      </SidebarProvider>,
    ),
  );
}
const go = (what: string) => host.querySelector<HTMLButtonElement>(`[data-pr-stack-actions] [data-launch-go="${what}"]`);
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

test('Open the diff opens the whole stack on its top open layer; a row still opens its own layer', () => {
  if (!hasDom) return;
  draw();
  expect([...host.querySelectorAll('[data-pr-stack-actions] [data-launch-go]')].map((b) => b.textContent)).toEqual(['Open the diff', 'Guided review', 'Picture it']);
  click(go('diff')!);
  expect(opened).toEqual([{ key: key(4), scope: 'stack' }]);
  click(host.querySelector(`[data-pr-layer="${key(3)}"]`)!);
  expect(opened[1]).toEqual({ key: key(3) });
});

test('a stack with one open layer left opens that layer’s own diff', () => {
  if (!hasDom) return;
  draw([layers[0]!, layers[1]!]);
  click(go('diff')!);
  expect(opened).toEqual([{ key: key(2), scope: 'layer' }]);
});

test('Guided review and Picture it open the New review box with the stack’s open layers', () => {
  if (!hasDom) return;
  draw();
  click(go('guide')!);
  expect(boxes).toHaveLength(1);
  expect(boxes[0]!.ask).toBeUndefined();
  expect(boxes[0]!.opener === go('guide')).toBe(true);
  expect(boxes[0]!.pick.projects).toEqual(['proj-ledger']);
  expect(boxes[0]!.pick.label).toBe('#2 to #4');
  expect(boxes[0]!.pick.stack.layers.filter((l) => l.state === 'open').map((l) => l.number)).toEqual([2, 3, 4]);
  click(go('picture')!);
  expect(boxes[1]!.ask).toBe('picture_it');
  expect(boxes[1]!.pick.label).toBe('#2 to #4');
});

const linkTo = (thread: string, via: InboxPullLink['via'] = 'owner'): InboxPullLink => ({ via, thread_id: thread, thread_subject: null, project_id: 'proj-ledger', ...(via === 'owner' ? { ask: 'guide' as const } : {}), agent: { host: 'claude-code', session: null, name: 'Claude Code' }, last: null, guide: null });

test('a stack whose review thread holds every open layer asks that thread, never a second one', async () => {
  if (!hasDom) return;
  const link = linkTo('thr-review');
  draw(layers, { links: { [key(2)]: link, [key(3)]: link, [key(4)]: link }, projects: PROJECTS });
  await settle();
  // The thread could not be read here: each ask opens it (as on a single PR's page).
  expect(go('guide')!.disabled).toBe(false);
  click(go('guide')!);
  click(go('picture')!);
  expect(boxes).toEqual([]);
  expect(threads).toEqual(['thr-review', 'thr-review']);
});

test('a thread that only named a layer is no review: the row starts a whole-stack review, and never asks it', async () => {
  if (!hasDom) return;
  draw(layers, { links: { [key(2)]: linkTo('thr-chat', 'url') }, projects: PROJECTS });
  await settle();
  click(go('guide')!);
  expect(threads).toEqual([]);
  expect(posts).toEqual([]);
  expect(boxes).toHaveLength(1);
  expect(boxes[0]!.pick.label).toBe('#2 to #4');
  expect(boxes[0]!.pick.thread).toBeNull();
});

test('a thread that reviews one member is that member’s: the stack’s row still starts a whole-stack review', async () => {
  if (!hasDom) return;
  draw(layers, { links: { [key(3)]: linkTo('thr-member') }, projects: PROJECTS });
  await settle();
  click(go('guide')!);
  click(go('picture')!);
  expect(threads).toEqual([]);
  expect(posts).toEqual([]);
  expect(boxes.map((b) => [b.pick.label, b.ask ?? null])).toEqual([
    ['#2 to #4', null],
    ['#2 to #4', 'picture_it'],
  ]);
  expect(boxes[0]!.pick.stack.layers.filter((l) => l.state === 'open').map((l) => l.number)).toEqual([2, 3, 4]);
});

test('with one member in its own review, the New review box keeps the whole stack, and its Send ties every open layer', async () => {
  if (!hasDom) return;
  const links = { [key(3)]: linkTo('thr-member') };
  draw(layers, { links, projects: PROJECTS });
  click(go('guide')!);
  const pick = boxes[0]!.pick;
  // The box's own list, from Reviews' rows: it lists this stack as in review by the member's thread.
  const stack = inboxPullStacks(layers)[0]!;
  const listed = reviewBoxPulls({ rows: inboxReviewRows({ threads: [], stacks: [stack], links, pulls: layers }), projects: PROJECTS } as never, new Map([['proj-ledger', 'ledger']]));
  expect(listed[0]!.thread?.id).toBe('thr-member');
  const owners: unknown[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/pulls/owner')) owners.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  const sent: ComposeSent[] = [];
  const session = { session: 'ses_ledger', host: 'claude-code', started_at: '2026-12-03T08:00:00.000Z', last_seen_at: '2026-12-03T11:59:00.000Z', busy: false, idle_since: null, last_thread: null };
  const transport = {
    sessions: async () => ({ serverSession: 's', home: '/home/charlie', projects: [{ project: { id: 'proj-ledger', name: 'ledger', root: '/home/charlie/ledger' }, sessions: [session] }] }),
    startThread: async () => ({ thread_id: 'thr-stack' }),
    drafts: false,
    uploads: false,
  };
  act(() =>
    root.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <ComposeDialog request={{ review: { pick } }} reviewPulls={listed} phone={false} current={null} lastSent={null} home={null} transport={transport as never} onSent={(s) => sent.push(s)} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />
        </div>
      </SidebarProvider>,
    ),
  );
  for (let i = 0; i < 6; i += 1) await settle();
  expect(host.querySelector('[data-review-pick]')?.getAttribute('data-review-pick')).toBe(pick.id);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-compose-send]')!.click());
  for (let i = 0; i < 6; i += 1) await settle();
  expect(sent[0]?.pullKeys).toEqual([key(2), key(3), key(4)]);
  forgetUnsentReview();
});

test('a repository that is no project here, or a linked machine’s stack, draws only Open the diff: no dead buttons', () => {
  if (!hasDom) return;
  const drawn = () => [...host.querySelectorAll('[data-pr-stack-actions] [data-launch-go]')].map((b) => b.getAttribute('data-launch-go'));
  draw(layers, { links: {}, projects: {} });
  expect(drawn()).toEqual(['diff']);
  click(go('diff')!);
  expect(opened).toEqual([{ key: key(4), scope: 'stack' }]);
  draw(layers.map((l) => ({ ...l, machine: 'ibx_far' })));
  expect(drawn()).toEqual(['diff']);
  expect(boxes).toEqual([]);
});

test('the row sits right after the page’s header, not in it', () => {
  if (!hasDom) return;
  draw();
  const head = host.querySelector('header.ib-prst-head')!;
  expect(head.querySelector('[data-pr-stack-actions]')).toBeNull();
  expect(head.nextElementSibling?.hasAttribute('data-pr-stack-actions')).toBe(true);
});
