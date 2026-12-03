/**
 * A coordinator's presence and its place in the sidebar (CoordinatorPresence.tsx, CoordinatorNav.tsx), no server: the
 * record set as a read would leave it, the agents list as a list read would. What this catches: a face that is not its
 * chat's agent's (or no face when none was picked), the working arc turning when no pass runs (or not while one
 * does), a greeting that does not follow the counts, the coordinator's messages not carrying its name, and several
 * coordinators not listed together with the open one (and only it) current.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxListRow, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}
const { setInboxAgents } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');
const faces = (hasDom ? await import('../agents/agentFaces') : {}) as typeof import('../agents/agentFaces');
const store = (hasDom ? await import('./coordinatorStore') : {}) as typeof import('./coordinatorStore');
const NOW = Date.now();
const MIN = 60_000;
const iso = (ago: number) => new Date(NOW - ago).toISOString();

let root: Root | null = null;
const realFetch = globalThis.fetch;
beforeEach(() => {
  if (!hasDom) return;
  // Every read the pieces make answers "not here": the record and the agents are set by hand.
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  setInboxAgents(null);
  faces.resetAgentFaces();
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
  globalThis.fetch = realFetch;
  store.resetCoordinatorsForTest();
});

async function render(node: ReactNode): Promise<HTMLElement> {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return host;
}
/** The coordinator's pieces come from its lazy chunk: let it arrive. */
const until = async (host: HTMLElement, selector: string) => {
  for (let i = 0; i < 40 && !host.querySelector(selector); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};

const chatAgent = (chat: string, n: string): InboxAgent => ({ id: `lch_${n}`, session: `ses_${n}`, continues: [`ses_${n}_old`], host: 'claude-code', state: 'idle', launch: { id: `lch_${n}`, thread_id: chat } }) as unknown as InboxAgent;
const coordinator = (n: string, name: string, over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({
  id: `coo_01KBZ00000000000000000000${n}`, thread_id: `msg_chat_${n}`, name, created_at: iso(3 * 24 * 60 * MIN), managed: [], ...over,
});
const chatThread = (c: InboxCoordinator) =>
  ({ thread_id: c.thread_id, thread_name: 'Coordinator', subject: 'Keep the release week moving', messages: [{ id: c.thread_id, author: { kind: 'user' }, launch: { agent: 'claude-code' } }] }) as unknown as InboxThread;

function line(id: string, over: Partial<GridThreadIn>): CoordinatorLine {
  const thread: GridThreadIn = {
    id, name: id, machine: null, agent: { key: `a_${id}`, name: 'Codex', host: 'codex' }, agentState: 'working', agentHere: true, agentEndedAt: null,
    terminal: null, running: false, created_at: iso(60 * MIN), last_agent_at: iso(2 * MIN), section: 'quiet', waiting_since: null, prompt: null,
    open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false, ...over,
  };
  const row = { thread_id: id, thread_name: id, subject: id, last_at: iso(MIN), project: { id: 'prj_ledger', name: 'ledger' }, project_id: 'prj_ledger', questions: { open: 0 } } as unknown as InboxListRow;
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW), entry: { thread_id: id, how: 'started', from_message_id: null, added_at: iso(60 * MIN) } };
}
const failing = { key: 'gh:o/r#9', label: '#9', state: 'open' as const, added_at: iso(30 * MIN), read_at: null, checks: 'failing' as const, review: null };
function linesOf(lines: CoordinatorLine[]): CoordinatorLines {
  const order = ['needs_you', 'stuck', 'working', 'in_review', 'merged'] as const;
  return { lines, byId: new Map(lines.map((l) => [l.id, l])), groups: order.map((group) => ({ group, lines: lines.filter((l) => l.place.group === group) })).filter((g) => g.lines.length > 0) };
}

test.skipIf(!hasDom)("its face is its chat's agent's face; none picked, the agent's own mark", async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const c = coordinator('A1', 'Release week');
  setInboxAgents([{ agents: [chatAgent(c.thread_id, 'a1')], total: 1, ended_today: 0 }]);
  const host = await render(<CoordinatorFace chat={c.thread_id} host="claude-code" name="Release week" size={30} />);
  const face = host.querySelector('.ib-co-face')!;
  expect(face.getAttribute('data-co-face')).toBe('lch_a1');
  // None picked: the agent's own mark, no picture.
  expect(face.querySelector('.ib-mk')).not.toBeNull();
  expect(face.querySelector('[data-agent-face]')).toBeNull();

  // Picked for its agent (anywhere: the Agents list, its picker): the coordinator's face is it.
  await act(async () => faces.hearAgentFacesEvent({ faces: { lch_a1: { face: 'totman', sessions: ['ses_a1'] } }, rev: 1 }));
  expect(face.querySelector('[data-agent-face]')?.getAttribute('data-agent-face')).toBe('totman');
});

test.skipIf(!hasDom)('the presence: greeting from its counts, the arc only while a pass runs, its messages under its name', async () => {
  const { CoordinatorPresence } = await import('./CoordinatorPresence');
  const { withCoordinator } = await import('./CoordinatorScreen');
  const lines = linesOf([line('msg_a', { open: 1 }), line('msg_b', { open: 2 }), line('msg_c', { pulls: [failing] }), line('msg_d', { running: true })]);
  const resting = coordinator('A2', 'Release week', { pass: { started_at: iso(10 * MIN), threads: 4, ended_at: iso(4 * MIN) }, summary: { text: 'msg_a waits on you.', at: iso(60 * MIN) } });
  const host = await render(<CoordinatorPresence coordinator={resting} thread={chatThread(resting)} lines={lines} onOpen={() => {}} />);
  expect(host.querySelector('[data-co-greeting] b')?.textContent).toBe('2 things need you, and 1 is stuck.');
  expect(host.querySelector('.ib-co-pres-name')?.textContent).toBe('Release week');
  expect(host.querySelector('[data-co-state]')?.getAttribute('data-co-state')).toBe('checked');
  expect(host.querySelector('.ib-co-arc')).toBeNull();

  const checking = { ...resting, pass: { started_at: iso(MIN), threads: 4, ended_at: null } };
  await act(async () => root!.render(<CoordinatorPresence coordinator={checking} thread={chatThread(checking)} lines={lines} onOpen={() => {}} />));
  expect(host.querySelector('[data-co-state]')?.getAttribute('data-co-state')).toBe('checking');
  expect(host.querySelectorAll('.ib-co-face[data-checking] .ib-co-arc')).toHaveLength(1);
  // A pass that began long ago and never ended is not running: no arc, no state.
  const died = { ...resting, pass: { started_at: iso(60 * MIN), threads: 4, ended_at: null } };
  await act(async () => root!.render(<CoordinatorPresence coordinator={died} thread={chatThread(died)} lines={lines} onOpen={() => {}} />));
  expect(host.querySelector('.ib-co-arc, [data-co-state]')).toBeNull();
  act(() => root?.unmount());

  // Its own messages: its agent's sessions (now and before) carry its name in the chat.
  setInboxAgents([{ agents: [chatAgent(resting.thread_id, 'a2')], total: 1, ended_today: 0 }]);
  store.setCoordinatorsForTest(true, [resting]);
  let names: ReadonlyMap<string, string> | null | undefined;
  function Pane({ notice, speakerNames }: { notice?: ReactNode; speakerNames?: ReadonlyMap<string, string> | null }) {
    names = speakerNames;
    return (
      <section className="ib-pane" data-thread-id={resting.thread_id}>
        {notice}
      </section>
    );
  }
  const screen = await render(withCoordinator({ thread: chatThread(resting), phone: false, open: () => {} }, <Pane />));
  await until(screen, '[data-co-presence]');
  for (let i = 0; i < 20 && !names; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(names ? Object.fromEntries(names) : null).toEqual({ ses_a2: 'Release week', ses_a2_old: 'Release week' });
});

test.skipIf(!hasDom)('several coordinators: one group, each with its face and count; the open one alone is current; one coordinator stays under Inbox', async () => {
  const { Sidebar } = await import('../components/Sidebar');
  const { SidebarProvider } = await import('../shell/sidebar');
  const three = [coordinator('B1', 'Release week'), coordinator('B2', 'ledger'), coordinator('B3', 'Docs cleanup')];
  setInboxAgents([{ agents: three.map((c, i) => chatAgent(c.thread_id, `b${i + 1}`)), total: 3, ended_today: 0 }]);
  const sidebar = async (open: string) => {
    window.location.hash = `thread=${open}`;
    const noop = () => {};
    const host = await render(
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} openThreadId={open} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
      </SidebarProvider>,
    );
    await until(host, '[data-coordinator-nav]');
    return host;
  };

  store.setCoordinatorsForTest(true, three);
  let host = await sidebar(three[1]!.thread_id);
  const group = host.querySelector('[data-coordinator-group]')!;
  expect(group.querySelector('h3')?.textContent).toBe('Coordinators');
  const entries = [...host.querySelectorAll('[data-coordinator-nav]')];
  // Every one in the group, none left under Inbox.
  expect(entries.map((e) => [group.contains(e), e.textContent])).toEqual([
    [true, 'Release week'],
    [true, 'ledger'],
    [true, 'Docs cleanup'],
  ]);
  expect(entries.map((e) => e.querySelector('.ib-co-face')?.getAttribute('data-co-face'))).toEqual(['lch_b1', 'lch_b2', 'lch_b3']);
  expect([...host.querySelectorAll('[aria-current="page"]')].map((e) => e.getAttribute('data-coordinator-nav'))).toEqual([three[1]!.id]);
  expect(host.querySelector('[data-inbox-nav]')?.classList.contains('ib-on')).toBe(false);
  act(() => root?.unmount());
  document.body.innerHTML = '';

  // One coordinator: its entry under Inbox, no group.
  store.setCoordinatorsForTest(true, [three[0]!]);
  host = await sidebar(three[0]!.thread_id);
  expect(host.querySelector('[data-coordinator-group]')).toBeNull();
  expect(host.querySelectorAll('[data-coordinator-nav]')).toHaveLength(1);
  expect(host.querySelector('[data-coordinator-nav]')?.getAttribute('aria-current')).toBe('page');
});
