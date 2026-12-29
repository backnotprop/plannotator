/**
 * The Refresh tip in a DOM (app/refreshTip.ts, components/RefreshTipCard.tsx), as App wires it.
 *
 * What regresses: the card shown again after it was seen on this load; the tip drawn on the same load as another
 * one-time tip or dialog (it must stand down unclaimed); the tip claimed after the person refreshed by clicking Inbox
 * themselves (the page must say "used" and never claim); the card pointing nowhere when the sidebar is closed.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const reveal = (hasDom ? await import('./reveal') : {}) as typeof import('./reveal');
const tip = (hasDom ? await import('./app/refreshTip') : {}) as typeof import('./app/refreshTip');
const cardModule = (hasDom ? await import('./components/RefreshTipCard') : {}) as typeof import('./components/RefreshTipCard');

const TIMES = { pageAgeMs: 120, readMs: 60, settledMs: 60, momentMs: 600, recheckMs: 20, claimRetryMs: 30, broReadMs: 120 };
const TIP_TIMES = { yieldMs: 80, leaveMs: 20, seenMs: 5_000 };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedTimes: typeof reveal.REVEAL_TIMES;
let savedTipTimes: typeof tip.REFRESH_TIP_TIMES;
let posts: Record<string, unknown>[] = [];
const restore: (() => void)[] = [];
function stub<T extends object>(target: T, key: string, descriptor: PropertyDescriptor) {
  const saved = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (saved ? Object.defineProperty(target, key, saved) : delete (target as Record<string, unknown>)[key]));
}

beforeEach(() => {
  if (!hasDom) return;
  savedTimes = { ...reveal.REVEAL_TIMES };
  Object.assign(reveal.REVEAL_TIMES, TIMES);
  savedTipTimes = { ...tip.REFRESH_TIP_TIMES };
  Object.assign(tip.REFRESH_TIP_TIMES, TIP_TIMES);
  reveal.resetOneTimeDialogShownForTests();
  tip.resetRefreshTipForTests();
  sessionStorage.removeItem(tip.REFRESH_TIP_KEY);
  posts = [];
  stub(document, 'visibilityState', { get: () => 'visible' });
  stub(document, 'hasFocus', { value: () => true });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    if (!path.endsWith('/api/inbox/reveal')) return new Response('{}', { status: 404 });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    posts.push(body);
    return new Response(JSON.stringify({ show: body.step !== 'used', reveal: { next: null }, board: { on: false } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
  Object.assign(tip.REFRESH_TIP_TIMES, savedTipTimes);
  reveal.resetOneTimeDialogShownForTests();
  tip.resetRefreshTipForTests();
  for (const undo of restore.splice(0).reverse()) undo();
});

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await wait(10);
}
const card = () => document.querySelector<HTMLElement>('[data-refresh-tip]');
const steps = (step: string) => posts.filter((p) => p.id === 'refresh_tip' && p.step === step);
const ROWS = ['a', 'b', 'c', 'd'].map((id) => ({ thread_id: `msg_${id}`, section: 'sent', unseen: 0 }) as InboxListRow);

function Harness({ thread, sidebar }: { thread: string | null; sidebar: boolean }) {
  return (
    <>
      {sidebar && (
        <aside className="ib-side">
          <button type="button" className="ib-nav" data-inbox-nav="" onClick={() => tip.noteRefreshByPerson()}>
            Inbox
          </button>
        </aside>
      )}
      <h1>
        <button type="button" data-list-refresh="" onClick={() => tip.noteRefreshByPerson()}>
          <span className="ib-lhead-tt">Inbox</span>
        </button>
      </h1>
      <cardModule.RefreshTip
        due
        blocked={false}
        inboxList
        sidebar={sidebar}
        phone={false}
        listLoaded
        firstRun={false}
        thread={thread}
        rows={ROWS}
        clear
        place={thread ?? ''}
        heldBack={() => false}
        toast={false}
        idle={false}
        onSay={() => {}}
      />
    </>
  );
}

/** A thread read on a page old enough, then left: the calm moment. */
async function readAndLeave(sidebar = true) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Harness thread="msg_a" sidebar={sidebar} />);
  });
  await wait(Math.max(TIMES.readMs, TIMES.pageAgeMs) + 20);
  act(() => root!.render(<Harness thread={null} sidebar={sidebar} />));
}

describe.skipIf(!hasDom)('the Refresh tip', () => {
  test('with the sidebar closed and the title for screen readers only, it points at the view that is on, by its name', async () => {
    const views = document.createElement('div');
    views.dataset.viewBar = '';
    views.innerHTML = '<button aria-pressed="false">Recent</button><button aria-pressed="true">All</button>';
    document.body.appendChild(views);
    try {
      await readAndLeave(false);
      await until(() => card() !== null);
      expect(card()?.getAttribute('data-side')).toBe('below');
      expect(card()?.textContent).toContain('Click All to refresh the list.');
    } finally {
      views.remove();
    }
  });

  test('the sidebar closes while it is up: it moves to the view that is on, and says that name', async () => {
    const views = document.createElement('div');
    views.dataset.viewBar = '';
    views.innerHTML = '<button aria-pressed="true">All</button>';
    document.body.appendChild(views);
    try {
      await readAndLeave();
      await until(() => card() !== null);
      expect(card()?.textContent).toContain('Click Inbox to refresh the list.');
      act(() => root!.render(<Harness thread={null} sidebar={false} />));
      act(() => void window.dispatchEvent(new Event('resize')));
      expect(card()?.getAttribute('data-side')).toBe('below');
      expect(card()?.textContent).toContain('Click All to refresh the list.');
    } finally {
      views.remove();
    }
  });

  test('shows once at the sidebar Inbox row; Got it says seen; never drawn again on the load', async () => {
    await readAndLeave();
    await until(() => card() !== null);
    expect(card()?.getAttribute('data-side')).toBe('right');
    expect(card()?.textContent).toContain('Click Inbox to refresh the list.');
    expect(steps('hold')).toHaveLength(1);
    act(() => card()!.querySelector<HTMLButtonElement>('[data-refresh-tip-ok]')!.click());
    await until(() => card() === null);
    expect(steps('seen')).toHaveLength(1);
    await wait(TIMES.settledMs + TIP_TIMES.yieldMs + 200);
    expect(card()).toBeNull();
    expect(steps('hold')).toHaveLength(1);
  });

  test('sidebar closed: the card stands under the list title', async () => {
    await readAndLeave(false);
    await until(() => card() !== null);
    expect(card()?.getAttribute('data-side')).toBe('below');
  });

  test('another one-time tip or dialog shown on this load: it stands down unclaimed', async () => {
    reveal.noteOneTimeDialogShown();
    await readAndLeave();
    await wait(TIMES.settledMs + TIP_TIMES.yieldMs + 300);
    expect(card()).toBeNull();
    expect(steps('hold')).toHaveLength(0);
  });

  test('the person clicked Inbox to refresh first: the page says "used" once and never claims', async () => {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    act(() => {
      root = createRoot(host!);
      root.render(<Harness thread="msg_a" sidebar />);
    });
    act(() => document.querySelector<HTMLButtonElement>('[data-inbox-nav]')!.click());
    act(() => document.querySelector<HTMLButtonElement>('[data-list-refresh]')!.click());
    await wait(Math.max(TIMES.readMs, TIMES.pageAgeMs) + 20);
    act(() => root!.render(<Harness thread={null} sidebar />));
    await wait(TIMES.settledMs + TIP_TIMES.yieldMs + 300);
    expect(steps('used')).toHaveLength(1);
    expect(steps('hold')).toHaveLength(0);
    expect(card()).toBeNull();
  });
});
