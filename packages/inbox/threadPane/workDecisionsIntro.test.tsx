/**
 * The one-time offer of Work and decisions in a DOM: the line's moment (useWorkDecisionsIntro.tsx, as App wires it,
 * over the line's own answer for `thread_pane`), the dialog (WorkDecisionsIntro.tsx), App's real switch save
 * (`useSettingsSaves().toggleExperimental`, adopted by `useExperimentalSwitches`) and the thread's pane
 * (useThreadSidePane.tsx).
 *
 * What regresses: "Turn it on" not saving the switch as Settings does, or not opening the pane on the thread behind
 * the dialog; Not now or Escape turning anything on, or not being the line's Not now; first focus on a button (Enter
 * would pick it), Tab reaching the picture's own buttons, or not wrapping between Not now and Turn it on; the picture
 * read by a screen reader or reachable; the offer shown on a thread that would not fill the pane, or while its constant
 * is off (the line then never names it).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxStepsWire } from '@plannotator/core/inbox-types';
import { INBOX_REVEALS, revealAhead, revealNext, revealsWithShown, type RevealEntry, type RevealState } from '../../shared/inbox/reveals';
import type { SettingsModel } from '../api';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const reveal = (hasDom ? await import('../reveal') : {}) as typeof import('../reveal');
const { useWorkDecisionsIntro } = (hasDom ? await import('./useWorkDecisionsIntro') : {}) as typeof import('./useWorkDecisionsIntro');
const { useThreadSidePane } = (hasDom ? await import('./useThreadSidePane') : {}) as typeof import('./useThreadSidePane');
const { useExperimentalSwitches } = (hasDom ? await import('../app/experimentalSwitches') : {}) as typeof import('../app/experimentalSwitches');
const { useSettingsSaves } = (hasDom ? await import('../data/actions/settings') : {}) as typeof import('../data/actions/settings');
const { adoptThreadPaneOn } = (hasDom ? await import('./threadPaneOn') : {}) as typeof import('./threadPaneOn');

const TIMES = { pageAgeMs: 0, readMs: 60, settledMs: 30, momentMs: 1500, recheckMs: 20, claimRetryMs: 30 };
const THREAD = 'msg_01M5WD0000000000000000001';
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'harbor-release-notes', name: 'Claude Code' };
const list = (doing: boolean): InboxStepsWire => ({
  id: 'stp_harbor',
  project_id: 'prj_harbor',
  thread_id: THREAD,
  agent: AGENT,
  updated_at: '2026-12-08T13:35:00.000Z',
  presence: 'working',
  steps: [
    { step: 'Collect the PRs merged since 0.8', status: 'done', note: null, at: '2026-12-08T12:52:00.000Z' },
    { step: 'Write the 0.9 release notes', status: doing ? 'doing' : 'todo', note: null, at: '2026-12-08T13:35:00.000Z' },
    { step: 'Tag v0.9.0', status: 'todo', note: null, at: '2026-12-08T12:52:00.000Z' },
  ],
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedTimes: typeof reveal.REVEAL_TIMES;
let posts: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedTimes = { ...reveal.REVEAL_TIMES };
  Object.assign(reveal.REVEAL_TIMES, TIMES);
  savedFetch = globalThis.fetch;
  posts = [];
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
    if (path.endsWith('/api/inbox/settings') && init?.method === 'POST') return ok({ experimental: { thread_pane: { on: true, env: null } } });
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
  adoptThreadPaneOn(false);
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
const pane = () => document.querySelector('[data-thread-pane]');
const paneButton = () => document.querySelector<HTMLButtonElement>('[data-thread-pane-button]');
const notNow = () => document.querySelector<HTMLButtonElement>('[data-wd-intro-close]');
const turnOn = () => document.querySelector<HTMLButtonElement>('[data-wd-intro-on]');
const key = (el: Element, k: string, shiftKey = false) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true })));

/** What the line answers this page (`reveal.next`, `reveal.ahead`), for a person three days in who never set the switch. */
function latchFrom(table: readonly RevealEntry[], open: RevealState['open'] = { thread_pane: true }) {
  const now = new Date();
  const state: RevealState = { release: true, firstUseAt: new Date(now.getTime() - 3 * 86_400_000).toISOString(), threads: 1, open, waitingSince: {} };
  return { next: revealNext(state, now, table) as never, ahead: revealAhead(state, now, table) as never[] };
}

/** App's pieces for one thread open on the Inbox page: the switch's save and adoption, the thread's pane, the offer. */
function mount(latch: ReturnType<typeof latchFrom>, doing = true) {
  function Harness() {
    const [settings, setSettings] = useState<SettingsModel | null>({ experimental: { decision_mode: { on: false, env: null }, thread_pane: { on: false, env: null } } } as unknown as SettingsModel);
    const { toggleExperimental } = useSettingsSaves({ setSettings, setError: () => {}, refresh: async () => {}, adoptStore: () => {}, readStore: () => {}, refreshList: async () => {} });
    useExperimentalSwitches(settings);
    const side = useThreadSidePane({
      threadId: THREAD,
      messages: [],
      open: { questions: [], actions: [] },
      checklist: { shown: true, lists: [list(doing)] },
      phone: true,
      fileOpen: false,
      closeFile: () => {},
      covered: false,
      other: null,
      jumpTo: () => {},
      host: { current: null },
      body: { current: null },
    });
    const offer = useWorkDecisionsIntro({
      latch,
      revealAt: { blocked: false, rows: [], toast: false, thread: THREAD, clear: true, place: THREAD },
      firstRun: false,
      phone: false,
      settings: () => settings,
      turnOn: () => toggleExperimental(true, 'thread_pane'),
    });
    return (
      <>
        {side.button}
        {side.pane}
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
  test('Turn it on saves the switch as Settings does and opens the pane on the thread behind the dialog', async () => {
    mount(latchFrom(INBOX_REVEALS));
    await until(() => dialog() !== null);
    expect(claims().map((p) => p.body.id)).toEqual(['thread_pane']);
    expectFocusOn(dialog(), 'the dialog itself, so Enter turns nothing on');
    expect(paneButton()).toBeNull();
    act(() => turnOn()!.click());
    await until(() => pane() !== null);
    expect(dialog()).toBeNull();
    expect(switchSaves().map((p) => p.body)).toEqual([{ experimental: { thread_pane: true } }]);
    expect(pane()).not.toBeNull();
    expect(paneButton()?.getAttribute('aria-pressed')).toBe('true');
    expect(notNows()).toEqual([]);
  });

  test('Escape is the line\'s Not now and turns nothing on; so is Not now', async () => {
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

  test('a thread that would not fill the pane (nothing in progress, nothing open for the person): nothing is claimed', async () => {
    mount(latchFrom(INBOX_REVEALS), false);
    await wait(400);
    expect(claims()).toEqual([]);
    expect(dialog()).toBeNull();
  });

  test('its constant off: the line never names it, and nothing shows', async () => {
    const off = latchFrom(revealsWithShown({ thread_pane: false }));
    expect(off.next).toBeNull();
    expect(off.ahead).toEqual([]);
    mount(off);
    await wait(400);
    expect(claims()).toEqual([]);
    expect(dialog()).toBeNull();
  });
});
