/**
 * The thread's message rail, off by default, and its one-time pointer at the thread's ⋯ (thread/tickRailPref.ts,
 * thread/tickRailTip.ts, parts/TickRailMenu.tsx, parts/TickRailTipCard.tsx), as the thread pane draws them with the
 * window's host standing in for App: off for a fresh person, the person's choice kept across a reload and from another
 * window's save; the rail's right-click Hide with its toast and Undo; the thread's ⋯ Show and Hide; the pointer once,
 * on a thread of more than five messages while the rail is off, closed by each of its ways, never taking focus.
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

/** Six messages, three of them the person's: a rail of three ticks, and long enough for the pointer. */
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
/** The same rail of three ticks in five messages: not long enough for the pointer. */
function five(threadId = 'msg_F1'): InboxThread {
  const thread = railed(threadId);
  return { ...thread, messages: thread.messages.filter((m) => m.id !== `${threadId}_a2`) };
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
/** What the Inbox answers a claim of the pointer. */
let claimShows = true;
let setSettings: ((next: SettingsModel | null) => void) | null = null;
/** What the window's polite region said. */
let said: string[] = [];

function stub<T extends object>(target: T, key: string, descriptor: PropertyDescriptor) {
  const saved = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (saved ? Object.defineProperty(target, key, saved) : delete (target as Record<string, unknown>)[key]));
}

const savedTimes = hasDom ? { ...tip.TICK_RAIL_TIP_TIMES } : null;

function freshLoad() {
  pref.resetTickRailForTests();
  tip.resetTickRailTipForTests();
  reveal.resetOneTimeDialogShownForTests();
}

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  toasts = [];
  claimShows = true;
  localStorage.removeItem(pref.TICK_RAIL_SHOWN_KEY);
  sessionStorage.removeItem(tip.TICK_RAIL_TIP_KEY);
  freshLoad();
  Object.assign(tip.TICK_RAIL_TIP_TIMES, { settleMs: 30, recheckMs: 10, seenMs: 5_000, leaveMs: 10, againMs: 0 });
  said = [];
  stub(document, 'visibilityState', { get: () => 'visible' });
  stub(document, 'hasFocus', { value: () => true });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posts.push({ path, body });
      if (path.endsWith('/api/inbox/reveal')) return Response.json({ show: claimShows, reveal: { next: null } });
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
  stub(proto, 'clientHeight', { get(this: HTMLElement) { return isBody(this) ? 600 : (clientHeight?.get?.call(this) ?? 0); } });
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
  localStorage.removeItem(pref.TICK_RAIL_SHOWN_KEY);
  pref.resetTickRailForTests();
  for (const undo of restore.splice(0).reverse()) undo();
});

const wait = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, what: string) {
  const end = Date.now() + 2_000;
  while (!done() && Date.now() < end) await wait(10);
  if (!done()) throw new Error(`never: ${what}`);
}

/** The settings App holds: the rail's switch as the Inbox reports it (null: an Inbox without it), and the pointer due. */
const settingsWith = (on: boolean | null, tipDue = false) => ({ ...(on === null ? {} : { thread_ticks: { on } }), reveal: { next: null, rail_tip: tipDue } }) as unknown as SettingsModel;

/** The window as App draws it for the rail: the host with the settings App holds, and one thread pane. */
function Window({ thread, initial, offered }: { thread: InboxThread; initial: SettingsModel | null; offered: boolean }) {
  const [settings, set] = useState<SettingsModel | null>(initial);
  setSettings = set;
  pref.useTickRailHost(settings, offered && settings?.reveal?.rail_tip === true, (t) => void toasts.push(t), (words) => void said.push(words));
  return (
    <div className="pn-inbox">
      <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
    </div>
  );
}

/** `offered`: App would offer the pointer (not in the tour, the first-run screen, a stale page, another tip or dialog). */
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
async function reload(thread: InboxThread, initial: SettingsModel | null, offered = false) {
  if (root) {
    act(() => root!.unmount());
    root = createRoot(host!);
  }
  freshLoad();
  await render(thread, initial, offered);
}

const rail = () => document.querySelector<HTMLElement>('[data-thread-ticks]');
const settingsPosts = () => posts.filter((p) => p.path.endsWith('/api/inbox/settings')).map((p) => p.body);
/** The pointer's claims (not its "seen"). */
const claims = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.step !== 'seen').map((p) => p.body.id);
/** The page saying the pointer was seen. */
const seens = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.step === 'seen').map((p) => p.body.id);
const pointer = () => document.querySelector<HTMLElement>('[data-thread-ticks-tip]');
const more = () => document.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!;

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
  await press(more());
  await until(() => !!document.querySelector('[data-thread-menu]'), 'the ⋯ menu');
  return document.querySelector<HTMLElement>('[data-thread-menu]')!;
}

test.skipIf(!hasDom)('off for a fresh person: no rail before the settings read nor after it', async () => {
  await render(railed(), null);
  expect(rail()).toBeNull();
  act(() => setSettings!(settingsWith(false)));
  await wait();
  expect(rail()).toBeNull();
});

test.skipIf(!hasDom)('the person’s choice stays: shown stays shown across a reload (before the settings read too), hidden stays hidden, and another window’s save reaches this one', async () => {
  await render(railed(), settingsWith(true));
  expect(rail()).not.toBeNull();
  // A reload: this browser's copy draws it shown before the settings read, and the read agrees.
  await reload(railed(), null);
  expect(rail()).not.toBeNull();
  act(() => setSettings!(settingsWith(true)));
  await wait();
  expect(rail()).not.toBeNull();
  // Another window hid it: the capabilities frame reaches this window's settings.
  act(() => setSettings!(withCapabilities(settingsWith(true), { thread_ticks: { on: false } })));
  await wait();
  expect(rail()).toBeNull();
  // Hidden stays hidden across a reload, before and after the read.
  await reload(railed(), null);
  expect(rail()).toBeNull();
  act(() => setSettings!(settingsWith(false)));
  await wait();
  expect(rail()).toBeNull();
});

test.skipIf(!hasDom)('right-click on the rail: Hide message rail hides it, saves it, and its toast says where it comes back; Undo shows it', async () => {
  await render(railed(), settingsWith(true));
  const tick = rail()!.querySelector<HTMLButtonElement>('button')!;
  await act(async () => void tick.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 900, clientY: 300 })));
  await until(() => !!document.querySelector('[data-thread-ticks-menu]'), 'the rail menu');
  await press(document.querySelector<HTMLElement>('[data-thread-ticks-hide]')!);
  await wait();
  expect(rail()).toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: false } }]);
  expect(toasts.map((t) => [t.lead, t.detail])).toEqual([['Message rail hidden', 'Show it again from the thread’s ⋯ menu.']]);
  act(() => void toasts[0]!.onUndo!());
  await wait();
  expect(rail()).not.toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: false } }, { thread_ticks: { on: true } }]);
});

test.skipIf(!hasDom)('the thread’s ⋯ menu: Show message rail while off turns it on and saves it; then Hide message rail; none on a thread with no rail', async () => {
  await render(railed(), settingsWith(false));
  let menu = await openMore();
  const show = menu.querySelector<HTMLElement>('[data-thread-ticks-item]')!;
  expect([show.dataset.threadTicksItem, show.textContent]).toEqual(['show', 'Show message rail']);
  await press(show);
  await wait();
  expect(rail()).not.toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: true } }]);
  menu = await openMore();
  const hide = menu.querySelector<HTMLElement>('[data-thread-ticks-item]')!;
  expect([hide.dataset.threadTicksItem, hide.textContent]).toEqual(['hide', 'Hide message rail']);
  await press(hide);
  await wait();
  expect(rail()).toBeNull();
  expect(settingsPosts()).toEqual([{ thread_ticks: { on: true } }, { thread_ticks: { on: false } }]);
  await render(bare(), settingsWith(false));
  menu = await openMore();
  expect(menu.querySelector('[data-thread-ticks-item]')).toBeNull();
});

test.skipIf(!hasDom)('the pointer: once at ⋯ on a thread of six messages with the rail off, said once politely, never on five, never twice on a load', async () => {
  // Five messages: nothing asked.
  await render(five(), settingsWith(false, true), true);
  await wait(80);
  expect(claims()).toEqual([]);
  // Six: claimed and drawn, with its words, said once, and its one button.
  await render(railed(), settingsWith(false, true), true);
  await until(() => !!pointer(), 'the pointer');
  expect(claims()).toEqual(['rail_tip']);
  const card = pointer()!;
  expect([card.querySelector('h2')?.textContent, card.querySelector('p')?.textContent]).toEqual(['Message rail', 'Jump between messages in a long thread. Turn it on from this menu.']);
  expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Got it']);
  expect(said).toEqual([tip.TICK_RAIL_TIP_SAID]);
  await press(card.querySelector<HTMLElement>('[data-thread-ticks-tip-ok]')!);
  await until(() => !pointer(), 'the pointer gone');
  expect(seens()).toEqual(['rail_tip']);
  expect(rail()).toBeNull();
  // Another long thread, the same load: no claim, no pointer.
  await render(railed('msg_R2'), settingsWith(false, true), true);
  await wait(80);
  expect(claims()).toEqual(['rail_tip']);
  expect(pointer()).toBeNull();
});

test.skipIf(!hasDom)('no pointer while the rail is on, while App holds it back (the tour, another tip), or when the Inbox says it was shown', async () => {
  await render(railed(), settingsWith(true, true), true);
  await wait(80);
  await render(railed('msg_R2'), settingsWith(false, true), false);
  await wait(80);
  await render(railed('msg_R3'), settingsWith(false, false), true);
  await wait(80);
  expect(claims()).toEqual([]);
  expect(pointer()).toBeNull();
});

test.skipIf(!hasDom)('every way out marks it seen: Escape, a press anywhere, opening the ⋯ menu', async () => {
  const ways: [string, () => Promise<void>][] = [
    ['Escape', async () => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))],
    ['a press anywhere', async () => act(() => void document.querySelector('section.ib-pane')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })))],
    // From the keyboard: a click with no pointer press opens the menu.
    ['opening ⋯', async () => act(() => more().click())],
  ];
  for (const [index, [what, leave]] of ways.entries()) {
    sessionStorage.removeItem(tip.TICK_RAIL_TIP_KEY);
    await reload(railed(`msg_W${index}`), settingsWith(false, true), true);
    await until(() => !!pointer(), `the pointer before ${what}`);
    await leave();
    await until(() => !pointer(), `the pointer gone on ${what}`);
    expect([what, seens().length]).toEqual([what, index + 1]);
  }
});

test.skipIf(!hasDom)('it never takes focus: the reply box keeps it while the pointer comes and on Got it', async () => {
  tip.TICK_RAIL_TIP_TIMES.settleMs = 1_200;
  await render(railed(), settingsWith(false, true), true);
  await act(async () => document.querySelector<HTMLElement>('[data-reply-button]')!.click());
  await until(() => !!document.querySelector('section.ib-pane textarea'), 'the reply box');
  const reply = document.querySelector<HTMLTextAreaElement>('section.ib-pane textarea')!;
  act(() => reply.focus());
  expect(pointer()).toBeNull();
  await until(() => !!pointer(), 'the pointer');
  expectFocusOn(reply, 'the reply box, with the pointer up');
  await press(pointer()!.querySelector<HTMLElement>('[data-thread-ticks-tip-ok]')!);
  await until(() => !pointer(), 'the pointer gone');
  expectFocusOn(reply, 'the reply box, after Got it');
});

test.skipIf(!hasDom)('a reload before it was seen leaves it owed: the next load shows it again with the same tab key; a refused claim draws nothing', async () => {
  await render(railed(), settingsWith(false, true), true);
  await until(() => !!pointer(), 'the pointer');
  await reload(railed(), settingsWith(false, true), true);
  await until(() => !!pointer(), 'the pointer on the next load');
  const holds = posts.filter((p) => p.body.step === 'hold').map((p) => p.body.key);
  expect(holds).toHaveLength(2);
  expect(holds[1]).toBe(holds[0]);
  expect(seens()).toEqual([]);
  claimShows = false;
  await reload(railed('msg_R2'), settingsWith(false, true), true);
  await until(() => claims().length === 3, 'the refused claim');
  await wait(40);
  expect(pointer()).toBeNull();
});
