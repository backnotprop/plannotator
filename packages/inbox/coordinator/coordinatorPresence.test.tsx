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
  for (const key of Object.keys(window.localStorage)) {
    if (key.startsWith('plannotator-inbox-recap:')) window.localStorage.removeItem(key);
  }
});

async function render(node: ReactNode, client?: import('@tanstack/react-query').QueryClient): Promise<HTMLElement> {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client ?? new QueryClient()}>{node}</QueryClientProvider>));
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

test.skipIf(!hasDom)("one Totman per chat in the header and sidebar until a face is picked", async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const c = coordinator('A1', 'Release week');
  setInboxAgents([{ agents: [chatAgent(c.thread_id, 'a1')], total: 1, ended_today: 0 }]);
  const host = await render(
    <>
      <CoordinatorFace chat={c.thread_id} host="claude-code" name="Release week" size={30} />
      <CoordinatorFace chat={c.thread_id} host={null} name="Release week" size={20} />
    </>,
  );
  const face = host.querySelector('.ib-co-face')!;
  expect(face.getAttribute('data-co-face')).toBe('lch_a1');
  const src = face.querySelector('img')!.getAttribute('src');
  expect(src).toBeTruthy();
  expect([...host.querySelectorAll('.ib-co-totman')].map((img) => img.getAttribute('src'))).toEqual([src, src]);

  // Picked for its agent (anywhere: the Agents list, its picker): the coordinator's face is it.
  await act(async () => faces.hearAgentFacesEvent({ faces: { lch_a1: { face: 'glass-teal', sessions: ['ses_a1'] } }, rev: 1 }));
  expect(face.querySelector('.ib-co-totman')).toBeNull();
  expect(face.querySelector('[data-agent-face]')?.getAttribute('data-agent-face')).toBe('glass-teal');
});

test.skipIf(!hasDom)('sidebar, header and earlier notes follow the new chat owner until a Tot is picked', async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const { CoordinatorNoteMark } = await import('./CoordinatorStillFace');
  const c = coordinator('A9', 'Harbor desk', { chat_agent: { session: 'ses_old', host: 'claude-code' } });
  const old = chatAgent(c.thread_id, 'old');
  setInboxAgents([{ agents: [old] }]);
  store.setCoordinatorsForTest(true, [c]);
  const host = await render(<>
    <CoordinatorFace chat={c.thread_id} host="claude-code" name="Harbor desk" size={30} />
    <CoordinatorFace chat={c.thread_id} host={null} name="Harbor desk" size={20} />
    <CoordinatorNoteMark note={{ coordinator: c.id, name: 'Harbor desk', host: 'claude-code', kind: 'start' }} />
  </>);
  const drawn = () => [...host.querySelectorAll('[data-co-tot]')].map((el) => el.getAttribute('data-co-tot'));
  await until(host, '.ib-mk[data-co-tot]');
  expect(drawn()).toEqual(['claude-code', 'claude-code', 'claude-code']);

  // The old launch is still listed. The new owner's session has not reached the agents list yet.
  const next = { ...c, switched: { message_id: 'msg_switch', at: iso(MIN) }, chat_agent: { session: 'ses_new', host: 'codex' } };
  act(() => store.setCoordinatorsForTest(true, [next]));
  expect(drawn()).toEqual(['codex', 'codex', 'codex']);

  const pi = { ...next, chat_agent: { session: 'ses_pi', host: 'pi' } };
  act(() => {
    setInboxAgents([{ agents: [old, { ...chatAgent(c.thread_id, 'pi'), host: 'pi', runtime: 'oh-my-pi' }] }]);
    // A newer linked Inbox picked a key this one does not know.
    store.setCoordinatorsForTest(true, [{ ...pi, tot: 'future-tot' } as unknown as InboxCoordinator]);
  });
  expect(drawn()).toEqual(['oh-my-pi', 'oh-my-pi', 'oh-my-pi']);

  // Picking the automatic Tot deliberately pins it, even after switching back.
  act(() => store.setCoordinatorsForTest(true, [{ ...pi, tot: 'oh-my-pi' }]));
  act(() => store.setCoordinatorsForTest(true, [{ ...next, tot: 'oh-my-pi' }]));
  expect(drawn()).toEqual(['oh-my-pi', 'oh-my-pi', 'oh-my-pi']);
});

test.skipIf(!hasDom)('a linked coordinator keeps one place on its Tot, at work and at rest, and on a picked face when the agent moves', async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const chat = 'msg_chat';
  const agent = { ...chatAgent(chat, 'a1'), runs_in: { in: 'conductor' } };
  setInboxAgents([{ machine: 'other', agents: [agent] }]);
  const host = await render(<>
    <CoordinatorFace chat={chat} host="claude-code" name="Release" size={30} />
    <CoordinatorFace chat={chat} host="claude-code" name="Release" size={30} turn="working" />
    <CoordinatorFace chat={chat} host="claude-code" name="Release" size={20} />
  </>);
  const badges = () => [...host.querySelectorAll('.ib-co-face')].map((face) => [...face.querySelectorAll('.ib-place-mark')].map((mark) => mark.getAttribute('aria-label')));
  expect(badges()).toEqual([['In Conductor'], ['In Conductor'], ['In Conductor']]);
  await act(async () => faces.hearAgentFacesEvent({ faces: { lch_a1: { face: 'glass-teal', sessions: ['ses_a1'] } }, rev: 1 }));
  act(() => setInboxAgents([{ machine: 'other', agents: [{ ...agent, moved: { to: 'boat', state: 'there' } }] }]));
  expect(badges()).toEqual([['On boat'], ['On boat'], ['On boat']]);
});

test.skipIf(!hasDom)("an agent the Inbox did not launch (a session already running): its face is that session's, found by the record's chat_agent", async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const c = coordinator('A9', 'Harbor desk', { chat_agent: { session: 'ses_run_old', host: 'codex' } });
  // Its agent now runs as a later session that continues the one the chat names; another agent launched elsewhere.
  const running = { id: 'agt_run', session: 'ses_run', continues: ['ses_run_old'], host: 'codex', state: 'idle' } as unknown as InboxAgent;
  setInboxAgents([{ agents: [chatAgent('msg_other', 'x1'), running], total: 2, ended_today: 0 }]);
  store.setCoordinatorsForTest(true, [c]);
  const host = await render(<CoordinatorFace chat={c.thread_id} host="codex" name="Harbor desk" size={30} />);
  expect(host.querySelector('.ib-co-face')?.getAttribute('data-co-face')).toBe('agt_run');
});

test.skipIf(!hasDom)("agents past the list's cap: its face and its worker's state are still its own, and the sidebar's agents stay as listed", async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const { useCoordinatorLines } = await import('./useCoordinatorLines');
  const { useInboxAgents } = await import('../agentsList');
  const { QueryClient } = await import('@tanstack/react-query');
  const entry = { thread_id: 'msg_w', how: 'adopted' as const, from_message_id: null, added_at: iso(60 * MIN) };
  const c = coordinator('B7', 'Harbor desk', { chat_agent: { session: 'ses_chat', host: 'codex' }, managed: [entry] });
  const agent = (session: string, state: string) => ({ id: session, session, host: 'codex', state, live: true }) as unknown as InboxAgent;
  setInboxAgents([{ agents: [agent('ses_new', 'idle')], past_cap: [{ ...agent('ses_chat', 'idle'), continues: ['ses_chat_old'] }, agent('ses_w', 'working')], total: 3, ended_today: 0 }]);
  store.setCoordinatorsForTest(true, [c]);
  const codex = { kind: 'agent', host: 'codex', session: 'ses_w', name: 'Codex' };
  const row = {
    thread_id: 'msg_w', thread_name: 'Rounding', subject: 'Rounding', project: { id: 'prj_ledger', name: 'ledger' }, section: 'quiet', unread: false, created_at: iso(60 * MIN), last_at: iso(MIN), last_agent_at: iso(MIN),
    author: codex, participants: [codex], addressee: codex, questions: { open: 0, prompt: null }, sent: null, run: null, resolved_at: null, waiting_since: null,
  } as unknown as InboxListRow;
  const client = new QueryClient();
  client.setQueryData(['inbox', 'list'], { sections: [{ id: 'quiet', threads: [row] }] });
  const Read = () => (
    <>
      <i data-worker={useCoordinatorLines(c).lines[0]?.thread.agentState ?? 'not known'} />
      <i data-sidebar={useInboxAgents()!.flatMap((group) => group.agents.map((a) => a.session)).join()} />
    </>
  );
  const host = await render(<><CoordinatorFace chat={c.thread_id} host="codex" name="Harbor desk" size={30} /><Read /></>, client);
  expect(host.querySelector('.ib-co-face')?.getAttribute('data-co-face')).toBe('ses_chat');
  expect(host.querySelector('[data-worker]')?.getAttribute('data-worker')).toBe('working');
  expect(host.querySelector('[data-sidebar]')?.getAttribute('data-sidebar')).toBe('ses_new');
  // Its face picked while it ran as an earlier session.
  await act(async () => faces.hearAgentFacesEvent({ faces: { ses_chat_old: { face: 'glass-teal', sessions: ['ses_chat_old'] } }, rev: 100 }));
  expect(host.querySelector('.ib-co-face [data-agent-face]')?.getAttribute('data-agent-face')).toBe('glass-teal');
});

test.skipIf(!hasDom)('Recap opens the exact local or linked worker and puts new decisions and failures first between visits', async () => {
  const { CoordinatorPresence } = await import('./CoordinatorPresence');
  const c = coordinator('B7', 'Harbor desk');
  const opened: string[] = [];
  const view = (lines: CoordinatorLines) => (
    <CoordinatorPresence coordinator={c} thread={chatThread(c)} lines={lines} onOpen={id => opened.push(id)} />
  );
  const decision = (id: string) => ({ id, kind: 'question' as const, prompt: 'Private question', at: iso(MIN), now: { state: 'waiting' as const } });
  const local = line('msg_a', { open: 2 });
  local.entry.passed_up = [decision('q1'), decision('q2')];
  const linked = { ...line('msg_b', { open: 1 }), machine: 'Laptop' };
  linked.entry.passed_up = [decision('before')];
  linked.row.thread_name = local.row.thread_name;
  const working = line('msg_c', { running: true });
  const host = await render(view(linesOf([local, linked, working])));
  const visit = async (lines: CoordinatorLines) => {
    await act(async () => root!.render(null));
    await act(async () => root!.render(view({ ...linesOf([]), pending: true })));
    await act(async () => root!.render(view(lines)));
  };
  expect(host.querySelector('[data-co-recap-new]')).toBeNull();
  expect(host.querySelector('[data-co-recap-group="working"]')).toBeNull();
  expect(host.querySelector('[data-co-recap-thread]')).toBeNull();

  // One answer leaves an existing decision. The other thread gets a replacement with no count change.
  local.entry.passed_up!.shift();
  linked.entry.passed_up = [decision('after')];
  const failed = line('msg_c', { pulls: [failing] });
  await visit(linesOf([local, linked, failed]));
  expect(host.querySelector('[data-co-recap-new]')?.getAttribute('data-co-recap-new')).toBe('2');
  for (const group of ['needs_you', 'stuck']) {
    const details = host.querySelector<HTMLDetailsElement>(`[data-co-recap-group="${group}"]`)!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
  }
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-co-recap-thread]')];
  expect(buttons.map(b => b.dataset.coRecapThread)).toEqual(['msg_b', 'msg_a', 'msg_c']);
  expect(buttons[0]!.textContent).toContain('Laptop');
  for (const button of buttons) button.click();
  expect(opened).toEqual(['msg_b', 'msg_a', 'msg_c']);

  linked.place.at = NOW;
  linked.row.last_at = iso(0);
  await visit(linesOf([linked, local, failed]));
  expect(host.querySelector('[data-co-recap-new]')).toBeNull();
});

test.skipIf(!hasDom)('the presence: greeting from its counts, the arc only while a pass runs, its messages under its name', async () => {
  const { CoordinatorPresence } = await import('./CoordinatorPresence');
  const { withCoordinator } = await import('./CoordinatorScreen');
  const lines = linesOf([line('msg_a', { open: 1 }), line('msg_b', { open: 2 }), line('msg_c', { pulls: [failing] }), line('msg_d', { running: true })]);
  const resting = coordinator('A2', 'Release week', { pass: { started_at: iso(10 * MIN), threads: 4, ended_at: iso(4 * MIN) }, summary: { text: '**msg_a** waits on you.', at: iso(60 * MIN) } });
  const host = await render(<CoordinatorPresence coordinator={resting} thread={chatThread(resting)} lines={lines} onOpen={() => {}} />);
  expect(host.querySelector('[data-co-greeting] b')?.textContent).toBe('2 things need you, and 1 is stuck.');
  expect(host.querySelector('.ib-co-since-t strong .ib-co-link')?.textContent).toBe('msg_a');
  expect(host.querySelector('[data-co-presence]')?.getAttribute('aria-label')).toBe('Release week');
  expect(host.querySelector('[data-co-state]')?.getAttribute('data-co-state')).toBe('checked');
  expect(host.querySelector('.ib-co-arc')).toBeNull();

  const checking = { ...resting, pass: { started_at: iso(MIN), threads: 4, ended_at: null } };
  await act(async () => root!.render(<CoordinatorPresence coordinator={checking} thread={chatThread(checking)} lines={lines} onOpen={() => {}} />));
  expect(host.querySelector('[data-co-state]')?.getAttribute('data-co-state')).toBe('checking');
  expect(host.querySelector('[data-co-state] .ib-co-ring')).not.toBeNull();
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
  await until(screen, '[data-coordinator-list]');
  for (let i = 0; i < 20 && !names; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(names ? Object.fromEntries(names) : null).toEqual({ ses_a2: 'Release week', ses_a2_old: 'Release week' });
});

test.skipIf(!hasDom)("its agent not running (no row in the agents' list): its messages still carry the coordinator's name", async () => {
  const { withCoordinator } = await import('./CoordinatorScreen');
  const c = coordinator('A4', 'Harbor desk', { chat_agent: { session: 'ses_ended', host: 'claude-code' } });
  setInboxAgents([]);
  store.setCoordinatorsForTest(true, [c]);
  let names: ReadonlyMap<string, string> | null | undefined;
  function Pane({ notice, speakerNames }: { notice?: ReactNode; speakerNames?: ReadonlyMap<string, string> | null }) {
    names = speakerNames;
    return <section className="ib-pane" data-thread-id={c.thread_id}>{notice}</section>;
  }
  const screen = await render(withCoordinator({ thread: chatThread(c), phone: false, open: () => {} }, <Pane />));
  await until(screen, '[data-coordinator-list]');
  for (let i = 0; i < 20 && !names; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(names ? Object.fromEntries(names) : null).toEqual({ ses_ended: 'Harbor desk' });
});

test.skipIf(!hasDom)('several coordinators: one group, each with its face and count; the open one alone is current; one coordinator stays in the group', async () => {
  const { Sidebar } = await import('../components/Sidebar');
  const { SidebarProvider } = await import('../shell/sidebar');
  const three = [coordinator('B1', 'Release week'), coordinator('B2', 'ledger'), coordinator('B3', 'quill-docs')];
  const hosts = ['claude-code', 'codex', 'pi'];
  setInboxAgents([{ agents: three.map((c, i) => ({ ...chatAgent(c.thread_id, `b${i + 1}`), host: hosts[i] })), total: 3, ended_today: 0 }]);
  const sidebar = async (open: string) => {
    window.location.hash = `thread=${open}`;
    const noop = () => {};
    const host = await render(
      <SidebarProvider>
        <Sidebar rememberSections={false} page="inbox" projectId={null} openThreadId={open} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
      </SidebarProvider>,
    );
    await until(host, '[data-coordinator-nav]');
    return host;
  };

  store.setCoordinatorsForTest(true, three);
  let host = await sidebar(three[1]!.thread_id);
  const group = host.querySelector('[data-coordinator-group]')!;
  const headings = [...host.querySelectorAll<HTMLButtonElement>('[data-sidebar-section]')];
  expect(headings.map((h) => h.dataset.sidebarSection)).toEqual(['projects', 'coordinators', 'agents']);
  const [, crew, agents] = headings;
  for (const h of [crew!, agents!]) {
    expect(h.querySelector(':scope > svg')).toBeNull();
    expect(h.querySelector('.ib-side-sec-chev')).not.toBeNull();
  }
  const entries = [...host.querySelectorAll('[data-coordinator-nav]')];
  // Every one in the group, none left under Inbox.
  expect(entries.map((e) => [group.contains(e), e.textContent])).toEqual([
    [true, 'Release week'],
    [true, 'ledger'],
    [true, 'quill-docs'],
  ]);
  expect(entries.map((e) => e.querySelector('.ib-co-face')?.getAttribute('data-co-face'))).toEqual(['lch_b1', 'lch_b2', 'lch_b3']);
  expect([...host.querySelectorAll('[aria-current="page"]')].map((e) => e.getAttribute('data-coordinator-nav'))).toEqual([three[1]!.id]);
  expect(host.querySelector('[data-inbox-nav]')?.classList.contains('ib-on')).toBe(false);
  expect(entries.map((e) => e.querySelector('.ib-co-face')?.getAttribute('data-co-tot'))).toEqual(hosts);
  const portraits = entries.map((e) => e.querySelector('img')?.getAttribute('src'));
  expect(new Set(portraits).size).toBe(3);
  act(() => crew!.click());
  expect(host.querySelector('[data-coordinator-nav]')).toBeNull();
  expect(agents!.getAttribute('aria-expanded')).toBe('true');
  act(() => agents!.click());
  act(() => crew!.click());
  expect(agents!.getAttribute('aria-expanded')).toBe('false');
  await until(host, '[data-coordinator-nav]');
  act(() => agents!.click());
  act(() => root?.unmount());
  document.body.innerHTML = '';

  // Removing the others leaves this chat with the same face.
  store.setCoordinatorsForTest(true, [three[0]!]);
  host = await sidebar(three[0]!.thread_id);
  expect(host.querySelector('[data-coordinator-group] [data-coordinator-nav] img')?.getAttribute('src')).toBe(portraits[0]);
  expect(host.querySelectorAll('[data-coordinator-nav]')).toHaveLength(1);
  expect(host.querySelector('[data-coordinator-nav]')?.getAttribute('aria-current')).toBe('page');
});

/** The Inbox list as a read leaves it, with these rows. */
const listWith = (rows: unknown[]) => ({ sections: [{ id: 'quiet', threads: rows }] }) as unknown as import('../api').ListModel;

test.skipIf(!hasDom)('no greeting before its threads are counted: never "Nothing needs you" while the list is unread', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const { CoordinatorHead } = await import('./CoordinatorParts');
  const held = { thread_id: 'msg_a', how: 'started' as const, from_message_id: null, added_at: iso(60 * MIN) };
  const c = coordinator('C1', 'Release week', { managed: [held], summary: { text: 'harbor is waiting on you.', at: iso(60 * MIN) } });
  const client = new QueryClient();
  const { CoordinatorNotice } = await import('./CoordinatorParts');
  const { CoordinatorRecap } = await import('./CoordinatorScreen');
  const host = await render(<CoordinatorRecap owner={c.id}>
    <CoordinatorHead coordinator={c} thread={chatThread(c)} />
    <CoordinatorNotice coordinator={c} thread={chatThread(c)} phone={false} open={() => {}} />
  </CoordinatorRecap>, client);
  expect(host.querySelector('[data-co-presence]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.ib-co-recap')!.click());
  // It holds a thread and the list is not read: its summary's lead-in, no sentence about the counts.
  expect(document.querySelector('[data-co-presence]')).not.toBeNull();
  expect(document.querySelector('[data-co-greeting] b')).toBeNull();
  expect(document.querySelector('[data-co-greeting]')?.textContent?.startsWith('Since you were last here, ')).toBe(true);
  // The list read: the greeting comes, from the counts.
  await act(async () => putList(client, listWith([{ ...line('msg_a', {}).row, section: 'quiet', author: { kind: 'user' } }])));
  expect(document.querySelector('[data-co-greeting] b')?.textContent).toBeTruthy();
});

test.skipIf(!hasDom)("its name is one in the sidebar and in its presence: the chat's subject when its thread name is blank", async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const { Sidebar } = await import('../components/Sidebar');
  const { SidebarProvider } = await import('../shell/sidebar');
  const { CoordinatorPresence } = await import('./CoordinatorPresence');
  const c = coordinator('E1', '', { name: null });
  const chat = { ...chatThread(c), thread_name: '  ', subject: 'Keep harbor moving' } as InboxThread;
  const client = new QueryClient();
  putList(client, listWith([{ thread_id: c.thread_id, thread_name: '  ', subject: 'Keep harbor moving', section: 'quiet', last_at: iso(MIN), project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', questions: { open: 0 } }]));
  store.setCoordinatorsForTest(true, [c]);
  const noop = () => {};
  const host = await render(
    <>
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} openThreadId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
      </SidebarProvider>
      <CoordinatorPresence coordinator={c} thread={chat} lines={linesOf([])} onOpen={noop} />
    </>,
    client,
  );
  await until(host, '[data-coordinator-nav]');
  expect(host.querySelector('[data-coordinator-nav] .ib-co-navname')?.textContent).toBe('Keep harbor moving');
  expect(host.querySelector('[data-co-presence]')?.getAttribute('aria-label')).toBe('Keep harbor moving');
});

test.skipIf(!hasDom)("the compact identity appears before scrolling and leaves the title accessible and editable", async () => {
  // The chunk's stylesheet as the page gets it (a test's `?inline` import is a stand-in, not the file).
  const { readFileSync } = await import('node:fs');
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync(new URL('./coordinator.css', import.meta.url), 'utf8');
  document.head.appendChild(sheet);
  try {
    const { CoordinatorHead } = await import('./CoordinatorParts');
    const { CoordinatorPresence } = await import('./CoordinatorPresence');
    const { ThreadBarTitle } = await import('../thread/ThreadBarTitle');
    const { startThreadRename, endThreadRename } = await import('../thread/threadRename');
    // No pass: nothing writes one yet.
    const c = coordinator('D1', 'Release week');
    const chat = { ...chatThread(c), project: { id: 'prj_harbor', name: 'harbor' } } as InboxThread;
    const screen = () => (
      <>
        <div className="ib-phead">
          <ThreadBarTitle thread={chat} name="Coordinator" heading="Keep the release week moving" />
          <CoordinatorHead coordinator={c} thread={chat} />
        </div>
        <CoordinatorPresence coordinator={c} thread={chat} lines={linesOf([])} onOpen={() => {}} />
      </>
    );
    let host = await render(screen());
    const head = host.querySelector('[data-co-head]')!;
    expect(head).not.toBeNull();
    // No state, and nothing after the name (no rule, no gap) in the block or in the header.
    expect(host.querySelector('[data-co-state]')).toBeNull();
    expect([...head.children].map((e) => e.className)).toEqual(['ib-co-face', 'ib-co-head-name']);
    expect(host.querySelector('[data-co-presence] .ib-co-face, .ib-co-pres-name')).toBeNull();
    // The title is hidden to the eye only: still the pane's h2, focusable, read by a screen reader.
    const title = host.querySelector<HTMLElement>('h2.ib-phsubj')!;
    expect(getComputedStyle(title).display).not.toBe('none');
    expect(getComputedStyle(title).position).toBe('absolute');
    expect(getComputedStyle(head).display).not.toBe('none');
    // Rename…: the field shows in the title's place, and the header does not swap. (Drawn afresh: happy-dom does not
    // restyle a sibling when a `:has()` it hangs on changes.)
    await act(async () => startThreadRename(c.thread_id));
    act(() => root?.unmount());
    document.body.innerHTML = '';
    host = await render(screen());
    const field = host.querySelector<HTMLElement>('h2.ib-phsubj[data-renaming]')!;
    expect(field).not.toBeNull();
    expect(getComputedStyle(field).position).not.toBe('absolute');
    expect(getComputedStyle(host.querySelector('[data-co-head]')!).display).toBe('none');
    await act(async () => endThreadRename(c.thread_id));
    expect(getComputedStyle(host.querySelector('h2.ib-phsubj')!).position).toBe('absolute');
    act(() => root?.unmount());
    document.body.innerHTML = '';

    // A phone keeps the same compact identity, with a separate Threads view.
    const { withCoordinator } = await import('./CoordinatorScreen');
    store.setCoordinatorsForTest(true, [c]);
    function Pane({ notice, sketchHeader }: { notice?: ReactNode; sketchHeader?: ReactNode }) {
      return <section className="ib-pane">{sketchHeader}{notice}</section>;
    }
    host = await render(withCoordinator({ thread: chat, phone: true, open: () => {} }, <Pane />));
    await until(host, '[data-co-head]');
    expect(host.querySelector('[data-co-presence]')).toBeNull();
    expect(host.querySelector('.ib-co-dock')?.hasAttribute('hidden')).toBe(true);
    expect(host.querySelector('[data-co-head]')!.textContent).toContain(c.name!);
    // Recap and Threads are icon buttons with names, no words and no bare arrow beside the name.
    const [recapButton, threadsButton] = [host.querySelector<HTMLButtonElement>('button.ib-co-recap')!, host.querySelector<HTMLButtonElement>('[data-co-phone-toggle]')!];
    expect(host.querySelector('[data-co-head] .ib-ic')).toBeNull();
    for (const [button, name] of [[recapButton, 'Recap'], [threadsButton, 'Threads']] as const) {
      expect(button.getAttribute('aria-label')!.startsWith(name)).toBe(true);
      expect(button.querySelector('svg')).not.toBeNull();
      expect(button.textContent).toMatch(/^\d*$/);
    }
    await act(async () => recapButton.click());
    expect(document.querySelector('[data-co-presence]')).not.toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('.ib-co-summary-top button')!.click());
    expect(document.querySelector('[data-co-presence]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-co-phone-toggle]')!.click());
    expect(host.querySelector('.ib-co-dock')?.hasAttribute('hidden')).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('.ib-co-tabs button')!.click());
    expect(host.querySelector('.ib-co-dock')?.hasAttribute('hidden')).toBe(true);
  } finally {
    sheet.remove();
  }
});

test.skipIf(!hasDom)("the coordinator's status is announced once in the header while ordinary threads keep their marks", async () => {
  const { withCoordinator } = await import('./CoordinatorScreen');
  const { HeadMark } = await import('../parts/MessageHead');
  const other = { thread_id: 'msg_plain', thread_name: 'Fern-api releases', subject: 'Fern-api releases', messages: [{ id: 'msg_plain', author: { kind: 'user' }, launch: { agent: 'claude-code' } }] } as unknown as InboxThread;
  const message = (session: string, id: string, host = 'claude-code') => ({ id, author: { kind: 'agent', host, name: host === 'codex' ? 'Codex' : 'Claude Code', session }, body: '' }) as unknown as import('@plannotator/core/inbox-types').InboxMessageWire;
  // A pane as the Inbox draws it: the header with the screen's part, the notice, two messages of its agent (now and an
  // earlier session it goes on from) and one of another agent tagged into the chat.
  function Pane({ notice, sketchHeader, thread }: { notice?: ReactNode; sketchHeader?: ReactNode; thread: InboxThread }) {
    return (
      <section className="ib-pane" data-thread-id={thread.thread_id}>
        <div className="ib-phead">{sketchHeader}</div>
        {notice}
        <article data-m="now">
          <HeadMark message={message('ses_f1', 'm1')} />
        </article>
        <article data-m="before">
          <HeadMark message={message('ses_f1_old', 'm2')} />
        </article>
        <article data-m="other">
          <HeadMark message={message('ses_other', 'm3', 'codex')} />
        </article>
      </section>
    );
  }
  const unsaid = (el: Element) => el.closest('[aria-hidden="true"]') !== null;
  const cases = [
    [{ state: 'working' }, 'working', 'Working', coordinator('F1', 'Release week')],
    [{ state: 'blocked', kind: 'question' }, 'question', 'Asking a question', coordinator('F2', 'Release week')],
    [{ state: 'error' }, 'error', 'Stopped on an error', coordinator('F3', 'Release week')],
    // No name yet (none given, its thread's name and subject blank): the same, though its messages carry no name.
    [{ state: 'working' }, 'working', 'Working', coordinator('F4', '', { name: null })],
  ] as const;
  for (const [mark, state, words, c] of cases) {
    const chat = c.name ? chatThread(c) : ({ ...chatThread(c), thread_name: ' ', subject: ' ' } as InboxThread);
    const otherAgent = { id: 'lch_other', session: 'ses_other', host: 'codex', state: 'working', rex_mark: mark } as unknown as InboxAgent;
    setInboxAgents([{ agents: [{ ...chatAgent(c.thread_id, 'f1'), state: 'working', rex_mark: mark } as InboxAgent, otherAgent], total: 2, ended_today: 0 }]);
    store.setCoordinatorsForTest(true, [c]);
    const host = await render(withCoordinator({ thread: chat, phone: false, open: () => {} }, <Pane thread={chat} />));
    // Working is the ring round the whole face; every other state is the mark on its corner.
    const status = state === 'working' ? '[data-co-working]' : '.ib-rxm';
    await until(host, `[data-co-head] ${status}`);
    expect(host.querySelector('[data-co-presence]')).toBeNull();
    expect([...host.querySelectorAll('[data-co-head] .ib-co-face :is(.ib-rxm, [data-co-working])')].map((el) => el.getAttribute('data-rx-state') ?? 'working')).toEqual([state]);
    // Not on its messages' marks, of either session, from the first draw the face carries it; another agent's keeps its own.
    expect([...host.querySelectorAll('article')].map((a) => [a.getAttribute('data-m'), a.querySelector('.ib-rxm')?.getAttribute('data-rx-state') ?? null])).toEqual([
      ['now', null],
      ['before', null],
      ['other', state],
    ]);
    // Said once on the header's face.
    const heard = [...host.querySelectorAll('.ib-co-face :is(.ib-rxm, .ib-co-arc)[role="img"]')].filter((el) => !unsaid(el));
    expect(heard.map((el) => [el.closest('[data-co-head]') !== null, el.getAttribute('aria-label')])).toEqual([[true, words]]);
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';

    // An ordinary thread with an agent of the same mark: its messages' marks carry it, as before.
    setInboxAgents([{ agents: [{ id: 'lch_p', session: 'ses_p', host: 'claude-code', state: 'working', rex_mark: mark } as unknown as InboxAgent], total: 1, ended_today: 0 }]);
    function Plain({ notice, sketchHeader }: { notice?: ReactNode; sketchHeader?: ReactNode }) {
      return (
        <section className="ib-pane" data-thread-id={other.thread_id}>
          <div className="ib-phead">{sketchHeader}</div>
          {notice}
          <article>
            <HeadMark message={message('ses_p', 'p1')} />
          </article>
        </section>
      );
    }
    const plain = await render(withCoordinator({ thread: other, phone: false, open: () => {} }, <Plain />));
    expect(plain.querySelector('article .ib-rxm')?.getAttribute('data-rx-state')).toBe(state);
    expect(plain.querySelector('[data-co-presence], [data-co-head]')).toBeNull();
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
    store.resetCoordinatorsForTest();
  }
});

test.skipIf(!hasDom)('linked turns drive both Tots, a prompt beats work, and success plays once only for a turn seen running', async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const chat = 'msg_linked';
  const agent = chatAgent(chat, 'tot');
  const update = (over: Partial<InboxAgent>) => act(() => {
    setInboxAgents([{ machine: 'studio', agents: [{ ...agent, ...over }] }]);
  });
  update({ rex_mark: { state: 'done' } });
  const host = await render(<>
    <CoordinatorFace chat={chat} host="claude-code" name="Release" size={30} status />
    <CoordinatorFace chat={chat} host="claude-code" name="Release" size={20} place="nav" />
  </>);
  const expectBoth = (mood: string) => expect([...host.querySelectorAll('[data-mood]')].map(el => el.getAttribute('data-mood'))).toEqual([mood, mood]);
  expectBoth('idle');
  update({ state: 'working' });
  expectBoth('working');
  update({ state: 'working', status_mark: { state: 'blocked', where: 'terminal', kind: 'permission' } });
  expectBoth('ask');
  update({ launch: { ...agent.launch!, run: 'waiting_answer' } });
  expectBoth('ask');
  update({ launch: { ...agent.launch!, run: 'working' } });
  expectBoth('working');
  update({ launch: { ...agent.launch!, run: 'failed', turn_error: true } });
  expectBoth('idle');
  update({ state: 'working' });
  update({ rex_mark: { state: 'done' } });
  expectBoth('done');
  act(() => {
    for (const head of host.querySelectorAll('.ib-tot-head')) {
      head.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'ib-pride' }));
    }
  });
  update({ rex_mark: { state: 'done' }, last_seen_at: iso(0) });
  expectBoth('idle');
});
