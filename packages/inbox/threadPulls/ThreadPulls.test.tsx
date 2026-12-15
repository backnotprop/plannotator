/**
 * A thread's PRs in the window (approval "inbox-pr-binding", 2026-11-08): the
 * row's mark, the thread's button and its card, over a stubbed fetch (no
 * Inbox, no forge).
 *
 * What regresses: a count that is missing, wrong or past "9+"; the mark
 * showing a merged PR while one is still open; a screen reader hearing
 * nothing of the PRs; the button drawn on a thread with none; a stack shown
 * out of order or mixed with the others; a remove that sends the wrong ref or
 * cannot be undone; a refused add that says nothing; a change to another
 * thread making this one read again; and a read nobody waits for any more
 * left running (a hover that ended, a thread closed: each held one of the
 * browser's six connections to the Inbox until threads stopped opening), or a
 * card left on "Loading…" for ever when the read gets no answer. With Code
 * review on, "Open review thread" on a row it should not be on (merged, a PR
 * Reviews does not list), the thread's own review linking back to itself instead
 * of "Open in Reviews", missing where it should be,
 * going to the wrong place, or taking over the row's own link to the forge.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPull, InboxPullLink, InboxPullsAnswer, InboxReviewRow, InboxThreadPullWire, InboxThreadPullsAnswer, InboxThreadPullsSummary, InboxThreadPullState } from '@plannotator/core/inbox-types';
import { inboxPullStacks, inboxThreadPullGroups, inboxThreadPullWire, parseInboxThreadPullRef } from '@plannotator/core/inbox-types';
import { toolProblem } from '@plannotator/core/problem-words';
import { pullReviewLinks, pullsMarkWords, threadPullsBus, type PullReviewLink } from './model';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { RowPullsMark, ThreadPullsButton } = (hasDom ? await import('./ThreadPulls') : {}) as typeof import('./ThreadPulls');

const THREAD = 'msg_01M5PR0000000000000000001';
const OTHER = 'msg_01M5PR0000000000000000002';

let n = 0;
function pull(ref: string, state: InboxThreadPullState, base: string, head: string, extra: Partial<InboxThreadPullWire> = {}): InboxThreadPullWire {
  const parsed = parseInboxThreadPullRef(ref);
  if (!('key' in parsed)) throw new Error(ref);
  n += 1;
  return {
    ...inboxThreadPullWire({
      id: `${THREAD}:${parsed.key}`,
      project_id: 'prj_1',
      thread_id: THREAD,
      pull: parsed.key,
      url: parsed.url,
      added_by: { kind: 'agent', session: 'ses_a', host: 'claude-code', name: null },
      added_at: `2026-11-08T10:0${n}:00.000Z`,
      state,
      title: `Title of ${ref}`,
      base,
      head,
      read_at: null,
    }),
    ...extra,
  };
}

function answerOf(pulls: InboxThreadPullWire[], removed: InboxThreadPullWire[] = []): InboxThreadPullsAnswer {
  return { pulls, groups: inboxThreadPullGroups(pulls), removed };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let reads: string[] = [];
let posts: { path: string; body: Record<string, unknown> }[] = [];
let answer: InboxThreadPullsAnswer = answerOf([]);
let postAnswer: (body: Record<string, unknown>) => Response = () => Response.json(answer);
/** How a read answers: at once by default; a test may hold it (never answering) or fail it. */
let readAnswer: (signal: AbortSignal | null | undefined) => Promise<Response> = async () => Response.json(answer);
/** Each read's signal, to see whether the window let go of it. */
let readSignals: (AbortSignal | null | undefined)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  n = 0;
  reads = [];
  posts = [];
  answer = answerOf([]);
  postAnswer = () => Response.json(answer);
  readAnswer = async () => Response.json(answer);
  readSignals = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return postAnswer(posts.at(-1)!.body);
    }
    reads.push(path);
    readSignals.push(init?.signal);
    return readAnswer(init?.signal);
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
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
}

function render(node: React.ReactNode) {
  act(() => root!.render(node));
}

const popover = () => document.querySelector<HTMLElement>('[data-pr-popover]');
const click = async (el: Element | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe.skipIf(!hasDom)('the row mark', () => {
  const summary = (count: number, state: InboxThreadPullState): InboxThreadPullsSummary => ({ count, headline: { key: 'github.com/northwind/billing-svc#431', state } });

  test('one PR: its state icon and no count; several: the count over the corner, "9+" past nine', () => {
    render(<RowPullsMark threadId={THREAD} summary={summary(1, 'merged')} />);
    const mark = host!.querySelector('[data-pr-mark]')!;
    expect(mark.getAttribute('data-pr-mark')).toBe('merged');
    expect(mark.querySelector('.ib-cnt')).toBeNull();
    render(<RowPullsMark threadId={THREAD} summary={summary(3, 'open')} />);
    expect(host!.querySelector('.ib-cnt')!.textContent).toBe('3');
    expect(host!.querySelector('.ib-cnt')!.hasAttribute('data-wide')).toBe(false);
    render(<RowPullsMark threadId={THREAD} summary={summary(14, 'draft')} />);
    // Two characters take the badge's fixed wide width (whole pixels), not their text's.
    expect(host!.querySelector('.ib-cnt')!.textContent).toBe('9+');
    expect(host!.querySelector('.ib-cnt')!.hasAttribute('data-wide')).toBe(true);
    // The count sits in the shared badge's host, so the icon is cut under it.
    expect(host!.querySelector('.ib-cnt')!.parentElement!.classList.contains('ib-cnt-host')).toBe(true);
  });

  test('a screen reader hears the PRs in the row: the count and the one in play', () => {
    render(<RowPullsMark threadId={THREAD} summary={summary(3, 'open')} />);
    expect(host!.querySelector('[data-pr-mark] .ib-sr')!.textContent).toBe('3 pull requests, #431 open');
    expect(pullsMarkWords(summary(1, 'merged'), '#12')).toBe('Pull request #12, merged');
    expect(pullsMarkWords(summary(1, 'unknown'), '#12')).toBe('Pull request #12');
  });

  test('a hover that ends lets go of its read; a read with no answer says so instead of "Loading…" for ever', async () => {
    // A read that never answers unless the window aborts it (a stuck forge on an Inbox before the fix).
    readAnswer = (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    render(<RowPullsMark threadId={THREAD} summary={summary(1, 'open')} />);
    const mark = host!.querySelector('[data-pr-mark]')!;
    const hover = async (type: 'pointerover' | 'pointerout') => {
      await act(async () => mark.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' })));
    };
    const wait = (ms: number) => act(async () => await new Promise((r) => setTimeout(r, ms)));
    await hover('pointerover');
    await wait(450);
    expect(popover()).not.toBeNull();
    expect(reads).toHaveLength(1);
    expect(popover()!.querySelector('[aria-busy="true"]')!.textContent).toBe('Loading…');
    // The list shifted the row from under the resting pointer (a banner drawn above it): the mark gets a pointerout
    // the pointer never made. The card stays: nothing closes under the person.
    await act(async () => mark.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: host })));
    await wait(300);
    expect(popover()).not.toBeNull();
    // The pointer moves off the mark and the card: the hover ended.
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })));
    await wait(300);
    expect(popover()).toBeNull();
    // The card closed: its read is aborted, so it holds no connection.
    expect(readSignals[0]?.aborted).toBe(true);
    // Hovered again, the read fails (the Inbox did not answer): the card says so, plainly.
    readAnswer = async () => {
      throw new TypeError('Failed to fetch');
    };
    await hover('pointerover');
    await wait(450);
    await settle();
    expect(reads).toHaveLength(2);
    expect(popover()!.querySelector('[data-pr-failed]')!.textContent).toBe('The Inbox did not answer. Try again in a moment.');
    expect(popover()!.querySelector('[aria-busy="true"]')).toBeNull();
    // Once a read answers, what it knows shows (and stays, even if a later read fails).
    readAnswer = async () => Response.json(answerOf([pull('o/r#1', 'open', 'main', 'a'), pull('o/r#2', 'draft', 'main', 'b')]));
    await act(async () => threadPullsBus.emit(THREAD));
    await settle();
    expect(popover()!.querySelector('[data-pr-failed]')).toBeNull();
    expect(popover()!.querySelectorAll('[data-pr-row]')).toHaveLength(2);
    readAnswer = async () => {
      throw new TypeError('Failed to fetch');
    };
    await act(async () => threadPullsBus.emit(THREAD));
    await settle();
    expect(popover()!.querySelectorAll('[data-pr-row]')).toHaveLength(2);
  });

  test('no PRs, no mark, and no read', async () => {
    render(<RowPullsMark threadId={THREAD} summary={undefined} />);
    await settle();
    expect(host!.querySelector('[data-pr-mark]')).toBeNull();
    expect(reads).toEqual([]);
  });
});

describe.skipIf(!hasDom)("the thread's button and its card", () => {
  test('a thread with no PRs has no button', async () => {
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(host!.querySelector('[data-pr-button]')).toBeNull();
  });

  test("the ⋯ menu's Add a pull request on a thread with none opens the card on its Add field", async () => {
    let done = 0;
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} adding onAddingDone={() => (done += 1)} />);
    await settle();
    const card = popover()!;
    expect(card).not.toBeNull();
    expect(card.querySelector('.ib-prpop-empty')!.textContent).toBe('No pull requests on this thread.');
    expectFocusOn(card.querySelector('[data-pr-add-input]'), 'the Add field');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(done).toBe(1);
  });

  test('the button shows the PR in play with the count; its card lists the stack base first, then the others with no heading, with states', async () => {
    const base = pull('northwind/billing-svc#430', 'merged', 'main', 'model');
    const related = pull('northwind/web-app#1309', 'closed', 'main', 'flag');
    const top = pull('northwind/billing-svc#431', 'open', 'model', 'schedule', { checks: 'failing', review: 'review_required' });
    answer = answerOf([top, related, base]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(reads).toEqual([`/api/inbox/threads/${THREAD}/pulls`]);
    const button = host!.querySelector('[data-pr-button]')!;
    expect(button.getAttribute('data-pr-button')).toBe('open');
    // On a computer the count is a number after the icon, as the bar's other buttons have theirs: no badge over it.
    expect(button.querySelector('.ib-artbtn-n')!.textContent).toBe('3');
    expect(button.querySelector('.ib-cnt')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('3 pull requests, #431 open');
    await click(button);
    const card = popover()!;
    expect(card.getAttribute('role')).toBe('dialog');
    expect(card.querySelector('.ib-prpop-head')!.textContent).toContain('2 repositories');
    const groups = [...card.querySelectorAll('[data-pr-group]')].map((g) => [g.getAttribute('data-pr-group'), [...g.querySelectorAll('[data-pr-row]')].map((r) => r.getAttribute('data-pr-row'))]);
    expect(groups).toEqual([
      ['stack', ['northwind/billing-svc#430', 'northwind/billing-svc#431']],
      ['related', ['northwind/web-app#1309']],
    ]);
    // Only the stack is named; the others follow under the divider with no heading.
    expect([...card.querySelectorAll('.ib-prpop-gh')].map((h) => h.textContent)).toEqual(['Stack of 2']);
    expect(card.textContent).not.toContain('Related');
    const open = card.querySelector('[data-pr-row="northwind/billing-svc#431"] .ib-prpop-sub')!.textContent;
    expect(open).toContain('Open');
    expect(open).toContain('checks failing');
    expect(open).toContain('review required');
    expect(card.querySelector('[data-pr-row="northwind/billing-svc#430"] .ib-prpop-sub')!.textContent).toContain('Merged');
  });

  test('PRs on several forges name them under the list; a Bitbucket PR reads by its link', async () => {
    const bb = pull('https://bitbucket.org/acme/billing/pull-requests/7', 'open', 'main', 'retries');
    answer = answerOf([pull('northwind/web-app#1309', 'open', 'main', 'flag'), pull('acme/platform/api!61', 'open', 'main', 'cache'), bb]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    const card = popover()!;
    expect(card.querySelector('.ib-prpop-foot')!.textContent).toBe('GitHub, GitLab, and Bitbucket');
    expect(card.querySelector('[data-pr-row="https://bitbucket.org/acme/billing/pull-requests/7"]')).not.toBeNull();
  });

  test('a stack alone says "Stack of N" in its head', async () => {
    answer = answerOf([pull('o/r#1', 'merged', 'main', 'a'), pull('o/r#2', 'open', 'a', 'b'), pull('o/r#3', 'draft', 'b', 'c')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(popover()!.querySelector('.ib-prpop-head')!.textContent).toBe('o/rStack of 3');
  });

  test("the card's stack lists its layers one under the other; the Pull requests board's stack button stays a flex row", async () => {
    // The two files' rules for the shared class, in the order the window loads them (inbox.css, then prs/prs.css).
    const rules = (file: string) =>
      readFileSync(join(import.meta.dir, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => /^\.[^{]*\.ib-prpop-stack[^{]*\{[^}]*\}\s*$/.test(line) || /^\.ib-prpop-stack[^{]*\{[^}]*\}\s*$/.test(line));
    const style = document.createElement('style');
    style.textContent = [...rules('../inbox.css'), ...rules('../prs/prs.css')].join('\n');
    document.head.append(style);
    try {
      answer = answerOf([pull('o/r#1', 'open', 'main', 'a'), pull('o/r#2', 'open', 'a', 'b')]);
      render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
      await settle();
      await click(host!.querySelector('[data-pr-button]'));
      const list = popover()!.querySelector<HTMLElement>('[data-pr-group="stack"] ol')!;
      expect(list.querySelectorAll('[data-pr-row]')).toHaveLength(2);
      expect(getComputedStyle(list).display).toBe('block');
      const board = document.createElement('button');
      board.className = 'ib-prpop-stack';
      host!.append(board);
      expect(getComputedStyle(board).display).toBe('flex');
    } finally {
      style.remove();
    }
  });

  test('a row of a pair with the same short text is removed by its own URL, never the other row', async () => {
    // An older Inbox stored `acme/api!3` on gitlab.com; added again, it is on the project's own host.
    const stale = pull('https://gitlab.com/acme/api/-/merge_requests/3', 'open', 'main', 'a');
    const mine = pull('https://code.corp.example/acme/api/-/merge_requests/3', 'open', 'main', 'b');
    expect([stale.ref, mine.ref]).toEqual(['acme/api!3', 'https://code.corp.example/acme/api/-/merge_requests/3']);
    answer = answerOf([stale, mine]);
    postAnswer = () => Response.json((answer = answerOf([mine])));
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    await click(popover()!.querySelector('[data-pr-remove="acme/api!3"]'));
    expect(posts).toEqual([{ path: `/api/inbox/threads/${THREAD}/pulls`, body: { remove: ['https://gitlab.com/acme/api/-/merge_requests/3'] } }]);
  });

  test('remove sends that ref, says so with Undo, and Undo adds it back', async () => {
    const a = pull('o/r#1', 'open', 'main', 'a');
    const b = pull('o/web#2', 'open', 'main', 'b');
    answer = answerOf([a, b]);
    postAnswer = (body) => {
      if (body.remove) answer = answerOf([a], [{ ...b, removed_by: { kind: 'person' }, removed_at: '2026-11-08T11:00:00.000Z' }]);
      if (body.add) answer = answerOf([a, b]);
      return Response.json(answer);
    };
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    await click(popover()!.querySelector('[data-pr-remove="o/web#2"]'));
    expect(posts).toEqual([{ path: `/api/inbox/threads/${THREAD}/pulls`, body: { remove: ['https://github.com/o/web/pull/2'] } }]);
    expect(popover()!.querySelector('[data-pr-removed]')!.textContent).toContain('Removed o/web#2');
    // One PR left: the button's count goes.
    expect(host!.querySelector('[data-pr-button] .ib-artbtn-n')).toBeNull();
    await click(popover()!.querySelector('[data-pr-undo]'));
    expect(posts.at(-1)!.body).toEqual({ add: ['https://github.com/o/web/pull/2'] });
    expect(popover()!.querySelector('[data-pr-removed]')).toBeNull();
    expect(host!.querySelector('[data-pr-button] .ib-artbtn-n')!.textContent).toBe('2');
  });

  test("the person adds a PR by its ref; a refused one says why and keeps what they typed", async () => {
    answer = answerOf([pull('o/r#1', 'open', 'main', 'a')]);
    postAnswer = (body) => {
      const add = body.add as string[];
      if (add.includes('#5')) return Response.json({ error: "'#5' is not a full PR ref. Write owner/repo#123, group/project!45 or the PR's URL; nothing was changed.", code: 'validation_error' }, { status: 422 });
      answer = answerOf([...answer.pulls, pull(add[0]!, 'unknown', 'main', 'z')]);
      return Response.json(answer);
    };
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    // The row's ⋯ › Add a PR: the row becomes the field.
    await click(popover()!.querySelector('[data-pr-more]'));
    await click(popover()!.querySelector('[data-pr-menu-add]'));
    const input = popover()!.querySelector<HTMLInputElement>('[data-pr-add-input]')!;
    await type(input, '#5');
    await click(popover()!.querySelector('[data-pr-add]'));
    expect(popover()!.querySelector('[data-pr-error]')!.textContent).toContain("'#5' is not a full PR ref");
    expect(input.value).toBe('#5');
    await type(input, 'acme/api!3');
    await click(popover()!.querySelector('[data-pr-add]'));
    expect(posts.at(-1)!.body).toEqual({ add: ['acme/api!3'] });
    expect(popover()!.querySelector('[data-pr-error]')).toBeNull();
    expect(popover()!.querySelectorAll('[data-pr-row]')).toHaveLength(2);
    // Added: the row is back in the field's place (two PRs now: Add a PR in it).
    expect(popover()!.querySelector('[data-pr-add-input]')).toBeNull();
    expect(popover()!.querySelector('[data-pr-actions="several"] [data-pr-act-add]')).not.toBeNull();
  });

  test('Post decisions with several PRs: one Post decisions › in the row asks which PR, only on a thread with decisions', async () => {
    answer = answerOf([pull('o/r#1', 'open', 'main', 'a'), pull('o/web#2', 'open', 'main', 'b')]);
    const posted: string[] = [];
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={(ref) => posted.push(ref)} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    // No Post decisions on the list's rows: the row's one choice.
    expect(popover()!.querySelector('[data-pr-row] [data-pr-post], [data-pr-row] [data-pr-post-choice]')).toBeNull();
    await click(popover()!.querySelector('[data-pr-actions="several"] [data-pr-post-choice]'));
    const rows = [...popover()!.querySelectorAll('[data-decision-post]')];
    expect(rows.map((b) => b.getAttribute('data-decision-post'))).toEqual(['o/r#1', 'o/web#2']);
    await click(rows[1]!);
    expect(posted).toEqual(['o/web#2']);
    act(() => root!.render(<ThreadPullsButton threadId={THREAD} summary={undefined} />));
    await settle();
    expect(popover()!.querySelector('[data-pr-post-choice]')).toBeNull();
    expect(popover()!.querySelector('[data-pr-act-add]')).not.toBeNull();
  });

  test('Post decisions with one PR: an action in its row', async () => {
    answer = answerOf([pull('o/r#1', 'open', 'main', 'a')]);
    const posted: string[] = [];
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={(ref) => posted.push(ref)} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    await click(popover()!.querySelector('[data-pr-edit] [data-pr-post="o/r#1"]'));
    expect(posted).toEqual(['o/r#1']);
  });

  test('Post decisions is never offered on a Bitbucket PR (the server refuses it): the choice leaves it out, the others stay', async () => {
    const bbUrl = 'https://bitbucket.org/acme/billing/pull-requests/7';
    answer = answerOf([pull('o/r#1', 'open', 'main', 'a'), pull(bbUrl, 'open', 'main', 'b')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={() => undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(popover()!.querySelector(`[data-pr-row="${bbUrl}"]`)).not.toBeNull();
    await click(popover()!.querySelector('[data-pr-post-choice]'));
    expect([...popover()!.querySelectorAll('[data-decision-post]')].map((b) => b.getAttribute('data-decision-post'))).toEqual(['o/r#1']);
  });

  test('one PR, a Bitbucket one: no Post decisions button under its card', async () => {
    answer = answerOf([pull('https://bitbucket.org/acme/billing/pull-requests/7', 'open', 'main', 'b')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={() => undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(popover()!.querySelector('[data-pr-edit]')).not.toBeNull();
    expect(popover()!.querySelector('[data-pr-post]')).toBeNull();
  });

  test('Post on a pull request with none linked: the card opens on Add, and the PR added gets the post, then the card closes', async () => {
    postAnswer = (body) => {
      answer = answerOf([pull((body.add as string[])[0]!, 'unknown', 'main', 'z')]);
      return Response.json(answer);
    };
    const posted: string[] = [];
    let done = 0;
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} adding postOnAdd onAddingDone={() => (done += 1)} onPost={(ref) => posted.push(ref)} />);
    await settle();
    const input = popover()!.querySelector<HTMLInputElement>('[data-pr-add-input]')!;
    await type(input, 'https://github.com/acme/notes/pull/12');
    await click(popover()!.querySelector('[data-pr-add]'));
    expect(posts.map((p) => p.body)).toEqual([{ add: ['https://github.com/acme/notes/pull/12'] }]);
    expect(posted).toEqual(['acme/notes#12']);
    expect(done).toBe(1);
    expect(popover()).toBeNull();
  });

  test("a change to this thread's PRs reads them again; another thread's does not", async () => {
    answer = answerOf([pull('o/r#1', 'open', 'main', 'a')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(reads).toHaveLength(1);
    await act(async () => threadPullsBus.emit(OTHER));
    await settle();
    expect(reads).toHaveLength(1);
    answer = answerOf([pull('o/r#1', 'merged', 'main', 'a'), pull('o/r#2', 'open', 'main', 'b')]);
    await act(async () => threadPullsBus.emit(THREAD));
    await settle();
    expect(reads).toHaveLength(2);
    expect(host!.querySelector('[data-pr-button]')!.getAttribute('data-pr-button')).toBe('open');
    expect(host!.querySelector('[data-pr-button] .ib-artbtn-n')!.textContent).toBe('2');
  });

  test('PRs added while the thread is open, with the read after the change failing: the button shows from the row and reads again', async () => {
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(host!.querySelector('[data-pr-button]')).toBeNull();
    readAnswer = async () => {
      throw new TypeError('Failed to fetch');
    };
    await act(async () => threadPullsBus.emit(THREAD));
    await settle();
    expect(reads).toHaveLength(2);
    const twenty = [
      ...Array.from({ length: 10 }, (_, i) => pull(`acme/api#${i + 1}`, 'open', i === 0 ? 'main' : `a${i}`, `a${i + 1}`)),
      ...Array.from({ length: 5 }, (_, i) => pull(`acme/web#${i + 1}`, 'open', i === 0 ? 'main' : `w${i}`, `w${i + 1}`)),
      ...Array.from({ length: 5 }, (_, i) => pull(`slow/repo#${i + 1}`, 'unknown', '', '')),
    ];
    render(<ThreadPullsButton threadId={THREAD} summary={{ count: 20, headline: { key: twenty[0]!.pull, state: 'open' } }} />);
    await settle();
    const button = host!.querySelector('[data-pr-button]')!;
    expect(button).not.toBeNull();
    expect(button.getAttribute('data-pr-n')).toBe('20');
    expect(button.querySelector('.ib-artbtn-n')!.textContent).toBe('20');
    expect(reads).toHaveLength(3);
    answer = answerOf(twenty);
    readAnswer = async () => Response.json(answer);
    await act(async () => threadPullsBus.emit(THREAD));
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(popover()!.querySelectorAll('[data-pr-row]')).toHaveLength(20);
  });

  test("a phone's button keeps its count over the icon (its bar is fitted by width), not a number after it", async () => {
    render(<ThreadPullsButton threadId={THREAD} summary={{ count: 20, headline: { key: 'o/r#1', state: 'open' } }} phone />);
    await settle();
    const button = host!.querySelector('[data-pr-button]')!;
    expect(button.querySelector('.ib-cnt')!.textContent).toBe('9+');
    expect(button.querySelector('.ib-artbtn-n')).toBeNull();
  });

  test("one PR with no forge answer shows what the Inbox knows, never a made-up card; the forge's answer shows the hover card", async () => {
    answer = answerOf([pull('o/r#7', 'open', 'main', 'a', { checks: 'running' })]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    const card = popover()!;
    expect(card.querySelector('[data-pr-one] [data-pr-row="o/r#7"] .ib-prpop-sub')!.textContent).toBe('Open · checks running');
    expect(card.textContent).not.toContain('comments');
    // Its row still offers Remove, under ⋯.
    await click(card.querySelector('[data-pr-more]'));
    expect(card.querySelector('[data-pr-remove="o/r#7"]')!.textContent).toBe('Remove from this thread');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    const { setRefCardTransport } = await import('@plannotator/ui/utils/refCard');
    setRefCardTransport(async (href) => ({
      ok: true,
      fetchedAt: Date.now(),
      data: { platform: 'github', kind: 'pull', repo: 'o/r', number: 7, url: href, title: 'Seven from the forge', state: 'open', author: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z', closedAt: null, labels: [], assignees: [], comments: 4, body: '', bodyCut: false, lastComment: null, linked: [] },
    }));
    try {
      await click(host!.querySelector('[data-pr-button]'));
      expect(popover()!.textContent).toContain('Seven from the forge');
    } finally {
      setRefCardTransport(null);
    }
  });

  test("a PR the Inbox could not read: why shows under what is known, Copy copies the exact command, Try again asks again", async () => {
    // The project's own GitLab (the server found it trusted): the command names it.
    const problem = toolProblem('signed_out', { cli: 'glab', host: 'gitlab.example.dev', kind: 'pull', trusted: true });
    answer = answerOf([pull('https://gitlab.example.dev/acme/api/-/merge_requests/45', 'open', 'main', 'a', { problem, title: null })]);
    const copied: string[] = [];
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    try {
      render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
      await settle();
      await click(host!.querySelector('[data-pr-button]'));
      const card = popover()!;
      // What is known (the row) stays above why; a self-hosted MR with no title yet is named short, never by its URL.
      expect(card.querySelector('[data-pr-row] .ib-prpop-title')!.textContent).toBe('gitlab.example.dev/acme/api!45');
      expect(card.querySelector('[data-pr-actions="one"] [data-pr-forge="gitlab"]')!.getAttribute('aria-label')).toBe('Open on GitLab');
      expect(card.querySelector('[data-problem="tool.signed_out"] [data-problem-title]')!.textContent).toBe(problem.title);
      await click(card.querySelector('[data-problem-copy]'));
      expect(copied).toEqual(['glab auth login --hostname gitlab.example.dev']);
      // Signed in since: Try again, under the command, reads with retry.
      reads = [];
      await click(card.querySelector('[data-problem="tool.signed_out"] [data-problem-retry]'));
      expect(reads.some((path) => path.endsWith('/pulls?retry=1'))).toBe(true);
      // A host the person never used (only an agent's link named it): no command, no claim about it, still Try again.
      answer = answerOf([pull('https://gitlab-acme.com/acme/api/-/merge_requests/8', 'open', 'main', 'b', { problem: toolProblem('signed_out', { cli: 'glab', host: 'gitlab-acme.com', kind: 'pull' }) })]);
      await act(async () => threadPullsBus.emit(THREAD));
      await settle();
      const untrusted = popover()!.querySelector('[data-problem="tool.unsupported"]')!;
      expect([untrusted.querySelector('[data-problem-command]'), untrusted.textContent!.includes('auth login'), !!untrusted.querySelector('[data-problem-retry]')]).toEqual([null, false, true]);
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  test("the thread's read is let go of when the thread closes or another opens", async () => {
    readAnswer = (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    render(<ThreadPullsButton threadId={THREAD} summary={{ count: 1, headline: { key: 'github.com/o/r#1', state: 'open' } }} />);
    await settle();
    expect(readSignals).toHaveLength(1);
    render(<ThreadPullsButton threadId={OTHER} summary={{ count: 1, headline: { key: 'github.com/o/r#2', state: 'open' } }} />);
    await settle();
    expect(readSignals[0]?.aborted).toBe(true);
    expect(readSignals).toHaveLength(2);
    act(() => root!.render(null));
    expect(readSignals[1]?.aborted).toBe(true);
  });

  test('Escape closes the card and puts focus back on the button', async () => {
    answer = answerOf([pull('o/r#1', 'open', 'main', 'a'), pull('o/r#2', 'open', 'main', 'b')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    const button = host!.querySelector<HTMLButtonElement>('[data-pr-button]')!;
    await click(button);
    expect(popover()).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(popover()).toBeNull();
    expectFocusOn(button, 'the pull requests button');
  });

  // The sheet follows the phone layout (phone.ts's PHONE_QUERY), as the ⋯ menus' sheets do: a tablet's touch screen
  // gets the card under the button, and a phone the sheet with its scrim.
  for (const [what, matches, sheet] of [
    ['a phone', (query: string) => query.includes('max-width: 767px') || query.includes('pointer: coarse'), true],
    ['a tablet (a touch screen, not the phone layout)', (query: string) => query === '(pointer: coarse)', false],
  ] as const) {
    test(`${what}: the button opens ${sheet ? 'the bottom sheet over a scrim' : 'the card, no sheet'}`, async () => {
      const saved = window.matchMedia;
      window.matchMedia = ((query: string) => ({ matches: matches(query), media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
      try {
        answer = answerOf([pull('o/r#1', 'open', 'main', 'a'), pull('o/r#2', 'merged', 'main', 'b')]);
        render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
        await settle();
        await click(host!.querySelector('[data-pr-button]'));
        expect(popover()?.hasAttribute('data-sheet')).toBe(sheet);
        expect(popover()?.classList.contains('ib-prpop-sheet')).toBe(sheet);
        expect(document.querySelector('[data-pr-scrim]') !== null).toBe(sheet);
        if (sheet) {
          // The scrim closes the sheet on its click, never on the press: closed on the press, a touch's click lands
          // on what was under the scrim (the header's Back, at the top left).
          const scrim = document.querySelector<HTMLElement>('[data-pr-scrim]')!;
          await act(async () => scrim.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
          expect(popover()).not.toBeNull();
          await click(scrim);
          expect(popover()).toBeNull();
        }
      } finally {
        window.matchMedia = saved;
      }
    });
  }
});

describe.skipIf(!hasDom)('Open review thread (Code review on)', () => {
  const REVIEW = 'msg_01M5PR0000000000000000009';
  /** A PR as Reviews' list has it, from the thread's wire. */
  const listed = (wire: InboxThreadPullWire, state: InboxPull['state'] = 'open'): InboxPull => ({
    key: wire.pull,
    platform: wire.platform === 'gitlab' ? 'gitlab' : 'github',
    host: wire.host,
    repo: wire.repo,
    number: wire.number,
    url: wire.url,
    title: wire.title ?? '',
    author: 'dana',
    mine: false,
    requested: true,
    state,
    base: wire.base ?? 'main',
    head: wire.head ?? 'x',
    head_repo: wire.repo,
    additions: 1,
    deletions: 1,
    files: 1,
    review: null,
    approved_by: null,
    reviewers: [],
    checks: null,
    updated_at: '2026-11-08T10:00:00.000Z',
    merged_at: null,
  });
  const link = (thread: string): InboxPullLink => ({ via: 'owner', thread_id: thread, thread_subject: null, project_id: 'prj_1', agent: { host: 'claude-code', session: 'ses_a', name: null }, last: null, guide: null });

  const withThread = pull('acme/bundler-web#9802', 'open', 'main', 'manifest');
  const noThread = pull('acme/bundler-web#9811', 'open', 'main', 'retry');
  const draft = pull('acme/bundler-web#9810', 'draft', 'main', 'chunk');
  const merged = pull('acme/bundler-web#9788', 'merged', 'main', 'names');
  const elsewhere = pull('https://bitbucket.org/acme/billing/pull-requests/7', 'open', 'main', 'retries');
  /** Reviews' list: every PR above but the Bitbucket one; #9802's review thread is `REVIEW` (or `thread`). */
  const reviewsList = (thread = REVIEW) => {
    const model: InboxPullsAnswer = {
      fetched_at: null,
      hosts: [],
      pulls: [listed(withThread), listed(noThread), listed(draft, 'draft'), listed(merged, 'merged')],
      links: { [withThread.pull]: link(thread) },
      projects: {},
      cards: {},
    };
    const rows = { rows: [{ reviewed: true, stacks: inboxPullStacks(model.pulls).filter((s) => s.layers.some((l) => l.key === withThread.pull)) } as unknown as InboxReviewRow] };
    return { model, linkOf: pullReviewLinks(model, rows) };
  };
  const line = (ref: string) => popover()!.querySelector<HTMLButtonElement>(`[data-pr-row="${ref}"] [data-pr-review]`);

  test('open and draft PRs Reviews lists get one line; merged and unlisted ones none; the row still goes to the forge', async () => {
    answer = answerOf([withThread, noThread, draft, merged, elsewhere]);
    const opened: PullReviewLink[] = [];
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} review={{ linkOf: reviewsList().linkOf, onOpen: (l) => opened.push(l) }} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(popover()!.querySelectorAll('[data-pr-review]')).toHaveLength(3);
    expect(line(withThread.ref)!.getAttribute('data-pr-review')).toBe('thread');
    expect(line(withThread.ref)!.textContent).toBe('Open review thread · with Claude Code');
    expect(line(noThread.ref)!.getAttribute('data-pr-review')).toBe('launchpad');
    expect(line(noThread.ref)!.textContent).toBe('Start a review');
    expect(line(draft.ref)!.getAttribute('data-pr-review')).toBe('launchpad');
    expect(line(draft.ref)!.textContent).toBe('Start a review');
    expect(line(merged.ref)).toBeNull();
    expect(line(elsewhere.ref)).toBeNull();
    // A button (Tab reaches it, Enter opens it), apart from the row's own link, which still goes to the forge.
    expect(line(withThread.ref)!.tagName).toBe('BUTTON');
    for (const pr of [withThread, noThread, merged, elsewhere]) {
      const row = popover()!.querySelector(`[data-pr-row="${pr.ref}"]`)!;
      expect(row.querySelector<HTMLAnchorElement>('a.ib-prpop-link')!.getAttribute('href')).toBe(pr.url);
      expect(row.querySelector('a.ib-prpop-link [data-pr-review]')).toBeNull();
      expect(row.querySelector(`[data-pr-remove="${pr.ref}"]`)).not.toBeNull();
    }
    expect(opened).toEqual([]);
  });

  test('a line goes to the review thread, or with none to the PR\'s page in Reviews, and closes the card', async () => {
    answer = answerOf([withThread, noThread, merged]);
    const opened: PullReviewLink[] = [];
    const { model } = reviewsList();
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} review={{ linkOf: reviewsList().linkOf, onOpen: (l) => opened.push(l) }} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    await click(line(withThread.ref));
    expect(opened).toEqual([{ kind: 'thread', threadId: REVIEW, agent: { host: 'claude-code', session: 'ses_a', name: 'Claude Code' } }]);
    expect(popover()).toBeNull();
    await click(host!.querySelector('[data-pr-button]'));
    await click(line(noThread.ref));
    const stack = inboxPullStacks(model.pulls).find((s) => s.layers.some((l) => l.key === noThread.pull))!;
    expect(opened.at(-1)).toEqual({ kind: 'launchpad', stackId: stack.id });
    expect(popover()).toBeNull();
  });

  test('the row whose review thread is this thread: "Open in Reviews", its page there, never a link back to this thread', async () => {
    answer = answerOf([withThread, noThread]);
    const opened: PullReviewLink[] = [];
    const { model, linkOf } = reviewsList(THREAD);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} review={{ linkOf, onOpen: (l) => opened.push(l) }} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(line(withThread.ref)!.textContent).toBe('Open in Reviews');
    expect(line(noThread.ref)!.textContent).toBe('Start a review');
    await click(line(withThread.ref));
    const stack = inboxPullStacks(model.pulls).find((s) => s.layers.some((l) => l.key === withThread.pull))!;
    expect(opened).toEqual([{ kind: 'launchpad', stackId: stack.id, here: true }]);
  });

  test("several PRs with decisions to post: each row keeps its own line (Tab as drawn: title, the × at its end, line), Post decisions is the card's one row under the list", async () => {
    answer = answerOf([withThread, merged]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} onPost={() => undefined} review={{ linkOf: reviewsList().linkOf, onOpen: () => undefined }} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    const row = popover()!.querySelector<HTMLElement>(`[data-pr-row="${withThread.ref}"]`)!;
    const focusable = [...row.querySelectorAll<HTMLElement>('a[href], button')];
    expect(focusable.map((el) => (el.matches('a') ? 'title' : el.hasAttribute('data-pr-review') ? 'line' : el.hasAttribute('data-pr-remove') ? 'remove' : '?'))).toEqual(['title', 'remove', 'line']);
    expect(popover()!.querySelector(`[data-pr-row="${merged.ref}"] [data-pr-review]`)).toBeNull();
    // The bottom row, in Tab order after the list: Post decisions ›, then Add a PR.
    const actions = [...popover()!.querySelectorAll<HTMLElement>('[data-pr-actions="several"] button')];
    expect(actions.map((el) => (el.hasAttribute('data-pr-post-choice') ? 'post' : el.hasAttribute('data-pr-act-add') ? 'add' : '?'))).toEqual(['post', 'add']);
    expect(row.compareDocumentPosition(actions[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('Code review off (no review links given): no line on any row', async () => {
    answer = answerOf([withThread, noThread, draft]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    await click(host!.querySelector('[data-pr-button]'));
    expect(popover()!.querySelectorAll('[data-pr-row]')).toHaveLength(3);
    expect(popover()!.querySelector('[data-pr-review]')).toBeNull();
    expect(popover()!.querySelector('[data-rv]')).toBeNull();
  });

  test("one PR: Open review thread is the first action of the row under the forge's hover card", async () => {
    answer = answerOf([withThread]);
    const { setRefCardTransport } = await import('@plannotator/ui/utils/refCard');
    setRefCardTransport(async (href) => ({
      ok: true,
      fetchedAt: Date.now(),
      data: { platform: 'github', kind: 'pull', repo: 'acme/bundler-web', number: 9802, url: href, title: 'Cache the manifest', state: 'open', author: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z', closedAt: null, labels: [], assignees: [], comments: 0, body: '', bodyCut: false, lastComment: null, linked: [] },
    }));
    try {
      const opened: PullReviewLink[] = [];
      render(<ThreadPullsButton threadId={THREAD} summary={undefined} review={{ linkOf: reviewsList().linkOf, onOpen: (l) => opened.push(l) }} />);
      await settle();
      await click(host!.querySelector('[data-pr-button]'));
      expect(popover()!.textContent).toContain('Cache the manifest');
      expect(popover()!.querySelector('[data-pr-one] [data-pr-review]')).toBeNull();
      const first = popover()!.querySelector('[data-pr-actions="one"]')!.querySelector('button, a');
      expect(first!.getAttribute('data-pr-review')).toBe('thread');
      await click(first);
      expect(opened.map((l) => l.kind)).toEqual(['thread']);
    } finally {
      setRefCardTransport(null);
    }
  });
});

describe.skipIf(!hasDom)("a linked computer's thread: the button's state", () => {
  const STUDIO = `ibx_01K${'0'.repeat(22)}S`;
  const LAPTOP = `ibx_01K${'0'.repeat(22)}N`;
  /** The forge's card as this computer reads it: `state`, or a failure; each read counted. */
  let cardReads = 0;
  const cardSays = async (state: 'merged' | 'closed' | 'open' | null) => {
    const { setRefCardTransport } = await import('@plannotator/ui/utils/refCard');
    setRefCardTransport(async (href) => {
      cardReads += 1;
      if (!state) return { ok: false, error: 'signed_out', fetchedAt: Date.now() };
      return {
        ok: true,
        fetchedAt: Date.now(),
        data: { platform: 'github', kind: 'pull', repo: 'harbor/fern-api', number: 7, url: href, title: 'Fern from the forge', state, author: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z', closedAt: null, labels: [], assignees: [], comments: 0, body: '', bodyCut: false, lastComment: null, linked: [] },
      };
    });
  };
  const onLaptop = async () => {
    const { rememberMachine, setSelfMachine } = await import('../inboxUrl');
    setSelfMachine(STUDIO, [
      { id: STUDIO, self: true, name: 'Studio' },
      { id: LAPTOP, name: 'Laptop', marks: ['tags', 'linked-reads'], list_cursor: 3, state: 'online' },
    ]);
    rememberMachine([THREAD], LAPTOP);
  };
  const button = () => host!.querySelector<HTMLElement>('[data-pr-button]')!;

  beforeEach(async () => {
    cardReads = 0;
    const { resetLivePullStates } = await import('./liveState');
    resetLivePullStates();
  });
  afterEach(async () => {
    const { setRefCardTransport } = await import('@plannotator/ui/utils/refCard');
    setRefCardTransport(null);
    const { resetMachineRoutes } = await import('../inboxUrl');
    resetMachineRoutes();
  });

  test("the row's summary comes with another state for the PR: the thread's PRs are read again and the button follows", async () => {
    answer = answerOf([pull('harbor/fern-api#7', 'open', 'main', 'a')]);
    const key = answer.pulls[0]!.pull;
    render(<ThreadPullsButton threadId={THREAD} summary={{ count: 1, headline: { key, state: 'open' } }} />);
    await settle();
    expect(reads).toHaveLength(1);
    answer = answerOf([pull('harbor/fern-api#7', 'merged', 'main', 'a')]);
    render(<ThreadPullsButton threadId={THREAD} summary={{ count: 1, headline: { key, state: 'merged' } }} />);
    await settle();
    expect(reads).toHaveLength(2);
    expect(button().getAttribute('data-pr-button')).toBe('merged');
  });

  test("the owning computer could not read the PR; this computer's card read says merged: the button shows merged", async () => {
    await onLaptop();
    await cardSays('merged');
    answer = answerOf([pull('harbor/fern-api#7', 'unknown', '', '')]);
    render(<ThreadPullsButton threadId={THREAD} summary={{ count: 1, headline: { key: answer.pulls[0]!.pull, state: 'unknown' } }} />);
    await settle();
    expect(reads[0]).toContain(`/api/inbox/m/${LAPTOP}/`);
    expect(button().getAttribute('data-pr-button')).toBe('merged');
    expect(button().querySelector('[data-state]')!.getAttribute('data-state')).toBe('merged');
    expect(button().getAttribute('aria-label')).toContain('merged');
    // Opening the card asks the forge no second time.
    await click(button());
    expect(popover()!.textContent).toContain('Fern from the forge');
    expect(cardReads).toBe(1);
  });

  test('a problem on the owning computer, with a stale state: the state read here shows', async () => {
    await onLaptop();
    await cardSays('closed');
    answer = answerOf([pull('harbor/fern-api#7', 'open', 'main', 'a', { problem: toolProblem('signed_out', { cli: 'gh', host: 'github.com', kind: 'pull' }) })]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(button().getAttribute('data-pr-button')).toBe('closed');
  });

  test('unknown on the owning computer and no state read here (no forge here, or its read failed): the plain glyph stays', async () => {
    await onLaptop();
    answer = answerOf([pull('harbor/fern-api#7', 'unknown', '', '')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(button().getAttribute('data-pr-button')).toBe('unknown');
    act(() => root!.render(null));
    await cardSays(null);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(cardReads).toBe(1);
    expect(button().getAttribute('data-pr-button')).toBe('unknown');
    expect(button().getAttribute('aria-label')).not.toContain('merged');
  });

  /** Open read here first; then, the thread still open and the owner still saying unknown, past the card cache, `next`. */
  const openThen = async (next: 'merged' | null) => {
    await onLaptop();
    let says: 'open' | 'merged' | null = 'open';
    const { setRefCardTransport } = await import('@plannotator/ui/utils/refCard');
    setRefCardTransport(async (href) => {
      cardReads += 1;
      if (!says) return { ok: false, error: 'unavailable', fetchedAt: Date.now() };
      return {
        ok: true,
        fetchedAt: Date.now(),
        data: { platform: 'github', kind: 'pull', repo: 'harbor/fern-api', number: 7, url: href, title: 'Fern from the forge', state: says, author: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z', closedAt: null, labels: [], assignees: [], comments: 0, body: '', bodyCut: false, lastComment: null, linked: [] },
      };
    });
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow.call(Date) + skew;
    try {
      answer = answerOf([pull('harbor/fern-api#7', 'unknown', '', '')]);
      render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
      await settle();
      expect([cardReads, button().getAttribute('data-pr-button')]).toEqual([1, 'open']);
      // A new answer inside the cache's 30 s asks the forge nothing.
      await act(async () => threadPullsBus.emit(THREAD));
      await settle();
      expect(cardReads).toBe(1);
      says = next;
      skew += 31_000;
      await act(async () => threadPullsBus.emit(THREAD));
      await settle();
      return [cardReads, button().getAttribute('data-pr-button')];
    } finally {
      Date.now = realNow;
    }
  };

  test('the thread stays open and the PR merges: a new answer past the card cache reads the card again, and merged shows', async () => {
    expect(await openThen('merged')).toEqual([2, 'merged']);
  });

  test('a later read of the card that fails: the state read before is not kept, the plain glyph shows', async () => {
    expect(await openThen(null)).toEqual([2, 'unknown']);
  });

  test("a state the owning computer knows wins, and is not read again here; this computer's own thread is unchanged", async () => {
    await onLaptop();
    await cardSays('merged');
    answer = answerOf([pull('harbor/fern-api#7', 'open', 'main', 'a')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(button().getAttribute('data-pr-button')).toBe('open');
    expect(cardReads).toBe(0);
    act(() => root!.render(null));
    const { resetMachineRoutes } = await import('../inboxUrl');
    resetMachineRoutes();
    answer = answerOf([pull('harbor/fern-api#7', 'unknown', '', '')]);
    render(<ThreadPullsButton threadId={THREAD} summary={undefined} />);
    await settle();
    expect(button().getAttribute('data-pr-button')).toBe('unknown');
    expect(cardReads).toBe(0);
    // Even after its card was read here: its button shows what this Inbox stored, as before.
    await click(button());
    expect(cardReads).toBe(1);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(button().getAttribute('data-pr-button')).toBe('unknown');
  });
});
