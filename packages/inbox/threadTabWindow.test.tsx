/**
 * A thread in its own tab, as the window runs it (threadTab.ts): the rows' real menu (RowMenu.tsx), the tab's
 * title (tabCount.ts `useTabCount`), and route writes (app/writeRoute.ts) from an own tab and an Inbox tab.
 *
 * What regresses: the menu without "Open in its own tab", or it not opening a tab at the thread-only address
 * (or opening a second tab where the thread's tab is found by name); the title not leading with the open thread's
 * name, or changed with none open; an own tab moved to another thread by an open (a notification, a link) instead
 * of sending it to the Inbox tab or that thread's own tab; an own tab not writing its own thread's places; closing
 * the thread in an own tab not making it an Inbox tab (its mark off the address); an Inbox tab's notification of a
 * thread open in its own tab not going to that tab.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { BesideContext } from './panes/beside';
import { useTabCount } from './tabCount';
import { writeRoute } from './app/writeRoute';
import { endThreadTab, hasOwnTab, INBOX_TAB_NAME, openInOwnTab, resetThreadTabForTests, startThreadTabs, threadTabName, threadTabNow } from './threadTab';
import type { Route } from './app/route';

const hasDom = typeof document !== 'undefined';
const { ThreadRowMenu } = (hasDom ? await import('./components/RowMenu') : {}) as typeof import('./components/RowMenu');

let root: Root | null = null;
let host: HTMLElement | null = null;
let stop: (() => void) | null = null;
const realOpen = hasDom ? window.open : null;
const startTitle = hasDom ? document.title : '';

/** What `window.open` was asked, and the tab it hands back (blank, as a new tab is, unless `found`). */
type Opened = { url: string | undefined; name: string | undefined; tab: { location: { href: string }; focused: boolean; focus: () => void } };
function stubOpen(found: string | null = null): Opened[] {
  const calls: Opened[] = [];
  window.open = ((url?: string | URL, name?: string) => {
    const tab = { location: { href: found ?? 'about:blank' }, focused: false, focus() { tab.focused = true; } };
    calls.push({ url: url === undefined ? undefined : String(url), name, tab });
    return tab as unknown as Window;
  }) as typeof window.open;
  return calls;
}

/** A browser that blocks every popup (`window.open` answers null); the count of tries. */
function blockOpen(): { tries: number } {
  const counted = { tries: 0 };
  window.open = (() => {
    counted.tries += 1;
    return null;
  }) as typeof window.open;
  return counted;
}

function at(address: string) {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(`http://localhost:4321${address}`);
  resetThreadTabForTests();
}

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  stop?.();
  stop = null;
  window.open = realOpen!;
  at('/#');
  document.title = startTitle;
});

function mount(node: ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

const rowOf = (id: string) =>
  ({ thread_id: id, subject: `Thread ${id}`, section: 'new', unread: true, unseen: 1, answered_not_sent: false, resolved_at: null, read_at: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [] } }) as unknown as InboxListRow;

function drawList(beside: boolean) {
  const ids = ['msg_a', 'msg_b'];
  mount(
    <BesideContext.Provider value={beside ? { offers: (id) => id !== 'msg_a', open: () => {} } : null}>
      <ThreadRowMenu className="ib-lbody" rowOf={(id) => (ids.includes(id) ? rowOf(id) : null)} canMarkRead={true} held={true} onAction={() => {}} onTarget={() => {}}>
        {ids.map((id) => (
          <div key={id} className="ib-rw" data-row={id}>
            <button type="button" className="ib-row" data-thread-id={id}>
              Thread {id}
            </button>
          </div>
        ))}
      </ThreadRowMenu>
    </BesideContext.Provider>,
  );
}

async function openMenu(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!;
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 }));
  });
}
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[data-row-menu] [role="menuitem"]')].map((item) => item.textContent?.trim());
const ownTabItem = () => document.querySelector<HTMLElement>('[data-row-menu] [data-row-action="open-own-tab"]');

describe.skipIf(!hasDom)('Open in its own tab', () => {
  beforeEach(() => at('/#thread=msg_a'));

  test('sits beside Open to the side, first in the menu', async () => {
    drawList(true);
    await openMenu('msg_b');
    expect(menuItems().slice(0, 2)).toEqual(['Open to the side', 'Open in its own tab']);
  });

  test('is offered with Open to the side off too', async () => {
    drawList(false);
    await openMenu('msg_b');
    expect(menuItems()[0]).toBe('Open in its own tab');
  });

  test("opens a new tab at the thread-only address, named for the thread, and brings it to the front", async () => {
    const calls = stubOpen();
    drawList(false);
    await openMenu('msg_b');
    await act(async () => ownTabItem()!.click());
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe(threadTabName('msg_b'));
    const address = new URL(calls[0].tab.location.href);
    expect(address.searchParams.get('thread-tab')).toBe('msg_b');
    expect(address.hash).toBe('#thread=msg_b');
    expect(calls[0].tab.focused).toBe(true);
  });

  test('the thread already in its own tab: that tab comes to the front as it is', async () => {
    const shown = `${window.location.origin}/?thread-tab=msg_b#thread=msg_b&file=att_1`;
    const calls = stubOpen(shown);
    drawList(false);
    await openMenu('msg_b');
    await act(async () => ownTabItem()!.click());
    expect(calls[0].tab.location.href).toBe(shown);
    expect(calls[0].tab.focused).toBe(true);
  });
});

describe.skipIf(!hasDom)("the tab's title", () => {
  function Title({ count, name }: { count: number; name: string | null }) {
    useTabCount(count, null, null, name);
    return null;
  }

  test("with no thread open it is the page's, count and all; with one, the thread's name leads", () => {
    document.title = 'Plannotator Inbox';
    mount(<Title count={0} name={null} />);
    expect(document.title).toBe('Plannotator Inbox');
    act(() => root!.render(<Title count={3} name={null} />));
    expect(document.title).toBe('(3) Plannotator Inbox');
    act(() => root!.render(<Title count={3} name="Retry jitter for fern-api" />));
    expect(document.title).toBe('(3) Retry jitter for fern-api · Plannotator Inbox');
    act(() => root!.render(<Title count={0} name="Retry jitter for fern-api" />));
    expect(document.title).toBe('Retry jitter for fern-api · Plannotator Inbox');
    act(() => root!.render(<Title count={0} name={null} />));
    expect(document.title).toBe('Plannotator Inbox');
  });
});

describe.skipIf(!hasDom)('opens from a thread in its own tab', () => {
  const thread = (id: string, more: Partial<Route> = {}) => ({ page: 'inbox', project: null, thread: id, ...more }) as Route;

  test('another thread goes to the Inbox tab; this tab stays on its thread', () => {
    at('/?thread-tab=msg_a#thread=msg_a');
    expect(threadTabNow()).toBe('msg_a');
    const calls = stubOpen();
    writeRoute(thread('msg_b'));
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe(INBOX_TAB_NAME);
    expect(new URL(calls[0].url!).hash).toBe('#thread=msg_b');
    expect(window.location.hash).toBe('#thread=msg_a');
    expect(threadTabNow()).toBe('msg_a');
  });

  test("its own thread's places are written here", () => {
    at('/?thread-tab=msg_a#thread=msg_a');
    const calls = stubOpen();
    writeRoute(thread('msg_a', { msg: 'msg_a2' }));
    expect(calls).toHaveLength(0);
    expect(window.location.hash).toBe('#thread=msg_a&msg=msg_a2');
    expect(new URLSearchParams(window.location.search).get('thread-tab')).toBe('msg_a');
  });

  test('closing the thread is the way back to the full Inbox: the tab becomes an Inbox tab', () => {
    at('/?thread-tab=msg_a#thread=msg_a');
    const calls = stubOpen();
    writeRoute({ page: 'inbox', project: null, thread: null } as Route);
    expect(calls).toHaveLength(0);
    expect(threadTabNow()).toBeNull();
    expect(window.location.search).toBe('');
    expect(window.name).toBe(INBOX_TAB_NAME);
    // From now on it writes every route itself.
    writeRoute(thread('msg_b'));
    expect(calls).toHaveLength(0);
    expect(window.location.hash).toBe('#thread=msg_b');
  });

  test('an Inbox tab writes another thread itself, as today', () => {
    at('/#thread=msg_a');
    const calls = stubOpen();
    writeRoute(thread('msg_b'));
    expect(calls).toHaveLength(0);
    expect(window.location.hash).toBe('#thread=msg_b');
  });
});

describe.skipIf(!hasDom || typeof BroadcastChannel === 'undefined')('a thread with its own tab open elsewhere', () => {
  test("from an Inbox tab, a notification's open goes to that tab; a thread without one, or once it ends, opens here", async () => {
    at('/#');
    stop = startThreadTabs();
    // Another tab: msg_b's own tab says it is here.
    const other = new BroadcastChannel('plannotator-inbox-thread-tabs');
    other.postMessage({ kind: 'here', tab: 'tab-b', thread: 'msg_b' });
    const deadline = Date.now() + 2000;
    let calls = stubOpen(`${window.location.origin}/?thread-tab=msg_b#thread=msg_b`);
    while (!openInOwnTab('msg_b') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 20));
    expect(calls.at(-1)?.name).toBe(threadTabName('msg_b'));
    expect(calls.at(-1)?.tab.focused).toBe(true);
    // A thread with no own tab opens here, as today.
    calls = stubOpen();
    expect(openInOwnTab('msg_c')).toBe(false);
    expect(calls).toHaveLength(0);
    // The tab ends: an open is here again.
    other.postMessage({ kind: 'gone', tab: 'tab-b' });
    const gone = Date.now() + 2000;
    while (openInOwnTab('msg_b') && Date.now() < gone) await new Promise((done) => setTimeout(done, 20));
    expect(openInOwnTab('msg_b')).toBe(false);
    other.close();
    endThreadTab();
  });

  test("an open arriving in another thread's own tab goes to that thread's tab, and this tab stays on its thread", async () => {
    at('/?thread-tab=msg_a#thread=msg_a');
    stop = startThreadTabs();
    const other = new BroadcastChannel('plannotator-inbox-thread-tabs');
    other.postMessage({ kind: 'here', tab: 'tab-b', thread: 'msg_b' });
    const deadline = Date.now() + 2000;
    while (!hasOwnTab('msg_b') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 20));
    const calls = stubOpen(`${window.location.origin}/?thread-tab=msg_b#thread=msg_b`);
    // A notification's open, and a link in a message.
    expect(openInOwnTab('msg_b')).toBe(true);
    writeRoute({ page: 'inbox', project: null, thread: 'msg_b' } as Route);
    expect(calls.map((call) => call.name)).toEqual([threadTabName('msg_b'), threadTabName('msg_b')]);
    expect(calls.every((call) => call.tab.focused)).toBe(true);
    expect(window.location.hash).toBe('#thread=msg_a');
    expect(threadTabNow()).toBe('msg_a');
    other.close();
  });

  test('a blocked popup is not lost: the thread shows in this tab, which becomes an Inbox tab', async () => {
    at('/?thread-tab=msg_a#thread=msg_a');
    stop = startThreadTabs();
    const other = new BroadcastChannel('plannotator-inbox-thread-tabs');
    other.postMessage({ kind: 'here', tab: 'tab-b', thread: 'msg_b' });
    const deadline = Date.now() + 2000;
    while (!hasOwnTab('msg_b') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 20));
    const calls = blockOpen();
    // The notification's open is not taken: the caller opens it here.
    expect(openInOwnTab('msg_b')).toBe(false);
    writeRoute({ page: 'inbox', project: null, thread: 'msg_b' } as Route);
    expect(calls.tries).toBeGreaterThan(0);
    expect(window.location.hash).toBe('#thread=msg_b');
    expect(threadTabNow()).toBeNull();
    expect(window.location.search).toBe('');
    other.close();
  });
});

describe.skipIf(!hasDom)('a blocked popup', () => {
  test('an open of another thread from an own tab, with no tab of its own: shows here', () => {
    at('/?thread-tab=msg_a#thread=msg_a');
    const calls = blockOpen();
    writeRoute({ page: 'inbox', project: null, thread: 'msg_b' } as Route);
    expect(calls.tries).toBe(1);
    expect(window.location.hash).toBe('#thread=msg_b');
    expect(threadTabNow()).toBeNull();
  });

  test('"Open in its own tab" opens the thread in this tab instead', async () => {
    at('/#thread=msg_a');
    const calls = blockOpen();
    drawList(false);
    await openMenu('msg_b');
    await act(async () => ownTabItem()!.click());
    expect(calls.tries).toBe(1);
    expect(new URLSearchParams(window.location.hash.slice(1)).get('thread')).toBe('msg_b');
  });
});
