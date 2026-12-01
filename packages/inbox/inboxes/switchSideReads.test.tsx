/**
 * Multiple Inboxes: Archived (the list's group and Settings' block, with its count's read), Decide's decisions,
 * Activity and an open search are the Inbox shown's, as the list is. When the window shows another Inbox they are read
 * again for it, and draw its answer.
 *
 * The failure this catches: after a switch, the Archived rows, the decisions behind "Decide these N", Activity's
 * threads or the search's results stay the last Inbox's until something else makes them read again. Off from the start,
 * none of them names an Inbox.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useCallback, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { INBOX_FIRST_ID } from '@plannotator/core/inbox-inboxes';
import type { InboxDecision } from '@plannotator/core/inbox-types';
import type { SettingsModel } from '../api';
import type { DecideSitting } from '../app/useDecideSitting';

const hasDom = typeof document !== 'undefined';
const current = (hasDom ? await import('./current') : {}) as typeof import('./current');
const api = (hasDom ? await import('../api') : {}) as typeof import('../api');
const { ArchivedBlock } = (hasDom ? await import('../components/Archived') : {}) as typeof import('../components/Archived');
const { ActivityChart } = (hasDom ? await import('../components/ActivityChart') : {}) as typeof import('../components/ActivityChart');
const { useArchivedPage } = (hasDom ? await import('../data/queries/archived') : {}) as typeof import('../data/queries/archived');
const { useDecideSitting } = (hasDom ? await import('../app/useDecideSitting') : {}) as typeof import('../app/useDecideSitting');
const { readKeptDecisions } = (hasDom ? await import('../decisions/keptRead') : {}) as typeof import('../decisions/keptRead');
const { newDecisionWatch } = (hasDom ? await import('../decisions/model') : {}) as typeof import('../decisions/model');
const { default: SearchPalette } = (hasDom ? await import('../search/SearchPalette') : {}) as typeof import('../search/SearchPalette');

const HOME = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const project = { id: 'prj_01M4V7JERHR0Y3XQERK1MR604A', name: 'harbor' };

let roots: Root[] = [];
let savedFetch: typeof fetch;
/** Every read, by its URL. */
let reads: URL[] = [];

/** Each route's answer, naming the Inbox the read asked for (none named: every Inbox's). */
function answerFor(url: URL): unknown {
  const inbox = url.searchParams.get('inbox') ?? 'all';
  const id = `msg_${inbox}`;
  const row = { thread_id: id, subject: `Renewal ${inbox}`, project, author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null }, message_count: 1, resolved_at: '2026-11-30T09:00:00.000Z', thread_name: null };
  if (url.pathname === '/api/inbox/threads/archived') return { serverSession: 's', cursor: 1, project: null, projects: [{ id: project.id, name: project.name, archived: 1 }], total: 1, offset: 0, limit: 50, threads: [row] };
  if (url.pathname === '/api/inbox/decisions') return { serverSession: 's', cursor: 1, decisions: [{ id: `dec_${inbox}`, thread: { id } }] };
  if (url.pathname === '/api/inbox/activity') return { from: url.searchParams.get('from'), to: url.searchParams.get('to'), hour_count: 24, project_id: null, threads: [] };
  if (url.pathname === '/api/inbox/search') return { serverSession: 's', q: '', terms: [], took_ms: 1, indexing: false, threads: 1, totals: null, groups: null, recent: [{ type: 'thread', id, thread_id: id, project, section: 'quiet', archived: false, at: '2026-11-30T09:00:00Z', title: `Renewal ${inbox}`, title_marks: [], thread_name: null }], recent_searches: [] };
  return { ok: true };
}

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  reads = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://inbox.test');
    reads.push(url);
    return Response.json(answerFor(url));
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  for (const root of roots) act(() => root.unmount());
  roots = [];
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
  current.setInboxesOn(false);
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3));
    });
  }
}

function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

/** The Inbox each read of `path` named, in order (none named: every Inbox's). */
const askedFor = (path: string) => reads.filter((url) => url.pathname === path).map((url) => url.searchParams.get('inbox') ?? 'all');

let groupPage: { threads: { thread_id: string }[] } | null = null;
/** The list's Archived group, open. */
function Group() {
  groupPage = useArchivedPage({ project: null, merged: false, limit: 21 }).page;
  return null;
}

let decisionsHeld: InboxDecision[] | null = null;
/** App's side of Decide: its decisions read (only the watched threads' are held), decision mode on. */
function Decide() {
  const [decisions, setDecisions] = useState<InboxDecision[] | null>(null);
  const [decide, setDecide] = useState<DecideSitting | null>(null);
  const watch = useRef(newDecisionWatch());
  const opener = useRef<HTMLElement | null>(null);
  const refresh = useCallback(() => readKeptDecisions(api.inboxApi.decisions, watch.current, setDecisions), []);
  const { decideInThread } = useDecideSitting({ settings: { decision_mode: { on: true } } as unknown as SettingsModel, decisions, setDecisions, decide, setDecide, decideOpener: opener, decisionWatch: watch, refreshDecisions: refresh, refreshList: async () => undefined, route: { page: 'inbox', thread: null } as never });
  // The thread pane of the Inbox shown asks for its "Decide these N" (watching its thread).
  decideInThread(`msg_${current.currentInbox()}`);
  decisionsHeld = decisions;
  return null;
}

/** Every reader beside the list, as the window has them open. */
function Window() {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <Group />
      <Decide />
      <ArchivedBlock refreshKey={1} onUnarchive={async () => true} />
      <ActivityChart projects={[]} names={new Map()} project={null} phone={false} look="blend" onOpenThread={() => {}} />
      <SearchPalette open searchTip={false} phone={false} currentProject={null} projects={[]} onClose={() => {}} onOpenResult={() => {}} />
    </QueryClientProvider>
  );
}

const PATHS = ['/api/inbox/threads/archived', '/api/inbox/decisions', '/api/inbox/activity', '/api/inbox/search'];

test.skipIf(!hasDom)('a switch reads Archived, the decisions, Activity and the open search again for the Inbox now shown, and draws its answer', async () => {
  act(() => void current.setInboxesOn(true));
  const host = mount(<Window />);
  await settle();
  for (const path of PATHS) expect({ path, first: askedFor(path).at(-1) }).toEqual({ path, first: INBOX_FIRST_ID });
  expect(groupPage?.threads.map((row) => row.thread_id)).toEqual([`msg_${INBOX_FIRST_ID}`]);
  const before = new Map(PATHS.map((path) => [path, askedFor(path).length]));
  act(() => current.switchInbox(HOME));
  await settle();
  // Each read again, for Home.
  for (const path of PATHS) expect({ path, after: askedFor(path).slice(before.get(path)!) }).toEqual({ path, after: expect.arrayContaining([HOME]) as never });
  for (const path of PATHS) expect({ path, last: askedFor(path).at(-1) }).toEqual({ path, last: HOME });
  // And drawn: the group's rows, Settings' rows, the decisions held, the search's recent threads are Home's.
  expect(groupPage?.threads.map((row) => row.thread_id)).toEqual([`msg_${HOME}`]);
  expect([...host.querySelectorAll('[data-archived-thread]')].map((row) => row.getAttribute('data-archived-thread'))).toEqual([`msg_${HOME}`]);
  expect(decisionsHeld?.map((one) => one.thread.id)).toEqual([`msg_${HOME}`]);
  expect(host.textContent).toContain(`Renewal ${HOME}`);
});

test.skipIf(!hasDom)('off from the start: each is read as before, and no read names an Inbox', async () => {
  mount(<Window />);
  await settle();
  for (const path of PATHS) expect({ path, reads: askedFor(path) }).toEqual({ path, reads: expect.arrayContaining(['all']) as never });
  expect(reads.some((url) => url.searchParams.has('inbox'))).toBe(false);
});
