/**
 * A list row's hover actions (components/RowHoverActs.tsx, drawn by rowParts.tsx `RowWithAction`): Done, Snooze
 * and the row's own action (Mark read, Mark unread, Send now, Unarchive), as plain icon buttons.
 *
 * Proved on the real list with rows a real store gives: the buttons exist only while a mouse
 * is on the row or focus is in it (a long list holds none), a touch or a phone's row never draws them, picking rows
 * draws none, each button does what the row menu's item does (Done is the menu's write; the clock opens the menu at
 * its Snooze times and snoozes nothing until a time is picked), and a Tab from the row reaches its own action alone.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { inboxListSections } from '../shared/inbox/list';
import { InboxStore } from '../shared/inbox/store';
import { expectFocusOn } from '../../tests/helpers/focus';
import { hover, settle, tooltipOf, unhover } from './testing/tooltip';
import type { RowMenuAction } from './rowMenu';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { RowWithAction } = (hasDom ? await import('./components/rowParts') : {}) as typeof import('./components/rowParts');

const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const ACTION_BUTTONS = '[data-row-done], [data-row-snooze], [data-row-mark-read], [data-row-mark-unread], [data-row-send-now], [data-row-unarchive]';

const dirs: string[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (hasDom) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A store with a question waiting (bold, Mark read), a plain update the person read (Mark unread), and `more` updates. */
function seed(more = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-inbox-row-hover-acts-'));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'harbor', root: '/work/harbor' });
  const send = (session: string, body: string, extra: Record<string, unknown> = {}) => store.sendMessage({ project_id: project.id, author: { ...AGENT, session }, body, ...extra }).message;
  const asked = send('ses_q', ':::question\nUse the spring tide table?\n- [ ] Yes\n- [ ] No\n:::');
  const read = send('ses_r', 'The pilot boat roster is in the docs.');
  store.markSeen(read.id);
  for (let i = 0; i < more; i++) send(`ses_${i}`, `Nightly check ${i}: all routes answered.`);
  return { store, send, ids: { asked: asked.id, read: read.id } };
}

interface Calls {
  read: string[];
  unread: string[];
  sendNow: string[];
  menu: Array<[string, RowMenuAction]>;
  snoozed: Array<[string, string]>;
}

function mount(node: ReactNode): HTMLElement {
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(node));
  return host;
}

function drawList(sections: InboxListSection[], opts: { phone?: boolean; selected?: string; tinted?: string; own?: boolean } = {}): { el: HTMLElement; calls: Calls } {
  const own = opts.own ?? true;
  const calls: Calls = { read: [], unread: [], sendNow: [], menu: [], snoozed: [] };
  const el = mount(
    <SidebarProvider>
      <InboxList
        title="Inbox"
        path={null}
        sections={sections}
        filtered={false}
        narrow={false}
        phone={opts.phone}
        selectedThreadId={opts.selected ?? null}
        tagColours={opts.tinted ? { show: true, tintOf: (row) => (row.thread_id === opts.tinted ? { colour: 'green', name: 'release', also: [] } : null) } : undefined}
        notice={null}
        onShowNew={() => {}}
        onOpen={() => {}}
        onMarkRead={own ? (row) => calls.read.push(row.thread_id) : undefined}
        onMarkUnread={own ? (row) => calls.unread.push(row.thread_id) : undefined}
        onSendNow={own ? (row) => calls.sendNow.push(row.thread_id) : undefined}
        onRowAction={(row, action) => calls.menu.push([row.thread_id, action])}
        onSnooze={(row, until) => calls.snoozed.push([row.thread_id, until])}
      />
    </SidebarProvider>,
  );
  // Quiet (the read row's group) opens, as the person opens it.
  const quiet = el.querySelector<HTMLElement>('.ib-group[data-section-id="quiet"] > button.ib-band');
  if (quiet && quiet.getAttribute('aria-expanded') !== 'true') act(() => quiet.click());
  return { el, calls };
}

const wrapper = (el: HTMLElement, id: string) => el.querySelector<HTMLElement>(`.ib-lbody [data-row="${id}"]`)!;
const rowButton = (el: HTMLElement, id: string) => wrapper(el, id).querySelector<HTMLElement>('[data-thread-id]')!;
/** The names of the action buttons the row holds now, in order. */
const names = (el: HTMLElement, id: string) => [...wrapper(el, id).querySelectorAll<HTMLElement>(ACTION_BUTTONS)].map((b) => b.getAttribute('aria-label')!.replace(/:.*$/, ''));
const button = (el: HTMLElement, id: string, data: string) => wrapper(el, id).querySelector<HTMLButtonElement>(`[${data}]`);

describe.if(hasDom)("a list row's hover actions", () => {
  // Seeding and drawing 1,000 rows takes about 1 s, and past 5 s on a slow or busy machine: its own time, so it never times out into the tests after it.
  test('a list of 1,000 rows holds no action button until one row is pointed at, then only that row has them', async () => {
    const { store } = seed(998);
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    const rows = el.querySelectorAll('.ib-lbody .ib-rw[data-row]');
    expect(rows.length).toBeGreaterThan(50);
    expect(el.querySelectorAll(ACTION_BUTTONS).length).toBe(0);
    const first = rows[0] as HTMLElement;
    hover(first.querySelector('[data-thread-id]')!);
    expect(el.querySelectorAll(ACTION_BUTTONS).length).toBe(first.querySelectorAll(ACTION_BUTTONS).length);
    expect(first.querySelectorAll(ACTION_BUTTONS).length).toBeGreaterThan(0);
    // The list scrolled under a pointer at rest and the first row never heard it leave: the next row it enters takes
    // the actions, and the first lets them go.
    const second = rows[1] as HTMLElement;
    act(() => {
      second.querySelector('[data-thread-id]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: 10, clientY: 60 }));
    });
    expect(first.querySelectorAll(ACTION_BUTTONS).length).toBe(0);
    expect(el.querySelectorAll(ACTION_BUTTONS).length).toBe(second.querySelectorAll(ACTION_BUTTONS).length);
    expect(second.querySelectorAll(ACTION_BUTTONS).length).toBeGreaterThan(0);
  }, 30_000);

  test('a mouse on the row draws Done, Snooze and its own action; leaving takes them away; a touch draws nothing', () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    expect(names(el, ids.asked)).toEqual([]);
    hover(rowButton(el, ids.asked));
    expect(names(el, ids.asked)).toEqual(['Done', 'Snooze', 'Mark read']);
    unhover(wrapper(el, ids.asked));
    expect(names(el, ids.asked)).toEqual([]);
    hover(rowButton(el, ids.read));
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze', 'Mark unread']);
    unhover(wrapper(el, ids.read));
    // A scroll under a pointer at rest: the row moves away with only the mouse's boundary events.
    hover(rowButton(el, ids.read));
    act(() => {
      rowButton(el, ids.read).dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 400, clientY: 400 }));
    });
    expect(names(el, ids.read)).toEqual([]);
    // A finger's first tap is a hover on iPadOS: nothing may appear under it.
    act(() => {
      rowButton(el, ids.asked).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch', clientX: 10, clientY: 10 }));
    });
    expect(names(el, ids.asked)).toEqual([]);
  });

  test("each button does what the row menu's item does; the clock opens the Snooze times and snoozes nothing by itself", async () => {
    const { store, ids } = seed();
    const { el, calls } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    hover(rowButton(el, ids.asked));
    act(() => button(el, ids.asked, 'data-row-mark-read')!.click());
    expect(calls.read).toEqual([ids.asked]);
    act(() => button(el, ids.asked, 'data-row-done')!.click());
    expect(calls.menu).toEqual([[ids.asked, 'done']]);
    // A double click's second press, on the action the row then offers there, never takes the first one back.
    act(() => button(el, ids.asked, 'data-row-done')!.click());
    expect(calls.menu).toEqual([[ids.asked, 'done']]);
    hover(rowButton(el, ids.read));
    act(() => button(el, ids.read, 'data-row-mark-unread')!.click());
    expect(calls.unread).toEqual([ids.read]);
    act(() => button(el, ids.read, 'data-row-snooze')!.click());
    await settle(50);
    const menu = document.querySelector<HTMLElement>(`[data-row-menu="${ids.read}"]`);
    expect(menu).not.toBeNull();
    const choices = [...menu!.querySelectorAll<HTMLElement>('[data-snooze-choice]')];
    expect(choices.length).toBeGreaterThan(0);
    expect(calls.snoozed).toEqual([]);
    act(() => choices[0]!.click());
    expect(calls.snoozed.map(([id]) => id)).toEqual([ids.read]);
    expect(calls.menu).toEqual([[ids.asked, 'done']]);
  });

  test("the buttons' tooltips name no key: E, Shift+E and H act on the keyboard's row or the open thread, not the pointed one", async () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })), { selected: ids.read });
    hover(rowButton(el, ids.asked));
    const tips: Array<string | null> = [];
    for (const data of ['data-row-done', 'data-row-snooze', 'data-row-mark-read']) tips.push(await tooltipOf(button(el, ids.asked, data)!));
    expect(tips).toEqual(['Done', 'Snooze…', 'Mark read / quiet: out of the top until Claude Code writes again']);
    expect(document.querySelectorAll('[data-side] kbd').length).toBe(0);
  });

  test("the clock's menu holds the buttons while the pointer goes to it, and they go when it closes", async () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    hover(rowButton(el, ids.read));
    act(() => button(el, ids.read, 'data-row-snooze')!.click());
    await settle(50);
    expect(document.querySelector(`[data-row-menu="${ids.read}"]`)).not.toBeNull();
    // The pointer leaves the row for the menu (twice: the pointer's and the mouse's boundary events).
    unhover(wrapper(el, ids.read));
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze', 'Mark unread']);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle(50);
    expect(document.querySelector(`[data-row-menu="${ids.read}"]`)).toBeNull();
    // Focus went back to the row (the menu's close): blur it, as a click elsewhere would.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(names(el, ids.read)).toEqual([]);
  });

  test("a Tab from the focused row reaches only its own action: one extra Tab stop, as the row's one pill was", () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    const row = rowButton(el, ids.read);
    act(() => row.focus());
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze', 'Mark unread']);
    // The row's Tab stops: the row and its own action. Done and Snooze are the pointer's.
    const stops = [...wrapper(el, ids.read).querySelectorAll<HTMLElement>('button, [tabindex]')].filter((b) => b.tabIndex >= 0);
    expect(stops).toEqual([row, button(el, ids.read, 'data-row-mark-unread')!]);
    act(() => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expectFocusOn(button(el, ids.read, 'data-row-mark-unread'), 'the Mark unread button');
    expect(wrapper(el, ids.read).hasAttribute('data-action-focus')).toBe(true);
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze', 'Mark unread']);
    // Focus leaves the row: they go.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(wrapper(el, ids.read).hasAttribute('data-action-focus')).toBe(false);
    expect(names(el, ids.read)).toEqual([]);
  });

  test('a row with no action of its own keeps the one Tab stop: Tab is the browser\'s, never Done', () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })), { own: false });
    const row = rowButton(el, ids.read);
    act(() => row.focus());
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze']);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      row.dispatchEvent(tab);
    });
    expect(tab.defaultPrevented).toBe(false);
    expectFocusOn(row, 'the row');
  });

  test('Done by its button beside an open thread: the row leaves and focus goes to the row in its slot, not the page', () => {
    const { store, ids } = seed(3);
    const rows = store.listRows({ inbox: "all" });
    const { el, calls } = drawList(inboxListSections(rows), { selected: ids.asked });
    const order = [...el.querySelectorAll<HTMLElement>('.ib-lbody .ib-rw[data-row]')].map((w) => w.dataset.row!);
    const at = order.findIndex((id, i) => id !== ids.asked && i + 1 < order.length);
    const target = order[at]!;
    hover(rowButton(el, target));
    // A click focuses the button it presses (Chromium), and the button leaves with the row.
    const done = button(el, target, 'data-row-done')!;
    act(() => done.focus());
    expectFocusOn(done, 'the Done button');
    act(() => done.click());
    expect(calls.menu).toEqual([[target, 'done']]);
    // The row leaves the list at once (archiveLeave.ts), the thread beside it still open.
    drawList(inboxListSections(rows.filter((row) => row.thread_id !== target)), { selected: ids.asked });
    expect(wrapper(el, target)).toBeNull();
    expectFocusOn(rowButton(el, order[at + 1]!), 'the row now in its slot');
  });

  test("a tap's focus draws no actions (its hover sticks on a touch screen that hovers); a key after it does", () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    const row = rowButton(el, ids.read);
    act(() => {
      row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 10, clientY: 10 }));
      row.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: 10, clientY: 10 }));
    });
    act(() => row.focus());
    expect(names(el, ids.read)).toEqual([]);
    act(() => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true, cancelable: true }));
    });
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze', 'Mark unread']);
    // Focus a mouse press gives still draws them.
    act(() => row.blur());
    act(() => {
      row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', clientX: 10, clientY: 10 }));
    });
    act(() => row.focus());
    expect(names(el, ids.read)).toEqual(['Done', 'Snooze', 'Mark unread']);
  });

  test("on a tag-coloured row the buttons' ground carries the row's tint, so it is the row's own fill", () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })), { tinted: ids.read });
    hover(rowButton(el, ids.read));
    expect(rowButton(el, ids.read).getAttribute('data-tint')).toBe('green');
    expect(wrapper(el, ids.read).querySelector('.ib-racts')!.getAttribute('data-tint')).toBe('green');
    unhover(wrapper(el, ids.read));
    hover(rowButton(el, ids.asked));
    expect(wrapper(el, ids.asked).querySelector('.ib-racts')!.hasAttribute('data-tint')).toBe(false);
  });

  test("a phone's rows draw no hover actions", () => {
    const { store, ids } = seed();
    const { el } = drawList(inboxListSections(store.listRows({ inbox: "all" })), { phone: true });
    const phoneRow = el.querySelector<HTMLElement>(`[data-thread-id="${ids.asked}"]`)!;
    hover(phoneRow);
    act(() => phoneRow.focus());
    expect(el.querySelectorAll(ACTION_BUTTONS).length).toBe(0);
  });

  test('Send now keeps its place on a reply waiting for a busy agent that can take it now: an icon, its words in its name', () => {
    const { store, send } = seed();
    const asked = send('ses_busy', 'Shipped. Anything else?', { wakes: true });
    store.sendReply(asked.id, { words: 'Bump the version too.', idempotency_key: 'k1' });
    // The server's clock of the wait (inbox.ts): the reply has waited a minute on the agent's turn.
    const since = new Date(Date.now() - 60_000).toISOString();
    store.setDeliveryPresence({ connection: (s) => (s === 'ses_busy' ? { busy: true, send_now: true } : null), askerLive: () => true, waitOf: () => ({ since, autoSince: null }) });
    const { el, calls } = drawList(inboxListSections(store.listRows({ inbox: "all" })));
    hover(rowButton(el, asked.thread_id));
    expect(names(el, asked.thread_id)).toEqual(['Done', 'Snooze', 'Send now']);
    const sendNow = button(el, asked.thread_id, 'data-row-send-now')!;
    expect(sendNow.textContent?.trim()).toBe('');
    act(() => sendNow.click());
    expect(calls.sendNow).toEqual([asked.thread_id]);
  });

  test('an archived row offers Unarchive alone, and picking rows draws nothing', () => {
    const { store, ids } = seed();
    store.resolveThread(ids.read, true, 'person');
    const archived = store.listRow(ids.read)! as InboxListRow;
    const unarchived: string[] = [];
    const draw = (picking: boolean) =>
      mount(
        <RowWithAction row={archived} drawn="archived" menu={false} picking={picking} onUnarchive={(row) => unarchived.push(row.thread_id)}>
          <button type="button" data-thread-id={archived.thread_id}>
            row
          </button>
        </RowWithAction>,
      );
    let el = draw(false);
    hover(el.querySelector('[data-thread-id]')!);
    expect([...el.querySelectorAll<HTMLElement>(ACTION_BUTTONS)].map((b) => b.getAttribute('aria-label')!.replace(/:.*$/, ''))).toEqual(['Unarchive']);
    act(() => el.querySelector<HTMLButtonElement>('[data-row-unarchive]')!.click());
    expect(unarchived).toEqual([ids.read]);
    act(() => root?.unmount());
    host?.remove();
    host = null;
    el = draw(true);
    hover(el.querySelector('[data-thread-id]')!);
    act(() => el.querySelector<HTMLElement>('[data-thread-id]')!.focus());
    expect(el.querySelectorAll(ACTION_BUTTONS).length).toBe(0);
  });
});
