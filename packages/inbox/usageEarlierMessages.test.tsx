/**
 * Usage totals `inbox.earlier.*`: a thread shown with earlier messages folded counts once, each press on a folded row,
 * Show earlier or Expand all counts once, and nothing counts on a draw, a re-draw, a parked pane or a message a link
 * opened. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { resetUsageCountsForTests, usageCountsWaitingForTests } from './usageApi';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'docs-site-abcdef', name: 'docs-site', root: '/work/docs-site', created_at: '2026-10-10T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const PERSON: InboxAuthor = { kind: 'person' };
const ROOT = 'msg_1';

function message(n: number, seenSeq: number): InboxMessageWire {
  const id = `msg_${n}`;
  const author = n % 2 ? AGENT : PERSON;
  return {
    id,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: id === ROOT ? null : ROOT,
    author,
    subject: id === ROOT ? 'Search for the docs site' : null,
    body: `Message ${n}: the index builds on main.`,
    created_at: `2026-10-10T${String(9 + n).padStart(2, '0')}:00:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    seq: n * 2,
    ...(author.kind === 'person' ? { sent_annotations: 0 } : {}),
    ...(id === ROOT ? { person_seen_seq: seenSeq, agent_checked_seq: seenSeq } : {}),
  };
}

/** `count` messages, all read but the newest: the read ones fold, the middle of the run hides behind Show earlier. */
function thread(count = 9): InboxThread {
  const messages = Array.from({ length: count }, (_, i) => message(i + 1, (count - 1) * 2));
  return { thread_id: ROOT, project: PROJECT, subject: 'Search for the docs site', thread_name: null, resolved_at: null, messages };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  resetUsageCountsForTests();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') return Response.json({ questions: [] });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ home: null, project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetUsageCountsForTests();
});

type Props = { thread?: InboxThread; parked?: boolean; landing?: string };
const pane = (p: Props = {}) => (
  <div className="pn-inbox">
    <ThreadPane
      thread={p.thread ?? thread()}
      sent={null}
      onQuestions={() => {}}
      onChanged={async () => {}}
      onClose={() => {}}
      file={null}
      onOpenFile={() => {}}
      onOpenGuide={() => {}}
      parked={p.parked ?? false}
      landing={p.landing ? { messageId: p.landing, terms: [], questionKey: null } : null}
      onLanded={() => {}}
    />
  </div>
);

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(p: Props = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(p));
  });
  await settle();
  return host;
}

async function rerender(p: Props = {}) {
  act(() => root!.render(pane(p)));
  await settle();
}

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  act(() => (el as HTMLElement).click());
  await settle();
}

const counts = () => usageCountsWaitingForTests();
const foldedRows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-folded] button[data-fold-head]')];

test.skipIf(!hasDom)('a thread shown with earlier messages folded counts once; a draw and a re-draw count nothing more', async () => {
  const el = await render();
  expect(foldedRows(el).length).toBeGreaterThan(1);
  expect(el.querySelector('[data-fold-step]')).not.toBeNull();
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1 });
  await rerender({ thread: thread() });
  await rerender({ thread: thread() });
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1 });
});

test.skipIf(!hasDom)('each press on a folded row or Show earlier counts once; the thread counts as looked back once', async () => {
  const el = await render();
  await click(foldedRows(el)[0]!);
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1, 'inbox.earlier.row_opened': 1, 'inbox.earlier.opens_looked_back': 1 });
  await click(foldedRows(el)[0]!);
  await click(el.querySelector('[data-fold-step]'));
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1, 'inbox.earlier.row_opened': 2, 'inbox.earlier.show_pressed': 1, 'inbox.earlier.opens_looked_back': 1 });
});

test.skipIf(!hasDom)('Expand all looks back once; folding them again counts nothing', async () => {
  const el = await render();
  await click(el.querySelector('[data-expand-all]'));
  expect(foldedRows(el)).toEqual([]);
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1, 'inbox.earlier.opens_looked_back': 1 });
  await click(el.querySelector('[data-expand-all]'));
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1, 'inbox.earlier.opens_looked_back': 1 });
});

test.skipIf(!hasDom)('a message a link opens is no press', async () => {
  const el = await render({ landing: ROOT });
  await settle();
  expect(el.querySelector(`[data-message-article="${ROOT}"]`)!.hasAttribute('data-folded')).toBe(false);
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1 });
});

test.skipIf(!hasDom)('a parked pane counts nothing until it is shown; a thread with nothing folded counts nothing', async () => {
  await render({ parked: true });
  expect(counts()).toEqual({});
  await rerender({ parked: false });
  expect(counts()).toEqual({ 'inbox.earlier.opens': 1 });
  act(() => root!.unmount());
  host!.remove();
  root = null;
  resetUsageCountsForTests();
  await render({ thread: thread(1) });
  expect(counts()).toEqual({});
});
