/**
 * Stop coordinator from the chat's "…" menu and from its sidebar entry's "…" (coordinator/stopCoordinator.ts,
 * CoordinatorMenuItem.tsx, CoordinatorNavMore.tsx), on the real ThreadMore and the real Sidebar, the coordinators route
 * behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: either item showing while the switch is off, on an ordinary thread or on an ended coordinator's
 * chat; a stop that goes another way than the page's (`POST …/coordinators/:id/end`), or twice (a second press while
 * the first is on its way included); focus dropped on <body> after it, or sent to another entry than the one now in the
 * stopped one's place, or pulled from where the person moved it meanwhile; a refused or failed end that changes the
 * entry, its menu or focus; a stop from the sidebar that navigates away from the thread on screen; the sidebar's "…"
 * drawn inside the entry (its press would open the chat), without its row's name, not reachable by keyboard, or pushing
 * out the "+"; the group not redrawn after one of two stops.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { ThreadMore } = (hasDom ? await import('../components/CopyMenus') : {}) as typeof import('../components/CopyMenus');
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { readRoute } = await import('../app/route');
const { setCoordinatorsForTest, resetCoordinatorsForTest, useCoordinators } = await import('./coordinatorStore');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');

const CHAT = 'msg_01M62DTT05NJ59ZR4AJCDJ70XK';
const coordinator = (n: number, thread = n === 1 ? CHAT : `msg_chat${n}`): InboxCoordinator => ({
  id: `coo_01KBZ0000000000000000000A${n}`, thread_id: thread, name: n === 1 ? 'Release week' : `Bob Tully ${n}`, created_at: new Date().toISOString(), managed: [],
});
/** A chat as the window has it: the person's root, an agent the Inbox launched. */
const chat = (id = CHAT) => ({ thread_id: id, subject: 'Release week', messages: [{ id, thread_id: id, author: { kind: 'person' }, started_by_person: true, launch: { agent: 'claude-code' } }] }) as unknown as InboxThread;

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
/** Every POST that reached a coordinators route. */
let posts: string[] = [];
let records: InboxCoordinator[] = [];
/** While set, an end's answer waits for it (the request on its way). */
let hold: Promise<void> | null = null;
/** An end the Inbox refuses (409) or that never reaches it (the fetch rejects). */
let refuse: 'refused' | 'failed' | null = null;

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  posts = [];
  hold = null;
  refuse = null;
  window.location.hash = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    const end = /^\/api\/inbox\/coordinators\/([^/]+)\/end$/.exec(url.pathname);
    if (end && init?.method === 'POST') {
      posts.push(url.pathname);
      if (hold) await hold;
      if (refuse === 'failed') throw new TypeError('Failed to fetch');
      if (refuse === 'refused') return Response.json({ error: 'not_a_coordinator', message: 'That is not a coordinator.' }, { status: 409 });
      const c = records.find((r) => r.id === end[1])!;
      return Response.json({ serverSession: 's', ok: true, coordinator: { ...c, ended_at: new Date().toISOString() } });
    }
    return Response.json({ error: 'not here' }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  window.location.hash = '';
  globalThis.fetch = realFetch;
  resetCoordinatorsForTest();
});

function given(on: boolean, list: InboxCoordinator[]) {
  records = list;
  setCoordinatorsForTest(on, list);
}

function mount(node: ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

function unmount() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, what: string) {
  const end = Date.now() + 2_000;
  while (!done() && Date.now() < end) await wait(10);
  if (!done()) throw new Error(`never: ${what}`);
}

async function press(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    target.click();
  });
}

/** Enter on a focused control, as a browser does it: the key, then the click only a native button gets from it. */
async function enter(target: HTMLElement) {
  await act(async () => {
    target.focus();
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    if (target.tagName === 'BUTTON') target.click();
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  });
}

/** The chat's pane as the window draws it, with the real ThreadMore in its header; the store kept subscribed. */
function Pane({ thread }: { thread: InboxThread }) {
  useCoordinators();
  return (
    <section className="ib-pane" data-thread-id={thread.thread_id}>
      <ThreadMore thread={thread} linkOf={() => ''} phone={false} />
    </section>
  );
}

async function openChatMenu() {
  await press(document.querySelector<HTMLElement>('[data-thread-more]')!);
  await until(() => !!document.querySelector('[data-thread-menu]'), 'the chat\'s "…" menu');
  return document.querySelector<HTMLElement>('[data-thread-menu]')!;
}
const coordinatorItems = (menu: HTMLElement) => [...menu.querySelectorAll('[data-coordinator-item]')].map((el) => el.getAttribute('data-coordinator-item'));

test.skipIf(!hasDom)('the chat\'s "…": Stop coordinator only on a live coordinator\'s chat with the switch on, after Instructions and setup', async () => {
  // Off, with a coordinator in the record: nothing of it.
  given(false, [coordinator(1)]);
  mount(<Pane thread={chat()} />);
  expect(coordinatorItems(await openChatMenu())).toEqual([]);
  unmount();
  // On: the page's item, Switch agent…, then Stop coordinator, as menu items by their words.
  given(true, [coordinator(1)]);
  mount(<Pane thread={chat()} />);
  let menu = await openChatMenu();
  expect(coordinatorItems(menu)).toEqual(['page', 'switch', 'stop']);
  const stop = menu.querySelector<HTMLElement>('[data-coordinator-item="stop"]')!;
  expect(stop.getAttribute('role')).toBe('menuitem');
  expect(stop.textContent).toBe('Stop coordinator');
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  expect(items.indexOf(stop)).toBe(items.indexOf(menu.querySelector('[data-coordinator-item="switch"]')!) + 1);
  unmount();
  // Another thread (not its chat), and the chat of a coordinator that has ended: no Stop.
  given(true, [coordinator(1, 'msg_elsewhere')]);
  mount(<Pane thread={chat()} />);
  menu = await openChatMenu();
  expect(coordinatorItems(menu)).not.toContain('stop');
  unmount();
  given(true, [{ ...coordinator(1), ended_at: new Date().toISOString() }]);
  mount(<Pane thread={chat()} />);
  expect(coordinatorItems(await openChatMenu())).toEqual(['make']);
});

test.skipIf(!hasDom)('"Make this a coordinator" on a thread to a session already running and on an agent\'s own thread; never a routine\'s run, a Swarm copy or a thread with no agent', async () => {
  const one = (id: string, root: Record<string, unknown>, more: Record<string, unknown>[] = []) =>
    ({ thread_id: id, subject: 'Harbor', messages: [{ id, thread_id: id, author: { kind: 'person' }, ...root }, ...more] }) as unknown as InboxThread;
  const agentSaid = (id: string) => ({ id: `${id}_2`, thread_id: id, author: { kind: 'agent', host: 'claude-code', session: 'ses_harbor' } });
  const cases: [InboxThread, string[]][] = [
    // The person wrote to a session already running: no launch, addressed to it.
    [one('msg_running', { started_by_person: true, to: { host: 'claude-code', session: 'ses_harbor' } }), ['make']],
    // An agent started the thread with the person.
    [one('msg_agents', { author: { kind: 'agent', host: 'codex', session: 'ses_fern' } }), ['make']],
    [one('msg_routine', { scheduled_run: { routine: 'rtn_1' } }, [agentSaid('msg_routine')]), []],
    [one('msg_ghost', { ghost_of: 'msg_agents' }, [agentSaid('msg_ghost')]), []],
    // The person's own note, with no agent in it.
    [one('msg_note', { started_by_person: true }), []],
  ];
  for (const [thread, items] of cases) {
    given(true, []);
    mount(<Pane thread={thread} />);
    expect([thread.thread_id, coordinatorItems(await openChatMenu())]).toEqual([thread.thread_id, items]);
    unmount();
  }
});

test.skipIf(!hasDom)('"Make this a coordinator" is not offered for another computer\'s thread, a live coordinator\'s agent\'s other thread, or a thread whose agents were all removed', async () => {
  const { rememberMachine, resetMachineRoutes } = await import('../inboxUrl');
  const agents = (id: string, session: string, root: Record<string, unknown> = {}) =>
    ({ thread_id: id, subject: 'Harbor', messages: [{ id, thread_id: id, author: { kind: 'agent', host: 'codex', session }, ...root }] }) as unknown as InboxThread;
  const items = async (thread: InboxThread, live: InboxCoordinator[] = []) => {
    given(true, live);
    mount(<Pane thread={thread} />);
    const found = coordinatorItems(await openChatMenu());
    unmount();
    return found;
  };
  try {
    // A linked computer's thread: absent; the same thread on this computer: present.
    rememberMachine(['msg_far'], 'ibx_01JZ5Q7M9K2N4P6R8T0V1W3X5Y');
    expect(await items(agents('msg_far', 'ses_far'))).toEqual([]);
    expect(await items(agents('msg_near', 'ses_far'))).toEqual(['make']);
    // Its agent is already a live coordinator's agent: absent; another session's thread: present.
    const led = { ...coordinator(2), chat_agent: { session: 'ses_fern', host: 'codex' } };
    expect(await items(agents('msg_second', 'ses_fern'), [led])).toEqual([]);
    expect(await items(agents('msg_other', 'ses_oak'), [led])).toEqual(['make']);
    // Its only agent removed by the person: no agent in it, as the server reads it.
    const removed = [{ session: 'ses_gone', after: 'msg_rm', at: new Date().toISOString() }];
    expect(await items(agents('msg_rm', 'ses_gone', { removed }))).toEqual([]);
  } finally {
    resetMachineRoutes();
  }
});

test.skipIf(!hasDom)('Stop coordinator from the chat\'s "…" ends it through the page\'s route once; the chat stays, an ordinary thread, focus on its "…"', async () => {
  given(true, [coordinator(1)]);
  window.location.hash = `#thread=${CHAT}`;
  mount(<Pane thread={chat()} />);
  const menu = await openChatMenu();
  await press(menu.querySelector<HTMLElement>('[data-coordinator-item="stop"]')!);
  await until(() => posts.length > 0, 'the end route');
  await wait(30);
  expect(posts).toEqual([`/api/inbox/coordinators/${coordinator(1).id}/end`]);
  expect(readRoute().thread).toBe(CHAT);
  expectFocusOn(document.querySelector('[data-thread-more]'), 'the chat\'s "…", after Stop coordinator');
  // Now an ordinary thread that can be made one again: its menu offers that, and no Stop.
  expect(coordinatorItems(await openChatMenu())).toEqual(['make']);
  expect(posts).toHaveLength(1);
});

async function sidebar(openThreadId: string | null = null) {
  const noop = () => {};
  mount(
    <QueryClientProvider client={new QueryClient()}>
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} openThreadId={openThreadId} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
      </SidebarProvider>
    </QueryClientProvider>,
  );
  // The coordinator's entries come from its lazy chunk: let it arrive.
  await wait(60);
  return host!;
}

/** The entry's names: the chunk draws an entry once the list names it; a coordinator with a name of its own needs none. */
const more = (c: InboxCoordinator) => document.querySelector<HTMLButtonElement>(`[data-coordinator-more="${c.id}"]`);

test.skipIf(!hasDom)('switch off: no "…" on any sidebar entry', async () => {
  given(false, [coordinator(1)]);
  const side = await sidebar();
  expect(side.querySelector('[data-coordinator-more], [data-coordinator-nav]')).toBeNull();
});

test.skipIf(!hasDom)('one coordinator: its entry\'s "…" beside the "+", named for it; by keyboard its menu stops it once; the thread on screen stays and focus goes to New coordinator', async () => {
  const c = coordinator(1);
  given(true, [c]);
  window.location.hash = '#thread=msg_other';
  expect(readRoute().thread).toBe('msg_other');
  const side = await sidebar('msg_other');
  await until(() => more(c) !== null, 'its "…"');
  const entry = side.querySelector<HTMLElement>(`[data-coordinator-nav="${c.id}"]`)!;
  const trigger = more(c)!;
  const plus = side.querySelector<HTMLElement>('[data-coordinator-new="entry"]')!;
  // Beside the entry, never inside it (a press on it would open the chat); after the "+", as a project row's ⋯.
  expect(entry.contains(trigger)).toBe(false);
  expect(trigger.parentElement).toBe(entry.parentElement);
  expect(plus.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(trigger.getAttribute('aria-label')).toBe('Release week options');
  expect(trigger.hasAttribute('title')).toBe(false);

  await enter(trigger);
  await until(() => !!document.querySelector(`[data-coordinator-menu="${c.id}"]`), 'its menu');
  const menu = document.querySelector<HTMLElement>(`[data-coordinator-menu="${c.id}"]`)!;
  // The row reads as a project row with its menu open.
  expect(entry.parentElement!.hasAttribute('data-menu')).toBe(true);
  const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map((i) => i.textContent)).toEqual(['Stop coordinator']);
  await enter(items[0]!);
  await until(() => posts.length > 0, 'the end route');
  await wait(30);
  expect(posts).toEqual([`/api/inbox/coordinators/${c.id}/end`]);
  expect(readRoute().thread).toBe('msg_other');
  expect(side.querySelector('[data-coordinator-nav]')).toBeNull();
  const fresh = side.querySelector<HTMLElement>('button.ib-nav[data-coordinator-new]');
  expect(fresh?.textContent).toBe('New coordinator');
  expectFocusOn(fresh, 'New coordinator, in the stopped entry\'s place');
});

test.skipIf(!hasDom)('two coordinators: a "…" on each entry and the "+" on the heading only; one stopped, the other\'s entry goes under Inbox', async () => {
  const [a, b] = [coordinator(1), coordinator(2)];
  given(true, [a, b]);
  const side = await sidebar();
  await until(() => more(a) !== null && more(b) !== null, 'both "…"');
  expect(side.querySelector('[data-coordinator-new="entry"]')).toBeNull();
  expect(side.querySelectorAll('[data-coordinator-group] [data-coordinator-more]').length).toBe(2);
  await press(more(a)!);
  await until(() => !!document.querySelector(`[data-coordinator-menu="${a.id}"]`), 'its menu');
  await press(document.querySelector<HTMLElement>(`[data-coordinator-menu="${a.id}"] [data-coordinator-stop]`)!);
  await until(() => side.querySelector('[data-coordinator-group]') === null, 'the group gone');
  expect(posts).toEqual([`/api/inbox/coordinators/${a.id}/end`]);
  const left = [...side.querySelectorAll<HTMLElement>('[data-coordinator-nav]')];
  expect(left.map((e) => e.getAttribute('data-coordinator-nav'))).toEqual([b.id]);
  // Under Inbox now, with the "+" and its own "…".
  const navs = [...side.querySelectorAll('.ib-nav')];
  expect(navs.indexOf(left[0]!)).toBe(navs.indexOf(side.querySelector('[data-inbox-nav]')!) + 1);
  expect(more(b)).not.toBeNull();
  expect(side.querySelector('[data-coordinator-new="entry"]')).not.toBeNull();
  expectFocusOn(left[0], 'the entry now in its place');
});

/** Opens this coordinator's sidebar "…" and presses its Stop coordinator, by keyboard as a person would. */
async function stopFromSidebar(c: InboxCoordinator) {
  await enter(more(c)!);
  await until(() => !!document.querySelector(`[data-coordinator-menu="${c.id}"] [data-coordinator-stop]`), 'its menu');
  await enter(document.querySelector<HTMLElement>(`[data-coordinator-menu="${c.id}"] [data-coordinator-stop]`)!);
}
const entryOf = (c: InboxCoordinator) => document.querySelector<HTMLElement>(`[data-coordinator-nav="${c.id}"]`);

test.skipIf(!hasDom)('three coordinators: focus goes to the entry that takes the stopped one\'s place (the next, else the one before)', async () => {
  const three = [coordinator(1), coordinator(2), coordinator(3)];
  // [stopped, where focus goes]: the last goes to the one before it; the middle and the first to the next.
  for (const [stopped, then] of [[2, 1], [1, 2], [0, 1]] as const) {
    given(true, three);
    const side = await sidebar();
    await until(() => three.every((c) => more(c) !== null), 'every "…"');
    const before = posts.length;
    await stopFromSidebar(three[stopped]!);
    await until(() => entryOf(three[stopped]!) === null, 'the stopped entry gone');
    await wait(30);
    expect(posts.slice(before)).toEqual([`/api/inbox/coordinators/${three[stopped]!.id}/end`]);
    expectFocusOn(entryOf(three[then]!), `${three[then]!.name}, after stopping ${three[stopped]!.name}`);
    expect(side.querySelectorAll('[data-coordinator-nav]').length).toBe(2);
    unmount();
    document.body.innerHTML = '';
  }
});

test.skipIf(!hasDom)('focus the person moved while the end was on its way stays where they put it: from the sidebar and from the chat', async () => {
  let release = () => {};
  hold = new Promise<void>((resolve) => (release = resolve));
  const [a, b] = [coordinator(1), coordinator(2)];
  given(true, [a, b]);
  await sidebar();
  await until(() => more(a) !== null, 'its "…"');
  await stopFromSidebar(a);
  await until(() => posts.length > 0, 'the end route');
  const reply = document.body.appendChild(document.createElement('textarea'));
  reply.setAttribute('aria-label', 'Reply');
  reply.focus();
  await act(async () => release());
  await until(() => entryOf(a) === null, 'the stopped entry gone');
  await wait(30);
  expectFocusOn(reply, 'the reply box the person moved to');
  unmount();
  document.body.innerHTML = '';

  hold = new Promise<void>((resolve) => (release = resolve));
  given(true, [coordinator(1)]);
  mount(<Pane thread={chat()} />);
  await press((await openChatMenu()).querySelector<HTMLElement>('[data-coordinator-item="stop"]')!);
  await until(() => posts.length > 1, 'the end route');
  const other = document.body.appendChild(document.createElement('textarea'));
  other.setAttribute('aria-label', 'Reply');
  other.focus();
  await act(async () => release());
  await wait(30);
  expectFocusOn(other, 'the reply box, after Stop coordinator from the chat');
});

test.skipIf(!hasDom)('a second press while its end is on the way sends nothing: two presses, one request', async () => {
  let release = () => {};
  hold = new Promise<void>((resolve) => (release = resolve));
  const [a, b] = [coordinator(1), coordinator(2)];
  given(true, [a, b]);
  await sidebar();
  await until(() => more(a) !== null, 'its "…"');
  await stopFromSidebar(a);
  await until(() => posts.length > 0, 'the end route');
  // Its entry is still drawn while the end is out: open its menu again and press once more.
  await stopFromSidebar(a);
  await wait(30);
  expect(posts).toHaveLength(1);
  await act(async () => release());
  await until(() => entryOf(a) === null, 'the stopped entry gone');
  expect(posts).toEqual([`/api/inbox/coordinators/${a.id}/end`]);
});

test.skipIf(!hasDom)('a refused or failed end (a 409, a request that never reached the Inbox) leaves the entry and its menu as they were, focus on its "…"', async () => {
  for (const how of ['refused', 'failed'] as const) {
    refuse = how;
    const c = coordinator(1);
    given(true, [c, coordinator(2)]);
    const side = await sidebar();
    await until(() => more(c) !== null, 'its "…"');
    const before = posts.length;
    await stopFromSidebar(c);
    await until(() => posts.length > before, 'the end route');
    await wait(30);
    expect(entryOf(c)).not.toBeNull();
    expect(side.querySelectorAll('[data-coordinator-nav]').length).toBe(2);
    expectFocusOn(more(c), `its "…", after a ${how} end`);
    await enter(more(c)!);
    await until(() => !!document.querySelector(`[data-coordinator-menu="${c.id}"]`), 'its menu again');
    const items = [...document.querySelectorAll<HTMLElement>(`[data-coordinator-menu="${c.id}"] [role="menuitem"]`)];
    expect(items.map((i) => i.textContent)).toEqual(['Stop coordinator']);
    unmount();
    document.body.innerHTML = '';
  }
});
