/**
 * Stop coordinator from the chat's "…" menu and from its sidebar entry's "…" (coordinator/stopCoordinator.ts,
 * CoordinatorMenuItem.tsx, CoordinatorNavMore.tsx), on the real ThreadMore and the real Sidebar, the coordinators route
 * behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: either item showing while the switch is off, on an ordinary thread or on an ended coordinator's
 * chat; a stop that goes another way than the page's (`POST …/coordinators/:id/end`), or twice; focus dropped on
 * <body> after it; a stop from the sidebar that navigates away from the thread on screen; the sidebar's "…" drawn inside
 * the entry (its press would open the chat), without its row's name, not reachable by keyboard, or pushing out the "+";
 * the group not redrawn after one of two stops; the one entry's name re-truncating when both its "+" and "…" show.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
const chat = (id = CHAT) => ({ thread_id: id, subject: 'Release week', messages: [{ id, thread_id: id, started_by_person: true, launch: { agent: 'claude-code' } }] }) as unknown as InboxThread;

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
/** Every POST that reached a coordinators route. */
let posts: string[] = [];
let records: InboxCoordinator[] = [];

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  posts = [];
  window.location.hash = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    const end = /^\/api\/inbox\/coordinators\/([^/]+)\/end$/.exec(url.pathname);
    if (end && init?.method === 'POST') {
      posts.push(url.pathname);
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
  // On: the page's item, then Stop coordinator, as menu items by their words.
  given(true, [coordinator(1)]);
  mount(<Pane thread={chat()} />);
  let menu = await openChatMenu();
  expect(coordinatorItems(menu)).toEqual(['page', 'stop']);
  const stop = menu.querySelector<HTMLElement>('[data-coordinator-item="stop"]')!;
  expect(stop.getAttribute('role')).toBe('menuitem');
  expect(stop.textContent).toBe('Stop coordinator');
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  expect(items.indexOf(stop)).toBe(items.indexOf(menu.querySelector('[data-coordinator-item="page"]')!) + 1);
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

/** Reads a px length (`25px`) from a declaration in the coordinator's stylesheet, by its selector. */
function declared(css: string, selector: string, property: string): number | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*\\{[^}]*?${property}:\\s*(-?\\d+)px`).exec(css);
  return m ? Number(m[1]) : null;
}

test('the one entry with both "+" and "…": its name keeps clear of the second place, and the count gives way keeping its width', () => {
  const css = readFileSync(join(import.meta.dir, 'coordinator.css'), 'utf8');
  const hover = css.slice(css.indexOf('@media (hover: hover) and (min-width: 768px)'));
  const plusAt = declared(css, '.pn-inbox .ib-co-navrow[data-plus] .ib-pplus.ib-co-plus', 'right')!;
  const moreAt = /\.pn-inbox \.ib-pplus\.ib-co-plus, \.pn-inbox \.ib-pmore\.ib-co-more \{ right: (\d+)px/.exec(css)?.[1];
  const reserve = declared(hover, '.ib-co-navrow[data-plus] .ib-co-navname', 'margin-right');
  // The "+" sits one place before the "…": the name keeps that place clear at rest too, so it never re-truncates.
  expect(reserve).toBe(plusAt - Number(moreAt));
  // The count (and, with both, the warning) hide for the eye only and keep their width: opacity, never out of flow.
  const hides = /([^{}]*\.ib-co-navn[^{}]*)\{([^}]*)\}/.exec(hover.slice(hover.indexOf(':is(:hover')))!;
  expect(hides[1]).toContain('.ib-co-navdown');
  expect(hides[2].trim()).toBe('opacity: 0;');
  expect(css).not.toMatch(/\.ib-co-navn[^{]*\{[^}]*(display:\s*none|position:\s*absolute)/);
});
