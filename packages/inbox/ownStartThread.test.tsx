/**
 * A thread an own start began (config.json `inboxStarts`, issue #4209), as the thread draws it: the agent is the
 * entry's name with its letter tile, the same as New message's "Starts in" row, at the top ("to boxd in harbor") and
 * on its message. The failure this catches: "to Cloud agent in harbor", or the cloud mark on its message. (Its name
 * drawn twice, "boxd · boxd", is thread/speaker.test.ts's.)
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxRun, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-09T10:00:00.000Z' };
const ROOT_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const SESSION = 'cloud.0a1b2c3d4e5f';

const message = (extra: Partial<InboxMessageWire>): InboxMessageWire => ({
  id: ROOT_ID,
  project_id: PROJECT.id,
  thread_id: ROOT_ID,
  reply_to: null,
  author: { kind: 'person' },
  subject: 'The ledger sync test fails on main.',
  subject_question: null,
  body: 'The ledger sync test fails on main.',
  created_at: '2026-12-09T18:51:00.000Z',
  resolved_at: null,
  idempotency_key: 'c1',
  ...extra,
});

const thread: InboxThread = {
  thread_id: ROOT_ID,
  project: PROJECT,
  subject: 'The ledger sync test fails on main.',
  thread_name: null,
  resolved_at: null,
  messages: [
    message({ to: { host: 'cloud', session: SESSION }, started_by_person: true }),
    message({ id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC', reply_to: ROOT_ID, author: { kind: 'agent', host: 'cloud', session: SESSION, name: 'boxd' }, body: 'On it.', created_at: '2026-12-09T18:52:00.000Z', idempotency_key: 'a1' }),
  ],
};

const run: InboxRun = {
  state: 'working',
  launch_id: 'own_0123456789abcdef',
  agent: 'claude-code',
  project: 'harbor',
  folder: '/work/harbor',
  since: '2026-12-09T18:51:00.000Z',
  again: false,
  stopped_by_person: false,
  cause: null,
  untrusted: false,
  no_retry: true,
  attach_command: null,
  own: { name: 'boxd', link: 'connected', stop_command: true },
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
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
});

test.skipIf(!hasDom)("an own start's agent is the entry's name with its letter tile, at the top and beside the title, never the cloud agent", async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={thread} run={run} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  for (let i = 0; i < 3; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  expect(host.querySelector('[data-started-by]')?.textContent).toBe('You started this threadto boxd in harbor');
  // Its one agent's face is beside the title (thread/TitleFace.tsx), its messages draw none of their own.
  expect(host.querySelector('.ib-phead [data-title-face] [data-agent-face="own-start"] .ib-lm')?.textContent).toBe('BD');
  expect(host.querySelector('.ib-run-text')?.textContent).toBe('Connected on boxd');
  expect(host.querySelector('[data-run-stop]')?.textContent).toBe('Stop');
});
