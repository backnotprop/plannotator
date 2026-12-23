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
const until = async (host: HTMLElement, selector: string, count = 1) => {
  for (let i = 0; i < 40 && host.querySelectorAll(selector).length < count; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};

const chatAgent = (chat: string, n: string): InboxAgent => ({ id: `lch_${n}`, session: `ses_${n}`, continues: [`ses_${n}_old`], host: 'claude-code', state: 'idle', launch: { id: `lch_${n}`, thread_id: chat } }) as unknown as InboxAgent;
const coordinator = (n: string, name: string, over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({
  id: `coo_01KBZ00000000000000000000${n}`, thread_id: `msg_chat_${n}`, name, created_at: iso(3 * 24 * 60 * MIN), managed: [], ...over,
});
const chatThread = (c: InboxCoordinator) =>
  ({ thread_id: c.thread_id, thread_name: 'Coordinator', subject: 'Keep the release week moving', messages: [{ id: c.thread_id, author: { kind: 'user' }, launch: { agent: 'claude-code' } }] }) as unknown as InboxThread;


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
  await until(host, '[data-co-tot]', 3);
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

test.skipIf(!hasDom)("its own messages carry its name in the chat, now and before", async () => {
  const { withCoordinator } = await import('./CoordinatorScreen');
  const resting = coordinator('A2', 'Release week', { pass: { started_at: iso(10 * MIN), threads: 4, ended_at: iso(4 * MIN) } });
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
        <Sidebar rememberSections={false} page="inbox" projectId={null} openThreadId={open} inboxCount={0} projects={[{ id: 'prj_harbor', name: 'harbor', root: '/x/harbor' }] as never} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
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

test.skipIf(!hasDom)("its name in the sidebar is the chat's subject when its thread name is blank", async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const { Sidebar } = await import('../components/Sidebar');
  const { SidebarProvider } = await import('../shell/sidebar');
  const c = coordinator('E1', '', { name: null });
  const client = new QueryClient();
  putList(client, listWith([{ thread_id: c.thread_id, thread_name: '  ', subject: 'Keep harbor moving', section: 'quiet', last_at: iso(MIN), project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', questions: { open: 0 } }]));
  store.setCoordinatorsForTest(true, [c]);
  const noop = () => {};
  const host = await render(
    <>
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} openThreadId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
      </SidebarProvider>
    </>,
    client,
  );
  await until(host, '[data-coordinator-nav]');
  expect(host.querySelector('[data-coordinator-nav] .ib-co-navname')?.textContent).toBe('Keep harbor moving');
});

test.skipIf(!hasDom)("the compact identity appears before scrolling and leaves the title accessible and editable", async () => {
  // The chunk's stylesheet as the page gets it (a test's `?inline` import is a stand-in, not the file).
  const { readFileSync } = await import('node:fs');
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync(new URL('./coordinator.css', import.meta.url), 'utf8');
  document.head.appendChild(sheet);
  try {
    const { CoordinatorHead } = await import('./CoordinatorParts');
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
      </>
    );
    let host = await render(screen());
    // No Recap (the person, 2026-12-16: "I want to remove the recap panel from coordinator."): no button, no panel.
    expect(host.querySelector('.ib-co-recap, [aria-label="Recap"], [data-co-presence]')).toBeNull();
    const head = host.querySelector('[data-co-head]')!;
    expect(head).not.toBeNull();
    // No state, and nothing after the name (no rule, no gap) in the block or in the header.
    expect(host.querySelector('[data-co-state]')).toBeNull();
    expect([...head.children].map((e) => e.className)).toEqual(['ib-co-face', 'ib-co-head-name']);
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
    // Threads is an icon button with its name, no words and no bare arrow beside the name; there is no Recap.
    const threadsButton = host.querySelector<HTMLButtonElement>('[data-co-phone-toggle]')!;
    expect(host.querySelector('[data-co-head] .ib-ic')).toBeNull();
    expect(host.querySelector('.ib-co-recap, [aria-label="Recap"]')).toBeNull();
    expect(threadsButton.getAttribute('aria-label')!.startsWith('Threads')).toBe(true);
    expect(threadsButton.querySelector('svg')).not.toBeNull();
    expect(threadsButton.textContent).toMatch(/^\d*$/);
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
    // Not on its messages' marks, of either session, from the first draw the face carries it; nor another agent's (a message's mark is always still).
    expect([...host.querySelectorAll('article')].map((a) => [a.getAttribute('data-m'), a.querySelector('.ib-rxm')?.getAttribute('data-rx-state') ?? null])).toEqual([
      ['now', null],
      ['before', null],
      ['other', null],
    ]);
    // Said once on the header's face.
    const heard = [...host.querySelectorAll('.ib-co-face :is(.ib-rxm, .ib-co-arc)[role="img"]')].filter((el) => !unsaid(el));
    expect(heard.map((el) => [el.closest('[data-co-head]') !== null, el.getAttribute('aria-label')])).toEqual([[true, words]]);
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';

    // An ordinary thread with an agent of the same mark: its messages' marks stay still too (its title's face carries it).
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
    expect(plain.querySelector('article .ib-mk')).not.toBeNull();
    expect(plain.querySelector('article .ib-rxm')).toBeNull();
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
  expectBoth('idle');
  update({ state: 'working', status_mark: { state: 'blocked', where: 'terminal', kind: 'permission' } });
  expectBoth('ask');
  update({ launch: { ...agent.launch!, run: 'waiting_answer' } });
  expectBoth('ask');
  update({ launch: { ...agent.launch!, run: 'working' } });
  expectBoth('idle');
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

test.skipIf(!hasDom)('an open card in the chat, and the agent\'s mark for it, leave the face at rest while its agent works; it asks once it stops, and a live prompt still asks', async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const { useState } = await import('react');
  const chat = 'msg_cards';
  const agent = chatAgent(chat, 'cards');
  const update = (over: Partial<InboxAgent>) => act(() => {
    setInboxAgents([{ machine: 'studio', agents: [{ ...agent, ...over }] }]);
  });
  let set: (next: { turn?: 'working'; prompt: boolean }) => void = () => {};
  function Faces() {
    const [now, setNow] = useState<{ turn?: 'working'; prompt: boolean }>({ turn: 'working', prompt: false });
    set = setNow;
    return <>
      <CoordinatorFace chat={chat} host="claude-code" name="Release" size={30} turn={now.turn} asking prompt={now.prompt} status />
      <CoordinatorFace chat={chat} host="claude-code" name="Release" size={20} place="nav" turn={now.turn} asking />
    </>;
  }
  update({ state: 'working', status_mark: { state: 'blocked', where: 'inbox' } });
  const host = await render(<Faces />);
  const moods = () => [...host.querySelectorAll('[data-mood]')].map(el => el.getAttribute('data-mood'));
  expect(host.querySelector('[data-co-working]')).not.toBeNull();
  expect(moods()).toEqual(['idle', 'idle']);
  act(() => set({ turn: 'working', prompt: true }));
  expect(moods()).toEqual(['ask', 'idle']);
  act(() => set({ prompt: false }));
  update({ state: 'idle', status_mark: { state: 'blocked', where: 'inbox' } });
  expect(moods()).toEqual(['ask', 'ask']);
});
