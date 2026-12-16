/**
 * Nudge on the window's own InboxList picks, with Grid off (nothing of Grid is mounted or switched on): the ⋯ offers
 * "Nudge N threads" counting only the picked threads a nudge goes to, and its press writes one reply per thread with
 * the approved words, marked from the list, then one toast with Undo. What regresses if this fails: the list's Nudge
 * missing without Grid, offered when no picked thread takes it, or writing to a thread it should skip.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgentsGroup, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setInboxAgents } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');
const { bulkWrites } = (hasDom ? await import('./bulkWrites') : {}) as typeof import('./bulkWrites');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  if (!hasDom) return;
  globalThis.fetch = realFetch;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  setInboxAgents([]);
});

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
function row(id: string, name: string, session: string, over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_quill',
    project: { id: 'prj_quill', name: 'quill-docs' },
    subject: null,
    thread_name: name,
    author: { kind: 'agent', host: 'claude-code', session, name: null },
    created_at: ago(300),
    last_at: ago(45),
    last_agent_at: ago(45),
    last_author: 'agent',
    message_count: 4,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 },
    waiting_on_person: false,
    section: 'sent',
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
    priority: null,
    grid_nudge: { to: `${id}_last`, seq: 7, agent: { host: 'claude-code', session }, taken: 0, last: null, quiet_from: ago(45) },
    ...over,
  } as InboxListRow;
}
const SECTIONS: InboxListSection[] = [
  {
    id: 'sent',
    label: 'Sent',
    threads: [row('msg_outline', 'Docs outline', 'ses_outline'), row('msg_links', 'Broken links', 'ses_links'), row('msg_busy', 'Search index', 'ses_busy', { last_agent_at: ago(1) })],
  },
];
const agent = (session: string, state: 'idle' | 'working') => ({ id: session, session, host: 'claude-code', label: session, project: null, state, waiting: 0, live: true, started_at: ago(400), last_seen_at: ago(1) });
const AGENTS = [{ total: 3, ended_today: 0, agents: [agent('ses_outline', 'idle'), agent('ses_links', 'idle'), agent('ses_busy', 'working')] }] as InboxAgentsGroup[];

test.skipIf(!hasDom)('with Grid off, the picks’ ⋯ offers Nudge for the threads it reaches, and its press writes one nudge each', async () => {
  if (!hasDom) return;
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : {} });
    return Response.json({ reply: { id: `msg_n${posts.length}` }, replayed: false });
  }) as typeof fetch;
  setInboxAgents(AGENTS);
  const toasts: { lead: string; onUndo?: () => void }[] = [];
  const bulk = bulkWrites({ afterWrite: async () => {}, showToast: (t: { lead: string; onUndo?: () => void }) => void toasts.push(t), dismissToast: () => {}, say: () => {} } as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <InboxList title="Inbox" path={null} scope={null} sections={SECTIONS} filtered={false} narrow={false} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} onRowAction={() => {}} bulk={bulk} pinned={new Set()} />
        </div>
      </SidebarProvider>,
    ),
  );
  const rowEl = (id: string) => host!.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${id}"]`)!;
  for (const id of ['msg_outline', 'msg_links', 'msg_busy']) act(() => void rowEl(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })));
  act(() => host!.querySelector<HTMLButtonElement>('[data-pick-bar] [data-pick-menu="more"]')!.click());
  for (let i = 0; i < 20 && !document.querySelector('[data-pick-popup="more"]'); i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  // Three picked: the agent at work is skipped, so it nudges two.
  const item = document.querySelector<HTMLElement>('[data-pick-popup="more"] [data-bulk-action="nudge"]')!;
  expect(item.textContent).toBe('Nudge 2 threads');
  await act(async () => item.click());
  for (let i = 0; i < 20 && toasts.length === 0; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  const replies = posts.filter((p) => p.url.endsWith('/reply'));
  expect(replies.map((p) => p.url).sort()).toEqual(['/api/inbox/messages/msg_links_last/reply', '/api/inbox/messages/msg_outline_last/reply']);
  expect(replies.find((p) => p.url.includes('msg_outline'))!.body).toMatchObject({ words: 'Docs outline has been quiet for 45 min. Please finish it, or tell me in a few words why it stopped.', nudge: { from: 'list' } });
  expect(toasts.map((t) => t.lead)).toEqual(['Nudged 2 threads']);
  expect(typeof toasts[0]!.onUndo).toBe('function');
});
