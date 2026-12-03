/**
 * A stack's page offers the PR page's row for the whole stack (the owner, 2026-12-03: "treat stacked PRs like normal
 * PRs"; StackActions.tsx). What regresses:
 *  - Open the diff opening anything but the whole stack on its top open layer, or a row no longer opening its own layer;
 *  - Guided review or Picture it not opening the New review box with the stack's open layers (a merged one left out),
 *    or Picture it not asking for a Picture page;
 *  - a stack already in review getting a second thread from here instead of its own thread;
 *  - Guided review offered where New review cannot start it: a repository that is no project here, a linked machine's
 *    stack;
 *  - Start a thread offered for a stack (that thread becomes one PR's page).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPullStacks, type InboxPull, type InboxPullLink, type InboxPullsAnswer } from '@plannotator/core/inbox-types';
import type { PullViewScope } from '../pulls/viewScope';
import type { ReviewBoxPull } from '../compose/reviewBox';

const hasDom = typeof document !== 'undefined';
const { StackPage } = (hasDom ? await import('./StackPage') : {}) as typeof import('./StackPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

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
let savedFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  window.localStorage.clear();
  opened = [];
  boxes = [];
  threads = [];
  savedFetch = globalThis.fetch;
  // No thread is readable: a live thread's page then opens it on a press (the launchpad's rule).
  globalThis.fetch = (async () => Response.json({ error: 'not here' }, { status: 404 })) as unknown as typeof fetch;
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

function draw(pulls: InboxPull[] = layers, board: Partial<Pick<InboxPullsAnswer, 'links' | 'projects'>> = { links: {}, projects: PROJECTS }) {
  const stack = inboxPullStacks(pulls)[0]!;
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
  expect(boxes[0]!.opener).toBe(go('guide')!);
  expect(boxes[0]!.pick.projects).toEqual(['proj-ledger']);
  expect(boxes[0]!.pick.label).toBe('#2 to #4');
  expect(boxes[0]!.pick.stack.layers.filter((l) => l.state === 'open').map((l) => l.number)).toEqual([2, 3, 4]);
  click(go('picture')!);
  expect(boxes[1]!.ask).toBe('picture_it');
  expect(boxes[1]!.pick.label).toBe('#2 to #4');
});

test('a stack already in review goes to its thread, never to a second one', async () => {
  if (!hasDom) return;
  const link: InboxPullLink = { via: 'owner', thread_id: 'thr-review', thread_subject: null, project_id: 'proj-ledger', ask: 'guide', agent: { host: 'claude-code', session: null, name: 'Claude Code' }, last: null, guide: null };
  draw(layers, { links: { [key(2)]: link }, projects: PROJECTS });
  await settle();
  // The thread could not be read here: each ask opens it (as on a single PR's page).
  expect(go('guide')!.disabled).toBe(false);
  click(go('guide')!);
  click(go('picture')!);
  expect(boxes).toEqual([]);
  expect(threads).toEqual(['thr-review', 'thr-review']);
});

test('a repository that is no project here, or a linked machine’s stack, offers only Open the diff', () => {
  if (!hasDom) return;
  draw(layers, { links: {}, projects: {} });
  expect(go('guide')!.disabled).toBe(true);
  expect(go('picture')!.disabled).toBe(true);
  click(go('diff')!);
  expect(opened).toEqual([{ key: key(4), scope: 'stack' }]);
  draw(layers.map((l) => ({ ...l, machine: 'ibx_far' })));
  expect(go('guide')!.disabled).toBe(true);
  expect(go('picture')!.disabled).toBe(true);
  expect(boxes).toEqual([]);
});
