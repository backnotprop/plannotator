/**
 * The thread's PR card's ONE row of actions (PullActions.tsx; the owner's pick, option B, 2026-12-03), over a stubbed
 * fetch and forge (no Inbox, no forge).
 *
 * What regresses: the comment count back on a line of its own, said at zero, or "1 comments"; an action missing where
 * it belongs or shown where it must not be (Post decisions on a thread with none to post, or on Bitbucket); Open
 * review thread drawing an agent's mark as its icon, or a mark for an agent the review thread does not have (a
 * default), or a mark with no review thread; Add a PR not swapping the row for the field in place, or Escape / ×
 * not putting the row back with focus on ⋯; Escape in ⋯'s menu closing the whole card; Remove leaving focus nowhere;
 * several PRs losing their per-row Open review thread or the one Post decisions › choice; a phone's row keeping Post
 * decisions (it goes under ⋯ there) or losing Close.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullLink, InboxPullsAnswer, InboxThreadPullWire, InboxThreadPullsAnswer, InboxThreadPullState } from '@plannotator/core/inbox-types';
import { inboxThreadPullGroups, inboxThreadPullWire, parseInboxThreadPullRef } from '@plannotator/core/inbox-types';
import type { ForgeRefCardResult } from '@plannotator/core/forge-ref-card';
import { pullReviewLinks, type PullReviewLink } from './model';
import { expectFocusNotOn, expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPullsButton, PullsCard } = (hasDom ? await import('./ThreadPulls') : {}) as typeof import('./ThreadPulls');
const { RefCardView } = (hasDom ? await import('@plannotator/ui/components/RefHoverCard') : {}) as typeof import('@plannotator/ui/components/RefHoverCard');
const refCard = (hasDom ? await import('@plannotator/ui/utils/refCard') : null) as typeof import('@plannotator/ui/utils/refCard') | null;
const { Icon } = (hasDom ? await import('../icons') : {}) as typeof import('../icons');
const { GitLabIcon } = (hasDom ? await import('@plannotator/ui/components/GitLabIcon') : {}) as typeof import('@plannotator/ui/components/GitLabIcon');
const { BitbucketIcon } = (hasDom ? await import('@plannotator/ui/components/PRPlatformIcon') : {}) as typeof import('@plannotator/ui/components/PRPlatformIcon');

const THREAD = 'msg_01M5PA0000000000000000001';
const REVIEW = 'msg_01M5PA0000000000000000009';

let n = 0;
function pull(ref: string, state: InboxThreadPullState = 'open'): InboxThreadPullWire {
  const parsed = parseInboxThreadPullRef(ref);
  if (!('key' in parsed)) throw new Error(ref);
  n += 1;
  return inboxThreadPullWire({
    id: `${THREAD}:${parsed.key}`,
    project_id: 'prj_1',
    thread_id: THREAD,
    pull: parsed.key,
    url: parsed.url,
    added_by: { kind: 'agent', session: 'ses_a', host: 'codex', name: null },
    added_at: `2026-12-03T10:0${n}:00.000Z`,
    state,
    title: `Title of ${ref}`,
    base: 'main',
    head: `h${n}`,
    read_at: null,
  });
}
const answerOf = (pulls: InboxThreadPullWire[]): InboxThreadPullsAnswer => ({ pulls, groups: inboxThreadPullGroups(pulls), removed: [] });

/** The forge's card for a PR, with `comments`. */
const cardOf = (href: string, comments: number): ForgeRefCardResult => ({
  ok: true,
  fetchedAt: Date.now(),
  data: {
    platform: 'github', kind: 'pull', repo: 'charlie-dunn/harbor', number: 412, url: href, title: 'Retry the dock sync', state: 'open', author: null,
    createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z', closedAt: null, labels: [], assignees: [], comments, body: 'Body.', bodyCut: false, lastComment: null, linked: [],
    pull: { base: 'main', head: 'dock-sync-retry', additions: 148, deletions: 37, files: 6, review: null, checks: null },
  },
});

/** Reviews' list for these PRs; `agent`: the review thread's agent for the first one (none: no review thread). */
function reviewOf(pulls: InboxThreadPullWire[], agent: InboxPullLink['agent'] | 'no-thread', opened: PullReviewLink[] = []) {
  const listed = (wire: InboxThreadPullWire): InboxPull => ({
    key: wire.pull, platform: 'github', host: wire.host, repo: wire.repo, number: wire.number, url: wire.url, title: wire.title ?? '', author: 'charlie-dunn', mine: true, requested: false,
    state: 'open', base: wire.base ?? 'main', head: wire.head ?? 'x', head_repo: wire.repo, additions: 1, deletions: 1, files: 1, review: null, approved_by: null, reviewers: [], checks: null,
    updated_at: '2026-12-03T10:00:00.000Z', merged_at: null,
  });
  const links: Record<string, InboxPullLink> =
    agent === 'no-thread' ? {} : { [pulls[0]!.pull]: { via: 'url', thread_id: REVIEW, thread_subject: null, project_id: 'prj_1', agent, last: null, guide: null } };
  const model: InboxPullsAnswer = { fetched_at: null, hosts: [], pulls: pulls.map(listed), links, projects: {}, cards: {} };
  const linkOf = pullReviewLinks(model, null);
  return { linkOf, onOpen: (link: PullReviewLink) => void opened.push(link) };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let answer: InboxThreadPullsAnswer = answerOf([]);
let posts: Record<string, unknown>[] = [];
/** The server refuses a removal. */
let refuseRemove = false;

beforeEach(() => {
  if (!hasDom) return;
  n = 0;
  posts = [];
  refuseRemove = false;
  answer = answerOf([]);
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      if (Array.isArray(body.remove) && refuseRemove) return Response.json({ error: 'That PR could not be removed.' }, { status: 400 });
      if (Array.isArray(body.remove)) answer = answerOf(answer.pulls.filter((p) => !(body.remove as string[]).includes(p.url)));
      return Response.json(answer);
    }
    if (String(input).includes('decisions')) return Response.json({ post_to: 'comment' });
    return Response.json(answer);
  }) as typeof fetch;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  for (const el of document.querySelectorAll('[data-pr-popover]')) el.remove();
  refCard?.setRefCardTransport(null);
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
}
const popover = () => document.querySelector<HTMLElement>('[data-pr-popover]');
const q = (selector: string) => popover()!.querySelector<HTMLElement>(selector);
async function click(el: Element | null) {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
  await settle();
}
async function escapeOn(el: Element) {
  await act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
}
/** The row's controls, left to right (DOM order is the order drawn and the Tab order). */
const rowControls = () =>
  [...q('[data-pr-actions]')!.querySelectorAll<HTMLElement>(':scope > button, :scope > a')].map((el) =>
    el.hasAttribute('data-pr-review') ? 'review' : el.hasAttribute('data-pr-post') ? 'post' : el.hasAttribute('data-pr-forge') ? 'forge' : el.hasAttribute('data-pr-more') ? 'more' : el.hasAttribute('data-pr-post-choice') ? 'post-choice' : el.hasAttribute('data-pr-act-add') ? 'add' : '?',
  );

async function openOne(props: Partial<Parameters<typeof ThreadPullsButton>[0]> = {}, pr = pull('charlie-dunn/harbor#412'), comments = 3) {
  answer = answerOf([pr]);
  refCard!.setRefCardTransport(async (href) => cardOf(href, comments));
  act(() => root!.render(<ThreadPullsButton threadId={THREAD} summary={undefined} {...props} />));
  await settle();
  await click(host!.querySelector('[data-pr-button]'));
  return pr;
}

describe.skipIf(!hasDom)('the recap: the comment count in the numbers line', () => {
  const recap = (comments: number) => {
    const target = { platform: 'github' as const, host: 'github.com', owner: 'charlie-dunn', repo: 'harbor', kind: 'pull' as const, number: 412 };
    act(() => root!.render(<RefCardView target={target} href="https://github.com/charlie-dunn/harbor/pull/412" result={cardOf('https://github.com/charlie-dunn/harbor/pull/412', comments)} recap />));
    return host!;
  };
  test('"+148 −37 · 6 files · 3 comments", no foot (no count line, no Open on GitHub button)', () => {
    const card = recap(3);
    // The numbers' span: the counts, then the muted "· 6 files · 3 comments".
    const line = card.querySelector('[data-ref-card-comments]')!.parentElement!.parentElement!;
    expect(line.textContent!.replace(/\s+/g, ' ').trim()).toBe('+148 −37 · 6 files · 3 comments');
    expect(card.querySelector('[data-ref-card-foot]')).toBeNull();
    expect(card.querySelector('[data-ref-card-count]')).toBeNull();
    expect(card.querySelector('[data-ref-card-open]')).toBeNull();
  });
  test('one comment is singular; none says nothing', () => {
    expect(recap(1).querySelector('[data-ref-card-comments]')!.textContent!.trim()).toBe('· 1 comment');
    const none = recap(0);
    expect(none.querySelector('[data-ref-card-comments]')).toBeNull();
    expect(none.textContent).not.toContain('comment');
  });
  test('an answer with no pull details: no count and no stray " · " left behind', () => {
    const target = { platform: 'github' as const, host: 'github.com', owner: 'charlie-dunn', repo: 'harbor', kind: 'pull' as const, number: 412 };
    const result = cardOf('https://github.com/charlie-dunn/harbor/pull/412', 3);
    if (!result.ok) throw new Error('card');
    act(() => root!.render(<RefCardView target={target} href="https://github.com/charlie-dunn/harbor/pull/412" result={{ ...result, data: { ...result.data, pull: undefined } }} recap />));
    expect(host!.querySelector('[data-ref-card-comments]')).toBeNull();
    expect(host!.textContent).not.toContain('comment');
    // Every "·" is followed by words: none at the end, none doubled.
    expect(host!.textContent!.replace(/\s+/g, ' ')).not.toMatch(/·(?!\s*[\p{L}\p{N}+−])/u);
  });
  test('the hover card elsewhere keeps its foot and count', () => {
    const target = { platform: 'github' as const, host: 'github.com', owner: 'charlie-dunn', repo: 'harbor', kind: 'pull' as const, number: 412 };
    act(() => root!.render(<RefCardView target={target} href="https://github.com/charlie-dunn/harbor/pull/412" result={cardOf('https://github.com/charlie-dunn/harbor/pull/412', 3)} />));
    expect(host!.querySelector('[data-ref-card-foot] [data-ref-card-open]')).not.toBeNull();
    expect(host!.querySelector('[data-ref-card-comments]')).toBeNull();
  });
});

describe.skipIf(!hasDom)("one PR: the card's row", () => {
  test('in order: Open review thread, Post decisions, the forge, ⋯; the forge opens the PR, named as before', async () => {
    const pr = pull('charlie-dunn/harbor#412');
    await openOne({ onPost: () => undefined, review: reviewOf([pr], { host: 'codex', session: 'ses_review', name: 'Codex' }) }, pr);
    expect(q('[data-pr-one] [data-ref-card-comments]')!.textContent).toContain('3 comments');
    expect(rowControls()).toEqual(['review', 'post', 'forge', 'more']);
    const forge = q('[data-pr-forge]') as HTMLAnchorElement;
    expect([forge.getAttribute('aria-label'), forge.getAttribute('href'), forge.getAttribute('target')]).toEqual(['Open on GitHub', pr.url, '_blank']);
    expect(q('[data-pr-post]')!.getAttribute('aria-label')).toBe(`Post decisions on ${pr.ref}`);
    // The old foot, count line and Remove line are gone.
    expect(q('[data-ref-card-foot]')).toBeNull();
    expect(popover()!.textContent).not.toContain('from this thread');
  });

  test('no decisions to post: no Post decisions; Code review off: no Open review thread; a Bitbucket PR: no Post decisions either', async () => {
    await openOne({ review: reviewOf([pull('charlie-dunn/harbor#412')], 'no-thread') });
    expect(rowControls()).toEqual(['review', 'forge', 'more']);
    act(() => root!.unmount());
    root = createRoot(host!);
    await openOne({ onPost: () => undefined });
    expect(rowControls()).toEqual(['post', 'forge', 'more']);
    act(() => root!.unmount());
    root = createRoot(host!);
    await openOne({ onPost: () => undefined }, pull('https://bitbucket.org/acme/billing/pull-requests/7'));
    expect(rowControls()).toEqual(['forge', 'more']);
    expect(q('[data-pr-forge]')!.getAttribute('aria-label')).toBe('Open on Bitbucket');
  });

  test("the forge button draws that forge's own mark and says its name: GitHub, GitLab, Bitbucket (never a plain arrow)", async () => {
    /** The first path of a drawn mark, to tell the marks apart. */
    const markOf = (el: Element) => el.querySelector('svg path')?.getAttribute('d') ?? '';
    const scratch = document.createElement('div');
    const scratchRoot = createRoot(scratch);
    const drawn = (node: ReactNode) => {
      act(() => scratchRoot.render(<>{node}</>));
      return markOf(scratch);
    };
    const expected = { github: drawn(<Icon name="github" size={16} />), gitlab: drawn(<GitLabIcon />), bitbucket: drawn(<BitbucketIcon />) };
    const arrow = drawn(<Icon name="external" size={16} />);
    act(() => scratchRoot.unmount());
    const cases = [
      ['https://github.com/charlie-dunn/harbor/pull/412', 'github', 'Open on GitHub'],
      ['https://gitlab.com/charlie-dunn/fern-api/-/merge_requests/58', 'gitlab', 'Open on GitLab'],
      ['https://bitbucket.org/charlie-dunn/fern-api/pull-requests/7', 'bitbucket', 'Open on Bitbucket'],
    ] as const;
    for (const [url, platform, words] of cases) {
      const pr = pull(url);
      await openOne({}, pr);
      const forge = q('[data-pr-forge]')!;
      expect([forge.getAttribute('data-pr-forge'), forge.getAttribute('aria-label'), forge.getAttribute('href')]).toEqual([platform, words, pr.url]);
      expect(markOf(forge)).toBe(expected[platform]);
      expect(markOf(forge)).not.toBe(arrow);
      act(() => root!.unmount());
      for (const el of document.querySelectorAll('[data-pr-popover]')) el.remove();
      root = createRoot(host!);
    }
    expect(new Set(Object.values(expected)).size).toBe(3);
  });

  test("Open review thread keeps the neutral review icon; the review thread's own agent's mark trails it, named \"with <agent>\"", async () => {
    for (const [agent, name] of [
      [{ host: 'codex', session: 'ses_codex', name: null }, 'Codex'],
      [{ host: 'pi', session: 'ses_pi', name: 'Night shift' }, 'Night shift'],
    ] as const) {
      const pr = pull('charlie-dunn/harbor#412');
      const opened: PullReviewLink[] = [];
      await openOne({ review: reviewOf([pr], agent, opened) }, pr);
      const review = q('[data-pr-review]')!;
      expect(review.querySelector('.ib-prpa-ic [data-icon]')!.getAttribute('data-icon')).toBe('questionBubble');
      const mark = review.querySelector('[data-pr-review-agent]')!;
      expect(mark.getAttribute('data-pr-review-agent')).toBe(agent.host);
      // Named as two phrases, a comma between them.
      expect(review.getAttribute('aria-label')).toBe(`Open review thread, with ${name}`);
      // After the words, never before them.
      expect(review.querySelector('.ib-prpa-w')!.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await click(review);
      expect(opened).toEqual([{ kind: 'thread', threadId: REVIEW, agent: { host: agent.host, session: agent.session, name } }]);
      act(() => root!.unmount());
      root = createRoot(host!);
    }
  });

  test('no review thread yet: "Start a review", named by its words, no mark; one with no agent: "Open review thread", no mark', async () => {
    const pr = pull('charlie-dunn/harbor#412');
    const opened: PullReviewLink[] = [];
    await openOne({ review: reviewOf([pr], 'no-thread', opened) }, pr);
    expect(q('[data-pr-review]')!.getAttribute('data-pr-review')).toBe('launchpad');
    expect(q('[data-pr-review] [data-pr-review-agent]')).toBeNull();
    expect(q('[data-pr-review]')!.textContent).toBe('Start a review');
    // The name is the words shown, never the old "Open review thread".
    expect(q('[data-pr-review]')!.hasAttribute('aria-label')).toBe(false);
    // Still the PR's page in Reviews.
    await click(q('[data-pr-review]'));
    expect(opened).toEqual([{ kind: 'launchpad', stackId: expect.any(String) }]);
    act(() => root!.unmount());
    root = createRoot(host!);
    await openOne({ review: reviewOf([pr], null) }, pr);
    expect(q('[data-pr-review]')!.getAttribute('data-pr-review')).toBe('thread');
    expect(q('[data-pr-review]')!.textContent).toBe('Open review thread');
    expect(q('[data-pr-review] [data-pr-review-agent]')).toBeNull();
    act(() => root!.unmount());
    root = createRoot(host!);
    // An agent known by neither host nor name: no mark, never "with An agent".
    await openOne({ review: reviewOf([pr], { host: null, session: 'ses_x', name: null }) }, pr);
    expect(q('[data-pr-review] [data-pr-review-agent]')).toBeNull();
    expect(q('[data-pr-review]')!.hasAttribute('aria-label')).toBe(false);
    expect(popover()!.textContent).not.toContain('An agent');
  });

  test('the review link and its mark arriving after the first measure: Post decisions moves into ⋯, nothing pushed out', async () => {
    // The row is 350 px wide; its controls need 300 px, or 400 with the review link and its mark.
    const saved = { scroll: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth'), client: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth') };
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get(this: HTMLElement) { return this.hasAttribute('data-pr-actions') ? (this.querySelector('[data-pr-review-agent]') ? 400 : 300) : 0; } });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.hasAttribute('data-pr-actions') ? 350 : 0; } });
    try {
      const pr = pull('charlie-dunn/harbor#412');
      await openOne({ onPost: () => undefined }, pr);
      expect(rowControls()).toEqual(['post', 'forge', 'more']);
      act(() => root!.render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={() => undefined} review={reviewOf([pr], { host: 'codex', session: 'ses_c', name: 'Codex' })} />));
      await settle();
      expect(rowControls()).toEqual(['review', 'forge', 'more']);
      await click(q('[data-pr-more]'));
      expect([...popover()!.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(['Post decisions', 'Add a PR', 'Remove from this thread']);
    } finally {
      for (const [key, d] of [['scrollWidth', saved.scroll], ['clientWidth', saved.client]] as const) {
        if (d) Object.defineProperty(HTMLElement.prototype, key, d);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
      }
    }
  });

  test('⋯ holds Add a PR and Remove from this thread; Escape closes only the menu, focus back on ⋯', async () => {
    await openOne({ onPost: () => undefined });
    const more = q('[data-pr-more]')!;
    await click(more);
    const items = [...popover()!.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items).toEqual(['Add a PR', 'Remove from this thread']);
    await escapeOn(q('[role="menu"]') ?? q('[role="menuitem"]')!);
    expect(popover()).not.toBeNull();
    expect(q('[role="menuitem"]')).toBeNull();
    expectFocusOn(q('[data-pr-more]'), '⋯ in the row');
  });

  test('Add a PR: the row becomes the field in place; × puts the row back, focus on ⋯', async () => {
    await openOne({ onPost: () => undefined });
    await click(q('[data-pr-more]'));
    await click(q('[data-pr-menu-add]'));
    expect(q('[data-pr-actions]')).toBeNull();
    const input = q('[data-pr-add-input]') as HTMLInputElement;
    expect(input.getAttribute('placeholder')).toBe('Add a PR: owner/repo#123 or its link');
    expectFocusOn(input, 'the Add field');
    expect(q('[data-pr-add]')!.textContent).toBe('Add');
    await click(q('[data-pr-add-close]'));
    expect(q('[data-pr-add-input]')).toBeNull();
    expect(rowControls()).toEqual(['post', 'forge', 'more']);
    expectFocusOn(q('[data-pr-more]'), '⋯ in the row');
  });

  test('Add a PR, then Escape: the row is back, the card stays open, focus on ⋯', async () => {
    await openOne();
    await click(q('[data-pr-more]'));
    await click(q('[data-pr-menu-add]'));
    await escapeOn(q('[data-pr-add-input]')!);
    expect(popover()).not.toBeNull();
    expect(q('[data-pr-add-input]')).toBeNull();
    expectFocusOn(q('[data-pr-more]'), '⋯ in the row');
  });

  test('Remove from this thread: removed at once, says so with Undo, focus on Undo', async () => {
    const pr = await openOne();
    await click(q('[data-pr-more]'));
    await click(q(`[data-pr-remove="${pr.ref}"]`));
    expect(posts).toEqual([{ remove: [pr.url] }]);
    expect(q('[data-pr-removed]')!.textContent).toContain(`Removed ${pr.ref}`);
    expectFocusOn(q('[data-pr-undo]'), 'Undo');
  });

  test('Remove refused: the error, focus back on ⋯ (not the page); a later removal elsewhere does not pull focus to Undo', async () => {
    refuseRemove = true;
    const a = pull('charlie-dunn/harbor#412');
    const b = pull('charlie-dunn/harbor#418');
    const card = (pulls: InboxThreadPullWire[]) => <PullsCard threadId={THREAD} answer={answerOf(pulls)} onAnswer={() => {}} sheet={false} onClose={() => {}} />;
    act(() => root!.render(card([a])));
    await settle();
    const find = (selector: string) => document.querySelector<HTMLElement>(selector);
    await click(find('[data-pr-more]'));
    await click(find(`[role="menuitem"][data-pr-remove="${a.ref}"]`));
    expect(find('[data-pr-error]')!.textContent).toContain('could not be removed');
    expect(find('[data-pr-removed]')).toBeNull();
    expectFocusOn(find('[data-pr-more]'), '⋯ in the row');
    // A read since lists two; one is removed with its own ×: no jump to Undo (the refused removal's aim is gone).
    refuseRemove = false;
    answer = answerOf([a, b]);
    act(() => root!.render(card([a, b])));
    await settle();
    const x = find(`[data-pr-row] [data-pr-remove="${b.ref}"]`)!;
    x.focus();
    await click(x);
    expect(find('[data-pr-removed]')).not.toBeNull();
    expectFocusNotOn(find('[data-pr-undo]'), 'Undo');
  });
});

describe.skipIf(!hasDom)("several PRs: the card's row", () => {
  test("each PR keeps its own Open review thread line; one row under the list: Post decisions › (which PR) and Add a PR, in place", async () => {
    const a = pull('charlie-dunn/harbor#412');
    const b = pull('charlie-dunn/harbor#418', 'draft');
    answer = answerOf([a, b]);
    const posted: string[] = [];
    act(() => root!.render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={(ref) => posted.push(ref)} review={reviewOf([a, b], { host: 'codex', session: 'ses_c', name: 'Codex' })} />));
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    // The first has a review thread, the second none yet.
    expect([...popover()!.querySelectorAll('[data-pr-row] [data-pr-review]')].map((el) => [el.getAttribute('data-pr-review'), el.querySelector('.ib-prpop-rv-w')!.textContent])).toEqual([
      ['thread', 'Open review thread'],
      ['launchpad', 'Start a review'],
    ]);
    expect(popover()!.querySelectorAll('[data-pr-row] [data-pr-review] .ib-prpop-rv-with')).toHaveLength(1);
    expect(rowControls()).toEqual(['post-choice', 'add']);
    await click(q('[data-pr-post-choice]'));
    expect([...popover()!.querySelectorAll('[data-decision-post]')].map((el) => el.getAttribute('data-decision-post'))).toEqual([a.ref, b.ref]);
    await click(q(`[data-decision-post="${b.ref}"]`));
    expect(posted).toEqual([b.ref]);
    await click(q('[data-pr-act-add]'));
    expect(q('[data-pr-actions]')).toBeNull();
    await escapeOn(q('[data-pr-add-input]')!);
    expect(popover()).not.toBeNull();
    expectFocusOn(q('[data-pr-act-add]'), 'Add a PR in the row');
  });
});

describe.skipIf(!hasDom)("a phone's sheet", () => {
  test('the row keeps Open review thread, the forge and ⋯; Post decisions is under ⋯; Close stays', async () => {
    const saved = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px') || query.includes('pointer: coarse'), media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
    try {
      const pr = pull('charlie-dunn/harbor#412');
      const posted: string[] = [];
      await openOne({ onPost: (ref) => posted.push(ref), review: reviewOf([pr], { host: 'codex', session: 'ses_c', name: 'Codex' }) }, pr);
      expect(popover()!.hasAttribute('data-sheet')).toBe(true);
      expect(rowControls()).toEqual(['review', 'forge', 'more']);
      expect(q('.ib-prpop-close')!.textContent).toBe('Close');
      await click(q('[data-pr-more]'));
      expect([...popover()!.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(['Post decisions', 'Add a PR', 'Remove from this thread']);
      await click(q(`[role="menuitem"][data-pr-post="${pr.ref}"]`));
      expect(posted).toEqual([pr.ref]);
      expect(q('[data-pr-review] .ib-prpa-w')!.textContent).toBe('Open review thread');
      act(() => root!.unmount());
      root = createRoot(host!);
      // No review thread yet: the sheet's button reads the same as the card's.
      await openOne({ review: reviewOf([pr], 'no-thread') }, pr);
      expect(popover()!.hasAttribute('data-sheet')).toBe(true);
      expect(q('[data-pr-review]')!.textContent).toBe('Start a review');
    } finally {
      window.matchMedia = saved;
    }
  });
});
