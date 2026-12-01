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
import { expectFocusOn } from '../../tests/helpers/focus';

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

/** The Code review save fails as offline (the fetch throws); the window's re-read of its settings does nothing. */
let failCodeReview = false;

beforeEach(() => {
  stored.clear();
  writes.length = 0;
  failCodeReview = false;
  serverRev = 0;
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  // The Inbox's settings route: a Code review save answers its switch, a sidebar save the layout it stored.
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
    writes.push(body);
    if (failCodeReview && body.code_review !== undefined) throw new TypeError('Failed to fetch');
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

/**
 * The window as App draws it: the settings, their saves, and Reviews drawn while Code review is on. `codeReview`
 * null: never decided (no `code_review` in the settings). Its settings re-read fails (`refresh`), as offline.
 */
function Window({ codeReview, reviewOnly, board = true }: { codeReview: boolean | null; reviewOnly: boolean; board?: boolean }) {
  const [settings, setSettings] = useState<SettingsModel | null>((codeReview === null ? {} : { code_review: { on: codeReview } }) as SettingsModel);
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
        onBoard={board ? noop : undefined}
        onPulls={on ? noop : undefined}
        reviewOnly={reviewOnly}
      />
      <SidebarCustomizer drawn={drawnSidebarItems({ board, reviews: on, usage: false, phone: false, reviewOnly })} reviewOnly={reviewOnly} />
    </SidebarProvider>
  );
}

function draw(codeReview: boolean | null = true, reviewOnly = false, board = true) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Window codeReview={codeReview} reviewOnly={reviewOnly} board={board} />));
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

const topLines = () => [...document.querySelectorAll<HTMLElement>('[data-sidebar-customizer] [data-sbc-zone="top"] [data-sbc-row]')].map((row) => row.dataset.sbcRow);
const openMenu = () =>
  act(async () => void document.querySelector('[data-inbox-nav]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 120 })));

test.skipIf(!hasDom)('Customize sidebar: Reviews off turns Code review off through its Settings save; the line stays, switch off, focus on it; on again brings the row back', async () => {
  draw();
  await act(async () => openSidebarCustomizer(null));
  const places = topLines();
  expect(reviewsRow()).not.toBeNull();
  const sw = reviewsSwitch()!;
  expect(sw.getAttribute('aria-checked')).toBe('true');

  act(() => sw.focus());
  await click(sw);
  // The same write as Settings → Capabilities → Code review, and nothing saved in the layout.
  expect(codeReviewWrites()).toEqual([{ on: false }]);
  expect(sidebarWrites()).toEqual([]);
  // Off: the row is gone from the sidebar; the panel's line stays in its place with its switch off, focus still on it.
  expect(reviewsRow()).toBeNull();
  expect(topLines()).toEqual(places);
  expect(reviewsSwitch()).toBe(sw);
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expectFocusOn(sw, 'the Reviews switch');

  // Switching it on there is the same save with on: the row comes back.
  await click(sw);
  expect(codeReviewWrites()).toEqual([{ on: false }, { on: true }]);
  expect(reviewsRow()).not.toBeNull();
  expect(sw.getAttribute('aria-checked')).toBe('true');

  // Code review off in Settings: the panel's line follows, still listed.
  await act(async () => void (await settingsSwitch!(false)));
  await flush();
  expect(reviewsRow()).toBeNull();
  expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('false');
});

for (const [state, codeReview] of [['off', false], ['never decided', null]] as const) {
  test.skipIf(!hasDom)(`Code review ${state}: the panel lists Reviews with its switch off; switching it on sends the Settings save and the row appears`, async () => {
    draw(codeReview);
    expect(reviewsRow()).toBeNull();
    await act(async () => openSidebarCustomizer(null));
    // In its saved place (the default's: after Artifacts, before Drafts).
    const lines = topLines();
    expect(lines.slice(lines.indexOf('reviews') - 1, lines.indexOf('reviews') + 2)).toEqual(['artifacts', 'reviews', 'drafts']);
    expect(panelRow()!.hasAttribute('data-off')).toBe(true);
    expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('false');
    await click(reviewsSwitch());
    expect(codeReviewWrites()).toEqual([{ on: true }]);
    expect(sidebarWrites()).toEqual([]);
    expect(reviewsRow()).not.toBeNull();
    expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('true');
  });
}

test.skipIf(!hasDom)('a failed save (offline: the re-read fails too) puts the switch back to the real state, either way', async () => {
  draw();
  failCodeReview = true;
  await act(async () => openSidebarCustomizer(null));
  await click(reviewsSwitch());
  expect(codeReviewWrites()).toEqual([{ on: false }]);
  expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('true');
  expect(reviewsRow()).not.toBeNull();

  act(() => root!.unmount());
  draw(null);
  failCodeReview = true;
  await act(async () => openSidebarCustomizer(null));
  await click(reviewsSwitch());
  expect(reviewsSwitch()!.getAttribute('aria-checked')).toBe('false');
  expect(reviewsRow()).toBeNull();
});

test.skipIf(!hasDom)('the right-click menu: unticking Reviews turns Code review off the same way; it stays listed, unticked, focus on it; ticking turns it on', async () => {
  draw();
  await openMenu();
  const box = document.querySelector<HTMLElement>('[data-sidebar-toggle="reviews"]')!;
  expect(box.getAttribute('aria-checked')).toBe('true');
  act(() => box.focus());
  await click(box);
  expect(codeReviewWrites()).toEqual([{ on: false }]);
  expect(sidebarWrites()).toEqual([]);
  expect(reviewsRow()).toBeNull();
  expect(document.querySelector('[data-sidebar-toggle="reviews"]')).toBe(box);
  expect(box.getAttribute('aria-checked')).toBe('false');
  expectFocusOn(box, 'the Reviews tick');
  await click(box);
  expect(codeReviewWrites()).toEqual([{ on: false }, { on: true }]);
  expect(reviewsRow()).not.toBeNull();
});

test.skipIf(!hasDom)('Board and Routines keep the old rule: with their capability off they are in neither the panel nor the menu', async () => {
  draw(false, false, false);
  await act(async () => openSidebarCustomizer(null));
  expect(topLines()).not.toContain('board');
  expect(topLines()).not.toContain('scheduled');
  expect(topLines()).toContain('reviews');
  await openMenu();
  expect(document.querySelector('[data-sidebar-toggle="board"]')).toBeNull();
  expect(document.querySelector('[data-sidebar-toggle="scheduled"]')).toBeNull();
  expect(document.querySelector('[data-sidebar-toggle="reviews"]')).not.toBeNull();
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
