/**
 * Hiding the thread's message rail and its one-time tip (thread/tickRailPref.ts, thread/tickRailTip.ts,
 * parts/TickRailMenu.tsx), as the thread pane draws them with the window's host standing in for App: the choice kept
 * across a reload and from another window's save; the rail's right-click Hide with its toast and Undo; the thread's ⋯
 * Show bringing it back; the tip once, each button doing what it says, and no tip on a thread with no rail.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { SettingsModel } from './api';
import type { InboxToastModel } from './components/Toast';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const pref = (hasDom ? await import('./thread/tickRailPref') : {}) as typeof import('./thread/tickRailPref');
const tip = (hasDom ? await import('./thread/tickRailTip') : {}) as typeof import('./thread/tickRailTip');
const reveal = (hasDom ? await import('./reveal') : {}) as typeof import('./reveal');
const { withCapabilities } = (hasDom ? await import('./capabilities') : {}) as typeof import('./capabilities');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-28T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const PERSON: InboxAuthor = { kind: 'person' };

function message(threadId: string, id: string, author: InboxAuthor, seq: number, body: string): InboxMessageWire {
  return {
    id, project_id: PROJECT.id, thread_id: threadId, reply_to: id === threadId ? null : threadId, author, subject: id === threadId ? 'Rotate the edge TLS cert' : null, body,
    created_at: `2026-11-28T09:${String(seq).padStart(2, '0')}:00.000Z`, resolved_at: null, idempotency_key: null, seq,
    ...(author.kind === 'person' ? { sent_annotations: 0 } : {}), ...(seq === 1 ? { person_seen_seq: 9, agent_checked_seq: 9 } : {}),
  };
}

/** Three of the person's messages: a rail of three ticks. */
function railed(threadId = 'msg_R1'): InboxThread {
  const messages = [
    message(threadId, threadId, AGENT, 1, 'Starting on the edge TLS cert for harbor.'),
    message(threadId, `${threadId}_p1`, PERSON, 2, 'Go ahead. It has to be live by Saturday noon.'),
    message(threadId, `${threadId}_a1`, AGENT, 3, 'Issued a staging cert.'),
    message(threadId, `${threadId}_p2`, PERSON, 4, 'Charlie Dunn owns the DNS side.'),
    message(threadId, `${threadId}_a2`, AGENT, 5, 'Noted.'),
    message(threadId, `${threadId}_p3`, PERSON, 6, 'Ship it on Friday.'),
  ];
  return { thread_id: threadId, project: PROJECT, subject: 'Rotate the edge TLS cert', thread_name: null, resolved_at: null, messages };
}
/** One message of the person's: no rail. */
function bare(): InboxThread {
  const messages = [message('msg_B1', 'msg_B1', AGENT, 1, 'Starting on the ledger import.'), message('msg_B1', 'msg_B1_p1', PERSON, 2, 'Thanks.')];
  return { thread_id: 'msg_B1', project: PROJECT, subject: 'Ledger import', thread_name: null, resolved_at: null, messages };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
const restore: (() => void)[] = [];
let posts: { path: string; body: Record<string, unknown> }[] = [];
let toasts: Omit<InboxToastModel, 'id'>[] = [];
/** What the Inbox answers a claim of the tip. */
let claimShows = true;
/** While set, the Inbox's answer to a claim waits for it (a claim in flight). */
let claimGate: Promise<void> | null = null;
/** The thread's scroller height: a very short pane merges the rail to one tick, which draws nothing. */
let bodyHeight = 600;
let setSettings: ((next: SettingsModel | null) => void) | null = null;
/** The page as the person has it: hidden (another tab) or not in front (another app's window). */
let pageHidden = false;
let pageFocused = true;
/** What the window's polite region said. */
let said: string[] = [];

function stub<T extends object>(target: T, key: string, descriptor: PropertyDescriptor) {
  const saved = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (saved ? Object.defineProperty(target, key, saved) : delete (target as Record<string, unknown>)[key]));
}

const savedTimes = hasDom ? { ...tip.TICK_RAIL_TIP_TIMES } : null;

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  toasts = [];
  claimShows = true;
  claimGate = null;
  bodyHeight = 600;
  localStorage.removeItem(pref.TICK_RAIL_HIDDEN_KEY);
  sessionStorage.removeItem(tip.TICK_RAIL_TIP_KEY);
  pref.resetTickRailForTests();
  tip.resetTickRailTipForTests();
  reveal.resetOneTimeDialogShownForTests();
  Object.assign(tip.TICK_RAIL_TIP_TIMES, { settleMs: 30, recheckMs: 10, seenMs: 60, leaveMs: 10, againMs: 0 });
  said = [];
  pageHidden = false;
  pageFocused = true;
  stub(document, 'visibilityState', { get: () => (pageHidden ? 'hidden' : 'visible') });
  stub(document, 'hasFocus', { value: () => pageFocused });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posts.push({ path, body });
      if (path.endsWith('/api/inbox/reveal')) {
        if (claimGate) await claimGate;
        return Response.json({ show: claimShows, reveal: { next: null } });
      }
      if (path.endsWith('/api/inbox/settings')) return Response.json(body);
      return Response.json({ questions: [] });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ home: null, project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
  const isBody = (el: Element) => el.classList.contains('ib-pbody');
  const proto = HTMLElement.prototype;
  const clientHeight = Object.getOwnPropertyDescriptor(proto, 'clientHeight') ?? Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
  stub(proto, 'clientHeight', { get(this: HTMLElement) { return isBody(this) ? bodyHeight : (clientHeight?.get?.call(this) ?? 0); } });
  stub(proto, 'offsetParent', { get(this: HTMLElement) { return this.parentElement; } });
  stub(proto, 'clientWidth', { get(this: HTMLElement) { return this.classList.contains('ib-pane') || isBody(this) ? 1000 : 0; } });
  stub(proto, 'offsetWidth', { get(this: HTMLElement) { return this.classList.contains('ib-pane') || isBody(this) ? 1000 : 0; } });
  const style = document.createElement('style');
  style.textContent = '.ib-pbody { padding-right: 30px; }';
  document.head.appendChild(style);
  restore.push(() => style.remove());
  stub(globalThis, 'IntersectionObserver', {
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    },
  });
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setSettings = null;
  globalThis.fetch = savedFetch;
  Object.assign(tip.TICK_RAIL_TIP_TIMES, savedTimes);
  localStorage.removeItem(pref.TICK_RAIL_HIDDEN_KEY);
  pref.resetTickRailForTests();
  for (const undo of restore.splice(0).reverse()) undo();
});

const wait = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, what: string) {
  const end = Date.now() + 2_000;
  while (!done() && Date.now() < end) await wait(10);
  if (!done()) throw new Error(`never: ${what}`);
}

const settingsWith = (on: boolean | null, tipDue = false) => ({ ...(on === null ? {} : { thread_ticks: { on } }), reveal: { next: null, ticks_tip: tipDue } }) as unknown as SettingsModel;

/** The window as App draws it for the rail: the host with the settings App holds, and one thread pane. */
function Window({ thread, initial, offered }: { thread: InboxThread; initial: SettingsModel | null; offered: boolean }) {
  const [settings, set] = useState<SettingsModel | null>(initial);
  setSettings = set;
  pref.useTickRailHost(settings, offered && settings?.reveal?.ticks_tip === true, (t) => void toasts.push(t), (words) => void said.push(words));
  return (
    <div className="pn-inbox">
      <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
    </div>
  );
}

async function render(thread: InboxThread, initial: SettingsModel | null, offered = false) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Window key={thread.thread_id} thread={thread} initial={initial} offered={offered} />));
  await wait();
  await wait();
  return host;
}

const rail = () => document.querySelector<HTMLElement>('[data-thread-ticks]');
const settingsPosts = () => posts.filter((p) => p.path.endsWith('/api/inbox/settings')).map((p) => p.body);
/** The tip's claims (not its "seen"). */
const claims = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.step !== 'seen').map((p) => p.body.id);
/** The page saying the tip was seen. */
const seens = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.step === 'seen').map((p) => p.body.key);
const tipUp = () => !!document.querySelector('[data-thread-ticks-tip]');
/** A reload of the same tab: the page's modules start again, the tab's sessionStorage stays. */
async function reload(thread: InboxThread) {
  act(() => root!.unmount());
  root = createRoot(host!);
  pref.resetTickRailForTests();
  tip.resetTickRailTipForTests();
  reveal.resetOneTimeDialogShownForTests();
  await render(thread, settingsWith(true, true), true);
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

async function openMore() {
  await press(document.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!);
  await until(() => !!document.querySelector('[data-thread-menu]'), 'the ⋯ menu');
  return document.querySelector<HTMLElement>('[data-thread-menu]')!;
}

test.skipIf(!hasDom)('hidden stays hidden: after a reload (before and after the settings read) and when another window shows it again', async () => {
  await render(railed(), settingsWith(false));
  expect(rail()).toBeNull();
  // A reload: this browser's copy draws it hidden before the settings read, and the read agrees.
  act(() => root!.unmount());
  root = createRoot(host!);
  pref.resetTickRailForTests();
  await render(railed(), null);
  expect(rail()).toBeNull();
  act(() => setSettings!(settingsWith(false)));
  await wait();
  expect(rail()).toBeNull();
  // Another window showed it: the capabilities frame reaches this window's settings, and the rail comes back.
  act(() => setSettings!(withCapabilities(settingsWith(false), { thread_ticks: { on: true } })));
  await wait();
  expect(rail()).not.toBeNull();
  // And hid it again.
  act(() => setSettings!(withCapabilities(settingsWith(true), { thread_ticks: { on: false } })));
  await wait();
  expect(rail()).toBeNull();
});

test.skipIf(!hasDom)('right-click on the rail: Hide message rail hides it, saves it, and its toast says where it comes back; Undo shows it', async () => {
  await render(railed(), settingsWith(true));
  const tick = rail()!.querySelector<HTMLButtonElement>('button')!;
  await act(async () => void tick.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 900, clientY: 300 })));
  await until(() => !!document.querySelector('[data-thread-ticks-menu]'), 'the rail menu');
  const item = document.querySelector<HTMLElement>('[data-thread-ticks-hide]')!;
  expect(item.textContent).toBe('Hide message rail');
  await press(item);
  await wait();
  expect(rail()).toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: false } }]);
  expect(toasts.map((t) => [t.lead, t.detail])).toEqual([['Message rail hidden', 'Show it again from the thread’s ⋯ menu.']]);
  // Undo: back, saved, no second toast.
  act(() => toasts[0]!.onUndo!());
  await wait();
  expect(rail()).not.toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: false } }, { thread_ticks: { on: true } }]);
  expect(toasts).toHaveLength(1);
});

test.skipIf(!hasDom)('the thread’s ⋯ menu: Show message rail brings a hidden rail back; Hide when shown; none on a thread with no rail', async () => {
  await render(railed(), settingsWith(false));
  expect(rail()).toBeNull();
  let menu = await openMore();
  const show = menu.querySelector<HTMLElement>('[data-thread-ticks-item]')!;
  expect([show.dataset.threadTicksItem, show.textContent]).toEqual(['show', 'Show message rail']);
  await press(show);
  await wait();
  expect(rail()).not.toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: true } }]);
  expect(toasts).toHaveLength(0);
  menu = await openMore();
  expect(menu.querySelector<HTMLElement>('[data-thread-ticks-item]')?.textContent).toBe('Hide message rail');
  // A thread too short for a rail offers neither.
  await render(bare(), settingsWith(true));
  menu = await openMore();
  expect(menu.querySelector('[data-thread-ticks-item]')).toBeNull();
});

test.skipIf(!hasDom)('the tip shows once beside the rail; Keep it closes it and the rail stays; no second claim on the next thread', async () => {
  await render(railed(), settingsWith(true, true), true);
  await until(() => !!document.querySelector('[data-thread-ticks-tip]'), 'the tip');
  expect(claims()).toEqual(['ticks_tip']);
  const card = document.querySelector<HTMLElement>('[data-thread-ticks-tip]')!;
  expect(card.querySelector('h2')?.textContent).toBe('Jump between messages');
  expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Hide it', 'Keep it']);
  // It never takes focus.
  expect(card.contains(document.activeElement)).toBe(false);
  await press(card.querySelector<HTMLElement>('[data-thread-ticks-tip-keep]')!);
  await until(() => !document.querySelector('[data-thread-ticks-tip]'), 'the tip gone');
  expect(rail()).not.toBeNull();
  expect(settingsPosts()).toEqual([]);
  // Another thread with a rail, the same load: no claim, no tip.
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await wait(80);
  expect(claims()).toEqual(['ticks_tip']);
  expect(document.querySelector('[data-thread-ticks-tip]')).toBeNull();
});

test.skipIf(!hasDom)('the tip’s Hide it hides the rail everywhere (saved, with the toast and its Undo)', async () => {
  await render(railed(), settingsWith(true, true), true);
  await until(() => !!document.querySelector('[data-thread-ticks-tip]'), 'the tip');
  await press(document.querySelector<HTMLElement>('[data-thread-ticks-tip-hide]')!);
  await wait();
  expect(rail()).toBeNull();
  expect(document.querySelector('[data-thread-ticks-tip]')).toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: false } }]);
  expect(toasts.map((t) => t.lead)).toEqual(['Message rail hidden']);
});

test.skipIf(!hasDom)('no tip on a thread with no rail, nor when the Inbox refuses the claim, nor while a dialog is open', async () => {
  await render(bare(), settingsWith(true, true), true);
  await wait(80);
  expect(claims()).toEqual([]);
  expect(document.querySelector('[data-thread-ticks-tip]')).toBeNull();
  // A dialog over the page: it waits, unclaimed.
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  document.body.appendChild(dialog);
  restore.push(() => dialog.remove());
  await render(railed(), settingsWith(true, true), true);
  await wait(80);
  expect(claims()).toEqual([]);
  // Refused once the page is free: claimed, never shown.
  claimShows = false;
  dialog.remove();
  await until(() => claims().length === 1, 'the claim');
  await wait(40);
  expect(document.querySelector('[data-thread-ticks-tip]')).toBeNull();
  expect(rail()).not.toBeNull();
});

test.skipIf(!hasDom)('a rail hidden before the tip came, then shown again from ⋯, never brings the tip on that load', async () => {
  // The tip would come after the rail settles; the person hides it first, from its right-click menu.
  tip.TICK_RAIL_TIP_TIMES.settleMs = 5_000;
  await render(railed(), settingsWith(true, true), true);
  const tick = rail()!.querySelector<HTMLButtonElement>('button')!;
  await act(async () => void tick.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 900, clientY: 300 })));
  await until(() => !!document.querySelector('[data-thread-ticks-hide]'), 'the rail menu');
  await press(document.querySelector<HTMLElement>('[data-thread-ticks-hide]')!);
  await wait();
  expect(rail()).toBeNull();
  // Back from ⋯, with App's settings still saying the tip is due (its snapshot from before the hide).
  tip.TICK_RAIL_TIP_TIMES.settleMs = 30;
  await press((await openMore()).querySelector<HTMLElement>('[data-thread-ticks-item]')!);
  await until(() => !!rail(), 'the rail back');
  await wait(120);
  expect(claims()).toEqual([]);
  expect(document.querySelector('[data-thread-ticks-tip]')).toBeNull();
});

test.skipIf(!hasDom)('a keyboard press on the tip puts focus somewhere: Keep it back where it came from, Hide it on the thread’s ⋯', async () => {
  await render(railed(), settingsWith(true, true), true);
  await until(() => !!document.querySelector('[data-thread-ticks-tip]'), 'the tip');
  // Tab from a tick into the card, then Enter on Keep it (a keyboard click: no pointer press). A tick that is not the
  // rail's tab stop, so "back where it came from" cannot pass as "back to the rail".
  const tick = rail()!.querySelector<HTMLButtonElement>('button[tabindex="-1"]')!;
  expect(tick).not.toBeNull();
  act(() => tick.focus());
  const keep = document.querySelector<HTMLButtonElement>('[data-thread-ticks-tip-keep]')!;
  act(() => keep.focus());
  await act(async () => keep.click());
  expectFocusOn(tick, 'the tick it came from');
  await until(() => !document.querySelector('[data-thread-ticks-tip]'), 'the tip gone');

  // A fresh load: the tip again, and Hide it from the keyboard.
  act(() => root!.unmount());
  root = createRoot(host!);
  pref.resetTickRailForTests();
  tip.resetTickRailTipForTests();
  reveal.resetOneTimeDialogShownForTests();
  await render(railed('msg_R3'), settingsWith(true, true), true);
  await until(() => !!document.querySelector('[data-thread-ticks-tip]'), 'the tip again');
  const hide = document.querySelector<HTMLButtonElement>('[data-thread-ticks-tip-hide]')!;
  act(() => hide.focus());
  await act(async () => hide.click());
  await until(() => document.activeElement === document.querySelector('section.ib-pane [data-thread-more]'), 'focus on the thread’s ⋯');
  expect(rail()).toBeNull();
});

test.skipIf(!hasDom)('Keep it with nowhere to go back to puts focus on the rail’s Tab stop, not its first tick', async () => {
  await render(railed(), settingsWith(true, true), true);
  await until(() => !!document.querySelector('[data-thread-ticks-tip]'), 'the tip');
  // The person moved the rail's Tab stop to the second tick, then clicked away.
  const ticks = () => [...rail()!.querySelectorAll<HTMLButtonElement>(':scope > button')];
  act(() => ticks()[0]!.focus());
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
  expect(ticks().findIndex((t) => t.tabIndex === 0)).toBe(1);
  act(() => (document.activeElement as HTMLElement).blur());
  // A Tab from nowhere into the card, then Enter on Keep it.
  const keep = document.querySelector<HTMLButtonElement>('[data-thread-ticks-tip-keep]')!;
  act(() => keep.focus());
  await act(async () => keep.click());
  expectFocusOn(ticks()[1]!, 'the rail’s Tab stop');
});

test.skipIf(!hasDom)('a yes that lands after the person left the thread is not lost: the next rail asks again with the same key and shows it', async () => {
  let open!: () => void;
  claimGate = new Promise<void>((resolve) => (open = resolve));
  await render(railed(), settingsWith(true, true), true);
  await until(() => claims().length === 1, 'the claim in flight');
  // The person opens a thread with no rail before the answer comes back.
  await render(bare(), settingsWith(true, true), true);
  claimGate = null;
  await act(async () => open());
  await wait(40);
  expect(document.querySelector('[data-thread-ticks-tip]')).toBeNull();
  // The next thread with a rail: asked again with this page's key, renewing that hold (never counted as another
  // drawing), and drawn.
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await until(() => !!document.querySelector('[data-thread-ticks-tip]'), 'the tip on the next rail');
  const asks = posts.filter((p) => p.path.endsWith('/api/inbox/reveal')).map((p) => [p.body.step, p.body.key]);
  expect(asks.map(([step]) => step)).toEqual(['hold', 'keep']);
  expect(asks[1]![1]).toBe(asks[0]![1]);
});

test.skipIf(!hasDom)('the window reloads (an Inbox update) right after the claim, before the card was seen: the tip is still owed and the next load shows it, same tab key', async () => {
  tip.TICK_RAIL_TIP_TIMES.seenMs = 5_000;
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  expect(posts.filter((p) => p.path.endsWith('/api/inbox/reveal')).map((p) => p.body.step)).toEqual(['hold']);
  // The Inbox restarts onto the new release and the window reloads at once: never seen.
  await reload(railed());
  expect(seens()).toEqual([]);
  await until(tipUp, 'the tip on the next load');
  const holds = posts.filter((p) => p.body.step === 'hold').map((p) => p.body.key);
  expect(holds).toHaveLength(2);
  expect(holds[1]).toBe(holds[0]);
  // Seen this time: on screen the dwell in a visible, focused page.
  tip.TICK_RAIL_TIP_TIMES.seenMs = 60;
  await reload(railed('msg_R2'));
  await until(() => seens().length === 1, 'the seen');
  expect(seens()).toEqual([holds[0]]);
});

test.skipIf(!hasDom)('seen once on screen the dwell: said once, and no claim on the next thread or after Keep it', async () => {
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  await until(() => seens().length === 1, 'the seen');
  await wait(100);
  expect(seens()).toHaveLength(1);
  expect(tipUp()).toBe(true);
  await press(document.querySelector<HTMLElement>('[data-thread-ticks-tip-keep]')!);
  await until(() => !tipUp(), 'the tip gone');
  expect(seens()).toHaveLength(1);
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await wait(100);
  expect(claims()).toEqual(['ticks_tip']);
  expect(tipUp()).toBe(false);
});

test.skipIf(!hasDom)('a page hidden or behind another window never counts as seen; the person back in front, it does', async () => {
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  // Another app's window in front, then another tab: the card stays, unseen.
  act(() => {
    pageFocused = false;
    window.dispatchEvent(new Event('blur'));
  });
  await wait(150);
  act(() => {
    pageHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await wait(150);
  expect(seens()).toEqual([]);
  expect(tipUp()).toBe(true);
  // Back: the hold taken again, then seen after the dwell.
  act(() => {
    pageHidden = false;
    pageFocused = true;
    window.dispatchEvent(new Event('focus'));
  });
  await until(() => seens().length === 1, 'the seen once back');
  expect(claims()).toEqual(['ticks_tip', 'ticks_tip']);
});

test.skipIf(!hasDom)('not claimed while the page is behind another window; claimed once it is in front', async () => {
  pageFocused = false;
  await render(railed(), settingsWith(true, true), true);
  await wait(120);
  expect(claims()).toEqual([]);
  pageFocused = true;
  await until(tipUp, 'the tip once in front');
});

test.skipIf(!hasDom)('left a moment after it appeared, unread: the next thread with a rail shows it again; Keep it or Hide it is seen at once', async () => {
  tip.TICK_RAIL_TIP_TIMES.seenMs = 5_000;
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await until(tipUp, 'the tip on the next thread');
  expect(seens()).toEqual([]);
  await press(document.querySelector<HTMLElement>('[data-thread-ticks-tip-keep]')!);
  await until(() => seens().length === 1, 'Keep it is seen');
  await render(railed('msg_R3'), settingsWith(true, true), true);
  await wait(100);
  expect(tipUp()).toBe(false);
  // Hide it, on a fresh load: seen at once too.
  sessionStorage.removeItem(tip.TICK_RAIL_TIP_KEY);
  await reload(railed('msg_R4'));
  await until(tipUp, 'the tip on a fresh load');
  await press(document.querySelector<HTMLElement>('[data-thread-ticks-tip-hide]')!);
  await until(() => seens().length === 2, 'Hide it is seen');
  expect(rail()).toBeNull();
});

test.skipIf(!hasDom)('left unseen: a later card on this load neither says it again nor starts the other one-time things’ gap again', async () => {
  tip.TICK_RAIL_TIP_TIMES.seenMs = 5_000;
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  expect(said).toHaveLength(1);
  expect(reveal.oneTimeDialogShownThisLoad()).toBe(true);
  // The gap from the first card, as if it had run out: a second card must not start it again.
  reveal.resetOneTimeDialogShownForTests();
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await until(tipUp, 'the tip on the next thread');
  expect(said).toHaveLength(1);
  expect(reveal.oneTimeDialogShownThisLoad()).toBe(false);
});

test.skipIf(!hasDom)('left unseen: not again within the calm wait, and never again on a thread it was left on this load', async () => {
  tip.TICK_RAIL_TIP_TIMES.seenMs = 5_000;
  tip.TICK_RAIL_TIP_TIMES.againMs = 400;
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  // Quick j/k: the next thread a moment later draws no card while the wait runs, then draws it once the wait is over.
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await wait(200);
  expect(tipUp()).toBe(false);
  expect(claims()).toEqual(['ticks_tip']);
  await until(tipUp, 'the tip once the wait is over');
  // Back on the first thread, well past the wait: it was left there once on this load, so no card and no claim.
  await render(railed(), settingsWith(true, true), true);
  await wait(600);
  expect(tipUp()).toBe(false);
  expect(claims()).toEqual(['ticks_tip', 'ticks_tip']);
});

test.skipIf(!hasDom)('an owed card keeps App’s own holds: once App withdraws the offer (the tour, a stale page, another tip up), it never comes back', async () => {
  tip.TICK_RAIL_TIP_TIMES.seenMs = 5_000;
  await render(railed(), settingsWith(true, true), true);
  await until(tipUp, 'the tip');
  // Left unseen, and App now holds the tip back.
  await render(railed('msg_R2'), settingsWith(true, true), false);
  await wait(150);
  expect(tipUp()).toBe(false);
  expect(claims()).toEqual(['ticks_tip']);
});

test.skipIf(!hasDom)('two windows: refused while another window holds it, and asked again at the next rail of this load', async () => {
  claimShows = false;
  await render(railed(), settingsWith(true, true), true);
  await until(() => claims().length === 1, 'the refused claim');
  await wait(60);
  expect(tipUp()).toBe(false);
  // The other window's hold lapsed.
  claimShows = true;
  await render(railed('msg_R2'), settingsWith(true, true), true);
  await until(tipUp, 'the tip on the next rail');
  expect(claims()).toEqual(['ticks_tip', 'ticks_tip']);
});

test.skipIf(!hasDom)('a pane too short for the rail to draw (one merged tick) offers no Hide or Show in ⋯', async () => {
  bodyHeight = 40;
  await render(railed(), settingsWith(true));
  expect(rail()).toBeNull();
  const menu = await openMore();
  expect(menu.querySelector('[data-thread-ticks-item]')).toBeNull();
});
