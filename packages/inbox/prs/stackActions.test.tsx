/**
 * A stack's page offers the PR page's row for the whole stack (the owner, 2026-12-03: "treat stacked PRs like normal
 * PRs"; StackActions.tsx). What regresses:
 *  - Open the diff opening anything but the whole stack on its top open layer, or a row no longer opening its own layer;
 *  - with no live review thread, Guided review or Picture it not opening the New review box with the stack's open
 *    layers (a merged one left out);
 *  - a live review thread that holds some or all open layers losing them to a new thread, or not being the thread the
 *    row asks (and names): Reviews lists the stack under it;
 *  - with two live review threads, anything started or re-tied from here, or a thread left without its line;
 *  - a thread that only named a layer, an ended agent's thread, or any link while Reviews' rows are not read, taken
 *    for a review thread and asked (a guide request posted into it);
 *  - Guided review or Picture it drawn where neither can work from this computer (dead buttons);
 *  - the row drawn inside the page's header (a second header row).
 *
 * Each case says what the row draws, what Guided review does, and which thread holds which open layer afterwards
 * (the links, then each `pulls/owner` the page posted, then a box's Send, which ties its pick's open layers to "new").
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPullStacks, inboxReviewRows, type InboxPull, type InboxPullLink, type InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { PullViewScope } from '../pulls/viewScope';
import type { ReviewBoxPull } from '../compose/reviewBox';
import { openLayers } from '../pulls/model';

const hasDom = typeof document !== 'undefined';
const { StackPage } = (hasDom ? await import('./StackPage') : {}) as typeof import('./StackPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { forgetPullGuideRequests } = (hasDom ? await import('../pulls/usePullThreadGuide') : {}) as typeof import('../pulls/usePullThreadGuide');
const { forgetPictureItRequests } = (hasDom ? await import('../pulls/usePictureItAsk') : {}) as typeof import('../pulls/usePictureItAsk');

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
type Links = Record<string, InboxPullLink>;

/** A thread's link: handed the PR (`owner`, no ask yet) or only naming it (`url`); `ended`: its agent ended. */
const linkTo = (thread: string, via: InboxPullLink['via'] = 'owner', ended = false): InboxPullLink => ({
  via,
  thread_id: thread,
  thread_subject: null,
  project_id: 'proj-ledger',
  agent: { host: 'claude-code', session: `ses_${thread}`, name: 'Claude Code', ...(ended ? { ended: true } : {}) },
  last: null,
  guide: null,
});

/** A live thread the page can read: the person's hand-off and the agent's answer, so an ask is a reply to it. */
const threadOf = (id: string) => {
  const ask = { id: `${id}-ask`, project_id: 'proj-ledger', thread_id: id, reply_to: null, author: { kind: 'person' }, subject: 'Review', subject_question: null, body: 'Review it.', created_at: '2026-12-03T09:00:00.000Z', resolved_at: null, idempotency_key: 'k', to: { host: 'claude-code', session: `ses_${id}` } };
  const answer = { ...ask, id: `${id}-answer`, reply_to: ask.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: 'Claude Code' }, body: 'Looking.', to: undefined, wakes: true, created_at: '2026-12-03T09:10:00.000Z' };
  return { thread_id: id, project: { id: 'proj-ledger', key: 'ledger', name: 'ledger', root: '/home/charlie/ledger', created_at: '2026-12-01T09:00:00.000Z' }, subject: 'Review', thread_name: 'Review', resolved_at: null, messages: [ask, answer] };
};

let host: HTMLDivElement;
let root: Root;
let opened: { key: string; scope?: PullViewScope }[];
let boxes: { pick: ReviewBoxPull; opener: HTMLElement; ask?: 'picture_it' }[];
let threads: string[];
let posts: { path: string; body: Record<string, unknown> }[];
let savedFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  window.localStorage.clear();
  forgetPullGuideRequests();
  forgetPictureItRequests();
  opened = [];
  boxes = [];
  threads = [];
  posts = [];
  savedFetch = globalThis.fetch;
  // Every thread is readable; every write is recorded.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1');
    const path = url.pathname.replace(/^.*\/api\/inbox/, '');
    if (init?.method && init.method !== 'GET') {
      posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) });
      if (path.endsWith('/reply')) return Response.json({ message: { id: 'msg_reply' }, replayed: false });
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/api/skills')) return Response.json({ skills: [] });
    const thread = /^\/threads\/([^/]+)$/.exec(path)?.[1];
    if (thread) return Response.json({ serverSession: 's', cursor: 1, thread: threadOf(thread) });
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

/** Reviews' rows as the server makes them (core `inboxReviewRows`) from the same links; `reviews: false`: not read. */
function draw(pulls: InboxPull[] = layers, board: Partial<Pick<InboxPullsAnswer, 'links' | 'projects'>> = { links: {}, projects: PROJECTS }, reviews = true) {
  const stack = inboxPullStacks(pulls)[0]!;
  const rows = reviews ? { rows: inboxReviewRows({ threads: [], stacks: [stack], links: board.links ?? {}, pulls }) } : null;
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
            reviews: rows,
          }}
        />
      </SidebarProvider>,
    ),
  );
}
const go = (what: string) => host.querySelector<HTMLButtonElement>(`[data-pr-stack-actions] [data-launch-go="${what}"]`);
const drawn = () => [...host.querySelectorAll('[data-pr-stack-actions] [data-launch-go]')].map((b) => b.getAttribute('data-launch-go'));
const threadLines = () => [...host.querySelectorAll('[data-pr-stack-actions] [data-launch-line="thread"]')].map((l) => l.getAttribute('data-pulls-thread'));
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
/** Who holds each open layer (#2, #3, #4) afterwards: the links, then the page's `pulls/owner` posts, then each box's Send. */
function holders(links: Links): Record<number, string | null> {
  const held: Record<string, string | null> = Object.fromEntries([2, 3, 4].map((n) => [key(n), links[key(n)]?.thread_id ?? null]));
  for (const post of posts) if (post.path === '/pulls/owner') for (const k of post.body.keys as string[]) held[k] = String(post.body.thread_id);
  for (const box of boxes) for (const layer of openLayers(box.pick.stack)) held[layer.key] = 'new';
  return { 2: held[key(2)]!, 3: held[key(3)]!, 4: held[key(4)]! };
}
const owners = () => posts.filter((p) => p.path === '/pulls/owner').map((p) => ({ keys: p.body.keys, thread: p.body.thread_id, ask: p.body.ask }));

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

test('no thread: Guided review and Picture it open the New review box with the stack’s open layers', () => {
  if (!hasDom) return;
  draw();
  expect(threadLines()).toEqual([]);
  click(go('guide')!);
  expect(boxes).toHaveLength(1);
  expect(boxes[0]!.ask).toBeUndefined();
  expect(boxes[0]!.opener === go('guide')).toBe(true);
  expect(boxes[0]!.pick.projects).toEqual(['proj-ledger']);
  expect(boxes[0]!.pick.label).toBe('#2 to #4');
  click(go('picture')!);
  expect(boxes[1]!.ask).toBe('picture_it');
  expect(boxes[1]!.pick.label).toBe('#2 to #4');
  expect(holders({})).toEqual({ 2: 'new', 3: 'new', 4: 'new' });
});

test('a thread that only named a layer is no review: its line names it, the box starts a whole-stack review, it is never asked', async () => {
  if (!hasDom) return;
  const links = { [key(2)]: linkTo('thr-chat', 'url') };
  draw(layers, { links, projects: PROJECTS });
  await settle();
  expect(drawn()).toEqual(['diff', 'guide', 'picture']);
  expect(threadLines()).toEqual(['thr-chat']);
  click(go('guide')!);
  expect(posts).toEqual([]);
  expect(boxes.map((b) => [b.pick.label, b.pick.thread])).toEqual([['#2 to #4', null]]);
  expect(holders(links)).toEqual({ 2: 'new', 3: 'new', 4: 'new' });
});

// One live review thread holds some or all open layers: the row is that thread's; Guided review and Picture it ask it
// about the whole stack, which ties every open layer to it. Nothing goes to a new thread.
for (const [name, held] of [
  ['one layer', [3]],
  ['two of three layers', [2, 3]],
] as const) {
  test(`one review thread on ${name}: the row names it, Guided review asks it about the whole stack, and it then holds every open layer`, async () => {
    if (!hasDom) return;
    const links: Links = Object.fromEntries(held.map((n) => [key(n), linkTo('thr-1')]));
    draw(layers, { links, projects: PROJECTS });
    await settle();
    expect(drawn()).toEqual(['diff', 'guide', 'picture']);
    expect(threadLines()).toEqual(['thr-1']);
    click(go('guide')!);
    await settle();
    expect(boxes).toEqual([]);
    expect(posts.some((p) => p.path === '/messages/thr-1-answer/reply')).toBe(true);
    expect(owners()).toEqual([{ keys: [key(2), key(3), key(4)], thread: 'thr-1', ask: 'guide' }]);
    expect(holders(links)).toEqual({ 2: 'thr-1', 3: 'thr-1', 4: 'thr-1' });
    click(go('picture')!);
    await settle();
    expect(owners()[1]).toEqual({ keys: [key(2), key(3), key(4)], thread: 'thr-1', ask: 'picture_it' });
    expect(boxes).toEqual([]);
  });
}

for (const [name, pulls] of [
  ['with no merged layer', layers.slice(1)],
  ['with a merged fourth', layers],
] as const) {
  test(`one review thread on all three open layers, ${name}: Guided review asks it about the open layers`, async () => {
    if (!hasDom) return;
    const links: Links = { [key(2)]: linkTo('thr-1'), [key(3)]: linkTo('thr-1'), [key(4)]: linkTo('thr-1') };
    draw([...pulls], { links, projects: PROJECTS });
    await settle();
    expect(drawn()).toEqual(['diff', 'guide', 'picture']);
    expect(threadLines()).toEqual(['thr-1']);
    click(go('guide')!);
    await settle();
    expect(boxes).toEqual([]);
    expect(owners()).toEqual([{ keys: [key(2), key(3), key(4)], thread: 'thr-1', ask: 'guide' }]);
    expect(holders(links)).toEqual({ 2: 'thr-1', 3: 'thr-1', 4: 'thr-1' });
  });
}

test('an ended agent’s thread is no live review: its line says it ended, and a new review takes the layers it had', async () => {
  if (!hasDom) return;
  const gone = linkTo('thr-gone', 'owner', true);
  const links: Links = { [key(2)]: gone, [key(3)]: gone, [key(4)]: gone };
  draw(layers, { links, projects: PROJECTS });
  await settle();
  expect(drawn()).toEqual(['diff', 'guide', 'picture']);
  expect(threadLines()).toEqual(['thr-gone']);
  expect(host.querySelector('[data-launch-line="thread"]')!.textContent).toContain('ended');
  click(go('guide')!);
  expect(posts).toEqual([]);
  expect(boxes.map((b) => b.pick.label)).toEqual(['#2 to #4']);
  expect(holders(links)).toEqual({ 2: 'new', 3: 'new', 4: 'new' });
});

test('two review threads hold the stack’s layers: only Open the diff and a Thread line each; nothing is started or re-tied', async () => {
  if (!hasDom) return;
  const links: Links = { [key(2)]: linkTo('thr-1'), [key(3)]: linkTo('thr-2'), [key(4)]: linkTo('thr-2') };
  draw(layers, { links, projects: PROJECTS });
  await settle();
  expect(drawn()).toEqual(['diff']);
  expect(threadLines()).toEqual(['thr-1', 'thr-2']);
  click(host.querySelector('[data-launch-line="thread"][data-pulls-thread="thr-2"]')!);
  expect(threads).toEqual(['thr-2']);
  expect(posts).toEqual([]);
  expect(boxes).toEqual([]);
  expect(holders(links)).toEqual({ 2: 'thr-1', 3: 'thr-2', 4: 'thr-2' });
});

test('Reviews’ rows not read while a live thread holds a layer: its line names it, and nothing is started or re-tied from here', async () => {
  if (!hasDom) return;
  // Read, Reviews would list this stack under thr-1 (the case above); not read, the row cannot tell a review from a
  // thread that only named a PR, so it neither asks thr-1 nor starts a review that would take thr-1's layers.
  const links: Links = { [key(2)]: linkTo('thr-1'), [key(3)]: linkTo('thr-1'), [key(4)]: linkTo('thr-1') };
  draw(layers, { links, projects: PROJECTS }, false);
  await settle();
  expect(drawn()).toEqual(['diff']);
  expect(threadLines()).toEqual(['thr-1']);
  expect(posts).toEqual([]);
  expect(boxes).toEqual([]);
  expect(holders(links)).toEqual({ 2: 'thr-1', 3: 'thr-1', 4: 'thr-1' });
});

test('Reviews’ rows not read and no thread on any layer: the box still starts a whole-stack review', async () => {
  if (!hasDom) return;
  draw(layers, { links: {}, projects: PROJECTS }, false);
  await settle();
  expect(drawn()).toEqual(['diff', 'guide', 'picture']);
  click(go('guide')!);
  await settle();
  expect(boxes.map((b) => b.pick.label)).toEqual(['#2 to #4']);
});

test('a repository that is no project here, or a linked machine’s stack, draws only Open the diff: no dead buttons', () => {
  if (!hasDom) return;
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
