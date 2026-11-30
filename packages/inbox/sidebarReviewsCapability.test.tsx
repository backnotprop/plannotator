/**
 * Reviews is Code review's row (the owner, 2026-11-30: "If a user toggles reviews off via the customize sidebar, it
 * should ALSO turn off the capability"), on the window's own Sidebar, Customize panel and right-click menu, wired to the
 * window's real settings saves (data/actions/settings.ts `useSettingsSaves`, as App runs it). What regresses if these
 * fail: hiding Reviews only hides the row while agents keep getting Code review; the hide is saved in the layout, so
 * Code review turned on again in Settings leaves the row hidden; an upgrade from a layout with Reviews hidden keeps it
 * hidden with Code review on; or, in the Inbox for code review only (Code review held on), the switch flips for nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SettingsModel } from './api';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarCustomizer } = (hasDom ? await import('./components/SidebarCustomizer') : {}) as typeof import('./components/SidebarCustomizer');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { useSettingsSaves } = (hasDom ? await import('./data/actions/settings') : {}) as typeof import('./data/actions/settings');
const { drawnSidebarItems } = await import('./sidebarItems');
const { hearSidebarEvent, openSidebarCustomizer, resetSidebarLayoutForTests } = await import('./sidebarLayout');
const { setCodeReviewSwitch } = await import('./sidebarShow');
const { INBOX_SIDEBAR_DEFAULT } = await import('@plannotator/core/inbox-sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
const { setInboxAgents } = await import('./agentsList');

const stored = new Map<string, string>();
/** Every settings write the window sent, its body as sent. */
const writes: Record<string, unknown>[] = [];
let serverRev = 0;
const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
/** The window's Settings → Capabilities → Code review switch, as App hands it to Settings. */
let settingsSwitch: ((on: boolean) => Promise<void>) | null = null;

beforeEach(() => {
  stored.clear();
  writes.length = 0;
  serverRev = 0;
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  // The Inbox's settings route: a Code review save answers its switch, a sidebar save the layout it stored.
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
    writes.push(body);
    const answer = body.code_review !== undefined ? { code_review: body.code_review } : { sidebar: body.sidebar, sidebar_rev: ++serverRev };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  resetSidebarLayoutForTests();
  setInboxAgents(null);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetStorageBackend();
  setCodeReviewSwitch(null);
  settingsSwitch = null;
  setInboxAgents(null);
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

const noop = () => {};

/** The window as App draws it: the settings, their saves, and Reviews drawn while Code review is on. */
function Window({ codeReview, reviewOnly }: { codeReview: boolean; reviewOnly: boolean }) {
  const [settings, setSettings] = useState<SettingsModel | null>({ code_review: { on: codeReview } } as SettingsModel);
  const saves = useSettingsSaves({ setSettings, setError: noop, refresh: async () => undefined, adoptStore: noop, readStore: noop, refreshList: async () => undefined });
  settingsSwitch = saves.toggleCodeReview;
  const on = settings?.code_review?.on === true || reviewOnly;
  return (
    <SidebarProvider>
      <Sidebar
        page="inbox"
        projectId={null}
        inboxCount={3}
        projects={[]}
        projectCounts={new Map()}
        update={null}
        restarting={false}
        updated={null}
        onInbox={noop}
        onProject={noop}
        onSettings={noop}
        onUpdate={noop}
        onWhatsNew={noop}
        onBoard={noop}
        onPulls={on ? noop : undefined}
        reviewOnly={reviewOnly}
      />
      <SidebarCustomizer drawn={drawnSidebarItems({ board: true, reviews: on, usage: false, phone: false, reviewOnly })} reviewOnly={reviewOnly} />
    </SidebarProvider>
  );
}

function draw(codeReview = true, reviewOnly = false) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Window codeReview={codeReview} reviewOnly={reviewOnly} />));
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const reviewsRow = () => document.querySelector('.ib-side [data-sidebar-item="reviews"]');
const reviewsSwitch = () => document.querySelector<HTMLElement>('[data-sidebar-customizer] [data-sidebar-switch="reviews"]');
const panelRow = () => document.querySelector('[data-sidebar-customizer] [data-sbc-row="reviews"]');
const codeReviewWrites = () => writes.filter((body) => body.code_review !== undefined).map((body) => body.code_review);
const sidebarWrites = () => writes.filter((body) => body.sidebar !== undefined).map((body) => body.sidebar as { hidden: string[] });
async function click(el: Element | null) {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
  await flush();
}

test.skipIf(!hasDom)('Customize sidebar: Reviews off turns Code review off through its Settings save; the row goes; Code review on in Settings brings it back', async () => {
  draw();
  await act(async () => openSidebarCustomizer(null));
  expect(reviewsRow()).not.toBeNull();
  expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('true');

  await click(reviewsSwitch());
  // The same write as Settings → Capabilities → Code review, and nothing saved in the layout.
  expect(codeReviewWrites()).toEqual([{ on: false }]);
  expect(sidebarWrites()).toEqual([]);
  // Off: the row is gone from the sidebar and from the panel, as with Code review turned off in Settings.
  expect(reviewsRow()).toBeNull();
  expect(panelRow()).toBeNull();

  // The way back: Code review on in Settings, and the row is there again, its switch on.
  await act(async () => void (await settingsSwitch!(true)));
  await flush();
  expect(codeReviewWrites()).toEqual([{ on: false }, { on: true }]);
  expect(reviewsRow()).not.toBeNull();
  expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('true');
});

test.skipIf(!hasDom)('the right-click menu: unticking Reviews turns Code review off the same way', async () => {
  draw();
  await act(async () => void document.querySelector('[data-board-nav]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 120 })));
  const box = document.querySelector('[data-sidebar-toggle="reviews"]');
  expect(box!.getAttribute('aria-checked')).toBe('true');
  await click(box);
  expect(codeReviewWrites()).toEqual([{ on: false }]);
  expect(sidebarWrites()).toEqual([]);
  expect(reviewsRow()).toBeNull();
  expect(document.querySelector('[data-sidebar-toggle="reviews"]')).toBeNull();
});

test.skipIf(!hasDom)('a layout saved with Reviews hidden (before this rule), with Code review on: the row shows and Code review stays on', async () => {
  draw();
  await act(async () => hearSidebarEvent({ top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ['reviews', 'drafts'] }, 1));
  expect(reviewsRow()).not.toBeNull();
  expect(document.querySelector('.ib-side [data-sidebar-item="drafts"]')).toBeNull();
  expect(codeReviewWrites()).toEqual([]);
  // A later change elsewhere never writes it hidden.
  await act(async () => openSidebarCustomizer(null));
  await click(document.querySelector('[data-sidebar-customizer] [data-sidebar-switch="board"]'));
  expect(sidebarWrites().at(-1)!.hidden).toEqual(['board', 'drafts']);
});

test.skipIf(!hasDom)('code review only (Code review held on): Reviews is locked in the panel and left out of the menu; nothing is written', async () => {
  draw(true, true);
  await act(async () => openSidebarCustomizer(null));
  expect(panelRow()).not.toBeNull();
  expect(reviewsSwitch()).toBeNull();
  expect(panelRow()!.querySelector('[data-sbc-locked]')).not.toBeNull();
  await act(async () => void reviewsRow()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 120 })));
  expect(document.querySelector('[data-sidebar-menu]')).not.toBeNull();
  expect(document.querySelector('[data-sidebar-toggle="reviews"]')).toBeNull();
  expect(writes).toEqual([]);
});
