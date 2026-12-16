/**
 * The one-time offer of Work and decisions in a DOM: the line's moment (useWorkDecisionsIntro.tsx, as App wires it,
 * over the line's own answer for `thread_pane`), the dialog (WorkDecisionsIntro.tsx), every reveal's "Turn it on"
 * (revealTurnOn.ts with the real save, revealSaves.ts, as App's `turnOnFromReveal`), the switch adopted by
 * `useExperimentalSwitches`, and the thread's pane (useThreadSidePane.tsx).
 *
 * What regresses: the offer opening while the person is mid-action (before the idle clock's quiet, while a choice is
 * picked and not sent, the reply box is open or a toast is up) or held back by an open question nobody touched;
 * "Turn it on" not saving the switch, a failed save leaving it on with no word (it goes back off with the "isn't on"
 * toast), or the pane opening on the thread the moment came from rather than the one open when the button is pressed;
 * Not now or Escape turning anything on, or not being the line's Not now; first focus on a button (Enter would pick
 * it), Tab reaching the picture's own buttons, or not wrapping; the picture read by a screen reader or reachable; the
 * offer shown on a thread that would not fill the pane, or while its constant is off (the line then never names it).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxQuestion, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { OpenQuestion } from '@plannotator/core/inbox-open-questions';
import { INBOX_REVEALS, revealAhead, revealNext, revealsWithShown, type RevealEntry, type RevealState } from '../../shared/inbox/reveals';
import type { SettingsModel } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const reveal = (hasDom ? await import('../reveal') : {}) as typeof import('../reveal');
const clock = (hasDom ? await import('../idleClock') : {}) as typeof import('../idleClock');
const { useWorkDecisionsIntro } = (hasDom ? await import('./useWorkDecisionsIntro') : {}) as typeof import('./useWorkDecisionsIntro');
const { useThreadSidePane } = (hasDom ? await import('./useThreadSidePane') : {}) as typeof import('./useThreadSidePane');
const { useExperimentalSwitches } = (hasDom ? await import('../app/experimentalSwitches') : {}) as typeof import('../app/experimentalSwitches');
const { turnOnFromReveal } = (hasDom ? await import('../revealTurnOn') : {}) as typeof import('../revealTurnOn');
const { revealFeatureSave } = (hasDom ? await import('../revealSaves') : {}) as typeof import('../revealSaves');
const { adoptThreadPaneOn } = (hasDom ? await import('./threadPaneOn') : {}) as typeof import('./threadPaneOn');

const TIMES = { pageAgeMs: 0, readMs: 60, settledMs: 30, momentMs: 1500, recheckMs: 20, claimRetryMs: 30 };
/** The idle clock's quiet in these cases (20 s in the window). */
const IDLE_MS = 120;
const THREAD = 'msg_01M5WD0000000000000000001';
const OTHER = 'msg_01M5WD0000000000000000002';
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'harbor-release-notes', name: 'Claude Code' };
const list = (threadId: string, doing: boolean): InboxStepsWire => ({
  id: `stp_${threadId}`,
  project_id: 'prj_harbor',
  thread_id: threadId,
  agent: AGENT,
  updated_at: '2026-12-08T13:35:00.000Z',
  presence: 'working',
  steps: [
    { step: 'Collect the PRs merged since 0.8', status: 'done', note: null, at: '2026-12-08T12:52:00.000Z' },
    { step: 'Write the 0.9 release notes', status: doing ? 'doing' : 'todo', note: null, at: '2026-12-08T13:35:00.000Z' },
    { step: 'Tag v0.9.0', status: 'todo', note: null, at: '2026-12-08T12:52:00.000Z' },
  ],
});
/** An open question for the person in the thread, picked in the draft (not sent) or untouched. */
const question = (threadId: string, picked: boolean): OpenQuestion => ({
  id: `${threadId}/signs`,
  messageId: threadId,
  key: 'signs',
  prompt: 'Who signs the release?',
  at: '2026-12-08T13:30:00.000Z',
  picked,
  question: { key: 'signs', kind: 'single', position: 0, stopped: null, holds_up: [], asked_by_agent_id: null } as unknown as InboxQuestion,
});

interface World {
  /** The thread open on the Inbox page. */
  thread: string;
  /** An agent step in progress in each thread. */
  doing: boolean;
  /** The open question in the first thread: none, untouched, or picked and not sent. */
  ask: 'none' | 'open' | 'picked';
  toast: boolean;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedTimes: typeof reveal.REVEAL_TIMES;
let savedIdle: number;
let posts: { path: string; body: Record<string, unknown> }[] = [];
let saveFails = false;
let toasts: Omit<InboxToastModel, 'id'>[] = [];
let setWorld: (change: Partial<World>) => void = () => {};

beforeEach(() => {
  if (!hasDom) return;
  savedTimes = { ...reveal.REVEAL_TIMES };
  Object.assign(reveal.REVEAL_TIMES, TIMES);
  savedIdle = clock.IDLE_CLOCK.idleMs;
  clock.IDLE_CLOCK.idleMs = IDLE_MS;
  // The idle clock counts only while the tab is in front.
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
  savedFetch = globalThis.fetch;
  posts = [];
  toasts = [];
  saveFails = false;
  let stamped = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if ((init?.method ?? 'GET') === 'POST') posts.push({ path, body });
    const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (path.endsWith('/api/inbox/reveal')) {
      if (body.answer === 'not_now') return ok({ show: false, reveal: { next: null } });
      const show = !stamped;
      stamped = true;
      return ok({ show, reveal: { next: null } });
    }
    if (path.endsWith('/api/inbox/settings') && init?.method === 'POST') {
      if (saveFails) return ok({ error: 'config.json could not be saved' }, 500);
      return ok({ experimental: { thread_pane: { on: true, env: null } } });
    }
    return ok({ error: 'not in this test' }, 404);
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
  Object.assign(reveal.REVEAL_TIMES, savedTimes);
  clock.IDLE_CLOCK.idleMs = savedIdle;
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (document as unknown as Record<string, unknown>).hasFocus;
  adoptThreadPaneOn(false);
  setWorld = () => {};
});

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await wait(10);
}
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[data-dialog="wd-intro"]');
const claims = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.answer === undefined);
const notNows = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.answer === 'not_now');
const switchSaves = () => posts.filter((p) => p.path.endsWith('/api/inbox/settings'));
const side = (threadId: string) => document.querySelector(`[data-wd-test-thread="${threadId}"]`)!;
const pane = (threadId = THREAD) => side(threadId).querySelector('[data-thread-pane]');
const paneButton = (threadId = THREAD) => side(threadId).querySelector<HTMLButtonElement>('[data-thread-pane-button]');
const notNow = () => document.querySelector<HTMLButtonElement>('[data-wd-intro-close]');
const turnOn = () => document.querySelector<HTMLButtonElement>('[data-wd-intro-on]');
const key = (el: Element, k: string, shiftKey = false) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true })));

/** What the line answers this page (`reveal.next`, `reveal.ahead`), for a person three days in who never set the switch. */
function latchFrom(table: readonly RevealEntry[], open: RevealState['open'] = { thread_pane: true }) {
  const now = new Date();
  const state: RevealState = { release: true, firstUseAt: new Date(now.getTime() - 3 * 86_400_000).toISOString(), threads: 1, open, waitingSince: {} };
  return { next: revealNext(state, now, table) as never, ahead: revealAhead(state, now, table) as never[] };
}

/** One thread's pane pieces, as Thread draws them. */
function ThreadSide({ threadId, doing, ask }: { threadId: string; doing: boolean; ask: World['ask'] }) {
  const pieces = useThreadSidePane({
    threadId,
    messages: [],
    open: { questions: ask === 'none' ? [] : [question(threadId, ask === 'picked')], actions: [] },
    checklist: { shown: true, lists: [list(threadId, doing)] },
    phone: true,
    fileOpen: false,
    closeFile: () => {},
    covered: false,
    other: null,
    jumpTo: () => {},
    host: { current: null },
    body: { current: null },
  });
  return (
    <div data-wd-test-thread={threadId}>
      {pieces.button}
      {pieces.pane}
    </div>
  );
}

/** App's pieces for the Inbox page: the settings and their switch, two threads' panes, the offer and its Turn it on. */
function mount(latch: ReturnType<typeof latchFrom>, start: Partial<World> = {}) {
  function Harness() {
    const [world, setState] = useState<World>({ thread: THREAD, doing: true, ask: 'none', toast: false, ...start });
    setWorld = (change) => setState((current) => ({ ...current, ...change }));
    const [settings, setSettings] = useState<SettingsModel | null>({ experimental: { decision_mode: { on: false, env: null }, thread_pane: { on: false, env: null } } } as unknown as SettingsModel);
    useExperimentalSwitches(settings);
    const offer = useWorkDecisionsIntro({
      latch,
      revealAt: { blocked: false, rows: [], toast: world.toast, thread: world.thread, clear: true, place: world.thread },
      firstRun: false,
      phone: false,
      settings: () => settings,
      // App's `turnOnFromReveal('thread_pane', close)`.
      turnOn: (close) =>
        turnOnFromReveal('thread_pane', close, {
          save: revealFeatureSave('thread_pane'),
          setSettings: (update) => setSettings((current) => update(current as never) as SettingsModel | null),
          showToast: (toast) => toasts.push(toast),
          dismissToast: () => {},
          refreshSettings: async () => {},
          openSettings: () => {},
        }),
    });
    return (
      <>
        <ThreadSide threadId={THREAD} doing={world.doing} ask={world.ask} />
        <ThreadSide threadId={OTHER} doing={world.doing} ask="none" />
        {offer.dialog}
      </>
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Harness />);
  });
}

describe.skipIf(!hasDom)('the Work and decisions offer', () => {
  test('Turn it on saves the switch as Settings does and opens the pane on the thread', async () => {
    mount(latchFrom(INBOX_REVEALS));
    await until(() => dialog() !== null);
    expect(claims().map((p) => p.body.id)).toEqual(['thread_pane']);
    expectFocusOn(dialog(), 'the dialog itself, so Enter turns nothing on');
    expect(paneButton()).toBeNull();
    act(() => turnOn()!.click());
    await until(() => pane() !== null);
    expect(dialog()).toBeNull();
    expect(switchSaves().map((p) => p.body)).toEqual([{ experimental: { thread_pane: true } }]);
    expect(paneButton()?.getAttribute('aria-pressed')).toBe('true');
    expect(pane(OTHER)).toBeNull();
    expect(notNows()).toEqual([]);
    expect(toasts).toEqual([]);
  });

  test('Turn it on opens the pane on the thread open when it is pressed, not the one the moment came from', async () => {
    mount(latchFrom(INBOX_REVEALS));
    await until(() => dialog() !== null);
    act(() => setWorld({ thread: OTHER }));
    await wait(30);
    act(() => turnOn()!.click());
    await until(() => pane(OTHER) !== null);
    expect(pane(OTHER)).not.toBeNull();
    expect(paneButton(OTHER)?.getAttribute('aria-pressed')).toBe('true');
    expect(pane(THREAD)).toBeNull();
  });

  test('a save that fails puts the switch back off and says so with the "isn\'t on" toast; no pane stays', async () => {
    saveFails = true;
    mount(latchFrom(INBOX_REVEALS));
    await until(() => dialog() !== null);
    act(() => turnOn()!.click());
    await until(() => toasts.length > 0);
    await wait(60);
    expect(dialog()).toBeNull();
    expect(switchSaves().map((p) => p.body)).toEqual([{ experimental: { thread_pane: true } }]);
    expect(toasts.map((t) => [t.lead, t.detail, t.action?.label])).toEqual([['Work and decisions isn’t on', 'The setting wasn’t saved. You can turn it on in Settings.', 'Open Settings']]);
    expect(paneButton()).toBeNull();
    expect(pane()).toBeNull();
  });

  test('Escape is the line\'s Not now and turns nothing on', async () => {
    mount(latchFrom(INBOX_REVEALS));
    await until(() => dialog() !== null);
    await key(dialog()!, 'Escape');
    await wait(60);
    expect(dialog()).toBeNull();
    expect(notNows().map((p) => p.body.id)).toEqual(['thread_pane']);
    expect(switchSaves()).toEqual([]);
    expect(pane()).toBeNull();
    expect(paneButton()).toBeNull();
  });

  test('Tab goes to Not now, then Turn it on, and wraps; the picture is hidden from screen readers and inert', async () => {
    mount(latchFrom(INBOX_REVEALS));
    await until(() => dialog() !== null);
    const picture = dialog()!.querySelector('[data-wd-intro-picture]')!;
    expect(picture.getAttribute('aria-hidden')).toBe('true');
    expect(picture.hasAttribute('inert')).toBe(true);
    // The pane's own rows drawn in the picture hold a button (its "2 done"): it must never take focus.
    expect(picture.querySelectorAll('button').length).toBeGreaterThan(0);
    await key(dialog()!, 'Tab');
    expectFocusOn(notNow(), 'Not now first');
    act(() => turnOn()!.focus());
    await key(turnOn()!, 'Tab');
    expectFocusOn(notNow(), 'Tab from Turn it on wraps to Not now');
    await key(notNow()!, 'Tab', true);
    expectFocusOn(turnOn(), 'Shift+Tab from Not now wraps to Turn it on');
  });

  test('not before the page has been idle: input every little while keeps it away, and it comes once input stops', async () => {
    clock.IDLE_CLOCK.idleMs = 300;
    mount(latchFrom(INBOX_REVEALS));
    const types = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (let i = 0; i < 12; i++) {
      act(() => void window.dispatchEvent(new Event(types[i % types.length]!)));
      await wait(80);
    }
    expect(claims()).toEqual([]);
    expect(dialog()).toBeNull();
    await until(() => dialog() !== null);
    expect(claims().map((p) => p.body.id)).toEqual(['thread_pane']);
  });

  test('an open question nobody touched does not hold it back: it is what the pane is for', async () => {
    mount(latchFrom(INBOX_REVEALS), { doing: false, ask: 'open' });
    await until(() => dialog() !== null);
    expect(claims().map((p) => p.body.id)).toEqual(['thread_pane']);
  });

  for (const [name, start, clearIt] of [
    ['a choice picked on a question card and not sent', { ask: 'picked' }, () => setWorld({ ask: 'open' })],
    ['a toast up', { toast: true }, () => setWorld({ toast: false })],
  ] as const) {
    test(`not while ${name}; once it is done, it comes`, async () => {
      mount(latchFrom(INBOX_REVEALS), start);
      await wait(500);
      expect(claims()).toEqual([]);
      expect(dialog()).toBeNull();
      act(() => clearIt());
      await until(() => dialog() !== null);
      expect(claims().map((p) => p.body.id)).toEqual(['thread_pane']);
    });
  }

  test('not while the reply box is open; once it closes, it comes', async () => {
    const box = document.createElement('div');
    box.className = 'ib-rbox';
    document.body.appendChild(box);
    mount(latchFrom(INBOX_REVEALS));
    await wait(500);
    expect(claims()).toEqual([]);
    expect(dialog()).toBeNull();
    box.remove();
    await until(() => dialog() !== null);
    expect(claims().map((p) => p.body.id)).toEqual(['thread_pane']);
  });

  test('a thread that would not fill the pane (nothing in progress, nothing open for the person): nothing is claimed', async () => {
    mount(latchFrom(INBOX_REVEALS), { doing: false });
    await wait(500);
    expect(claims()).toEqual([]);
    expect(dialog()).toBeNull();
  });

  test('its constant off: the line never names it, and nothing shows', async () => {
    const off = latchFrom(revealsWithShown({ thread_pane: false }));
    expect(off.next).toBeNull();
    expect(off.ahead).toEqual([]);
    mount(off);
    await wait(500);
    expect(claims()).toEqual([]);
    expect(dialog()).toBeNull();
  });
});
