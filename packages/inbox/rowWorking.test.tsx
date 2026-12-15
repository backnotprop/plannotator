/**
 * The quiet "Working" in a row's count words (agents/worksHere.ts, rowParts.tsx `CountWords`): only on the thread its
 * agent works in now (`agentWorksHere`: the agents list says it works, and of its threads this is the one it moved in
 * last), and gone once the agent stops. Never a mark on the icon: the words slot only.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { LineCount } = (hasDom ? await import('./components/rowParts') : {}) as typeof import('./components/rowParts');
const { createInboxQueryClient } = (hasDom ? await import('./data/client') : {}) as typeof import('./data/client');
const { putList } = (hasDom ? await import('./data/queries/list') : {}) as typeof import('./data/queries/list');
const { setInboxAgents } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  setInboxAgents(null);
});

function row(id: string, at: string): InboxListRow {
  return {
    thread_id: id,
    section: 'quiet',
    unseen: 0,
    unread: false,
    answered_not_sent: false,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    priority: null,
    snoozed: null,
    resolved_at: null,
    sent: null,
    author: { kind: 'agent', host: 't3', session: 'ses_t3a', name: 'T3 Code' },
    project: { id: 'prj_1', name: 'harbor' },
    last_at: at,
    last_agent_at: at,
  } as unknown as InboxListRow;
}

const agent = (state: string) => [{ agents: [{ id: 'ses_t3a', session: 'ses_t3a', host: 't3', project: { id: 'prj_1', name: 'harbor' }, state, waiting: 0, live: true, started_at: null, last_seen_at: null }], total: 1, ended_today: 0 }];

test.skipIf(!hasDom)('Working shows only on the thread the agent moved in last, and goes when it stops', () => {
  const client = createInboxQueryClient();
  const latest = row('msg_new', '2026-12-15T10:05:00.000Z');
  const older = row('msg_old', '2026-12-15T09:00:00.000Z');
  putList(client, { sections: [{ id: 'quiet', label: 'Quiet', threads: [latest, older] }] } as never);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <div data-row="new"><LineCount row={latest} /></div>
        <div data-row="old"><LineCount row={older} /></div>
      </QueryClientProvider>,
    ),
  );
  const words = (which: string) => host!.querySelector(`[data-row="${which}"] [data-count-words]`)?.getAttribute('data-count-words') ?? null;
  expect(words('new')).toBeNull();
  act(() => setInboxAgents(agent('working')));
  expect(words('new')).toBe('Working');
  expect(words('old')).toBeNull();
  act(() => setInboxAgents(agent('idle')));
  expect(words('new')).toBeNull();
});
