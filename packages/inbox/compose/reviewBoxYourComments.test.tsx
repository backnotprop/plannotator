/**
 * New review opened by the review page's Send to an agent (pulls/LocalReview.tsx), with the person's own comments on
 * local work attached. What regresses:
 *  - anything sent before the person presses Start review (opening the box is no send);
 *  - the box not saying what it carries ("Your review: 2 comments"), or opening on another kind of work;
 *  - the comments missing from the agent's first message, or not after New review's own words;
 *  - the kept comments cleared though nothing went with a local review (the person switched to a walkthrough), or
 *    kept after they went;
 *  - the comments sent with, or cleared by, a review of other work: the person switched Changes in the box (they go
 *    only with the work they were written on, and come back when the box is switched back);
 *  - the Send asking for a curation (`custom`, a "Curating…" row until the agent ends) when it carries comments.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { StartThreadInput } from '../api';
import { forgetUnsentReview, type ReviewBoxRequest } from './reviewBox';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./ComposeDialog') : {}) as typeof import('./ComposeDialog');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
const live = (session: string) => ({ session, host: 'claude-code', started_at: '2026-11-03T08:00:00.000Z', last_seen_at: '2026-11-03T09:59:00.000Z', busy: false, idle_since: null, last_thread: null });
const transport = (started: StartThreadInput[]) => ({
  sessions: async () => ({ serverSession: 's', home: '/home/charlie', projects: [{ project: { id: 'prj_h', name: 'harbor', root: '/home/charlie/harbor' }, sessions: [live('ses_harbor')] }] }),
  startThread: async (input: StartThreadInput) => (started.push(input), { thread_id: 'thr_box' }),
  drafts: false,
  uploads: false,
});
const FEEDBACK = '# Feedback on these changes\n\n## src/berths.ts\n\n### Line 10 (new)\nHalf a metre of clearance is a guess.';
let posts: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posts = [];
  window.localStorage.clear();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1');
    if (init?.method === 'POST') {
      posts.push(url.pathname);
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/reviews/changes')) return Response.json({ git: true, files: 2, additions: 10, deletions: 2, branch: 'main', base: 'main' });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  forgetUnsentReview();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function open(review: ReviewBoxRequest, started: StartThreadInput[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <ComposeDialog request={{ review }} phone={false} current={null} lastSent={null} home={null} transport={transport(started) as never} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />
        </div>
      </SidebarProvider>,
    );
  });
}

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

test.skipIf(!hasDom)('the comments ride with New review: said in the box, sent only on Start review, after its words', async () => {
  const started: StartThreadInput[] = [];
  let went = 0;
  open({ project: 'prj_h', changes: 'last', comments: { work: { project: 'prj_h', changes: 'last', branch: null }, count: 2, feedback: FEEDBACK, onSent: () => (went += 1) } }, started);
  await settle();
  expect(el('[data-review-yours]').textContent).toBe('Your review: 2 comments');
  expect(el('[data-review-choice="last"]').closest('label')!.hasAttribute('data-on')).toBe(true);
  // The words field does not offer a guided review: the comments are the review.
  expect(el<HTMLTextAreaElement>('textarea').placeholder).not.toContain('guided review');
  // Open, read, waited on: nothing has gone anywhere.
  expect(started).toEqual([]);
  expect(posts).toEqual([]);
  expect(went).toBe(0);

  await act(async () => el('[data-compose-send]').click());
  await settle();
  expect(started).toHaveLength(1);
  const body = started[0]!.body;
  // The agent is asked to act on the comments, never for a guided review (owner: comments on a diff are not one).
  expect(body.indexOf('Please work through my comments on the last commit in harbor')).toBe(0);
  expect(body).not.toContain('guided review');
  expect(body).not.toContain('/review-curate');
  expect(body).toContain('Half a metre of clearance is a guess.');
  expect(body.indexOf('# Feedback on these changes')).toBeGreaterThan(0);
  // `comments`, not a custom curation: the Inbox keeps no "Curating…" row for a review nobody was asked for.
  expect(started[0]!.review).toMatchObject({ kind: 'local', changes: 'last', ask: 'comments' });
  expect(went).toBe(1);
});

test.skipIf(!hasDom)('switched to other changes: the line goes and nothing rides along; switched back, it is there again', async () => {
  const started: StartThreadInput[] = [];
  let went = 0;
  open({ project: 'prj_h', changes: 'last', comments: { work: { project: 'prj_h', changes: 'last', branch: null }, count: 2, feedback: FEEDBACK, onSent: () => (went += 1) } }, started);
  await settle();
  expect(el('[data-review-yours]').textContent).toBe('Your review: 2 comments');
  for (const other of ['uncommitted', 'branch']) {
    await act(async () => el(`[data-review-choice="${other}"]`).click());
    await settle();
    expect([other, !!document.querySelector('[data-review-yours]')]).toEqual([other, false]);
  }
  await act(async () => el('[data-review-choice="last"]').click());
  await settle();
  expect(el('[data-review-yours]').textContent).toBe('Your review: 2 comments');
  // Started on the uncommitted changes: written on the last commit, they are neither sent nor cleared.
  await act(async () => el('[data-review-choice="uncommitted"]').click());
  await settle();
  await act(async () => el('[data-compose-send]').click());
  await settle();
  expect(started).toHaveLength(1);
  expect(started[0]!.review).toMatchObject({ kind: 'local', changes: 'uncommitted' });
  expect(started[0]!.body).not.toContain('Half a metre');
  expect(started[0]!.body).not.toContain('# Feedback on these changes');
  // No comments went: today's guided review ask, unchanged.
  expect(started[0]!.body.indexOf('Please send me a guided review of the uncommitted changes in harbor')).toBe(0);
  expect(started[0]!.review).toMatchObject({ ask: 'guide' });
  expect(went).toBe(0);
});

test.skipIf(!hasDom)('switched to a walkthrough: the comments are not sent, and stay kept', async () => {
  const started: StartThreadInput[] = [];
  let went = 0;
  open({ project: 'prj_h', comments: { work: { project: 'prj_h', changes: 'uncommitted', branch: null }, count: 2, feedback: FEEDBACK, onSent: () => (went += 1) } }, started);
  await settle();
  await act(async () => el('[data-review-choice="walkthrough"]').click());
  await settle();
  expect(document.querySelector('[data-review-yours]')).toBeNull();
  const text = el<HTMLTextAreaElement>('textarea');
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(text, 'How do berths get picked?');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await act(async () => el('[data-compose-send]').click());
  await settle();
  expect(started).toHaveLength(1);
  expect(started[0]!.body).not.toContain('Half a metre');
  expect(went).toBe(0);
});
