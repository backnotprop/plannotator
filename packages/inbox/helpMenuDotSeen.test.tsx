/**
 * The Help menu's dot goes once What's new was looked at (whatsNewSeen.ts; the owner, 2026-11-30: "a persistent like
 * little dot that I can't get rid of ... I clicked and clicked on the new version and it's still just a purple little
 * dot"). After an update, "?" and the What's new row carry the dot; once the What's new page has shown that release
 * (opened from the menu's row or from the "What's new in X" notice) both go, they stay gone when the window is drawn
 * again (a reload, another window), and a newer release brings them back. The notice itself stays, a plain link.
 * The menu's rows and the dot's first rule: helpMenu.test.tsx.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { WhatsNewPage } = (hasDom ? await import('./components/Updates') : {}) as typeof import('./components/Updates');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

let root: Root | null = null;
let host: HTMLElement | null = null;
/** The browser's storage: kept across draws in a test, as cookies are across reloads and windows. */
let stored = new Map<string, string>();

beforeEach(() => {
  if (!hasDom) return;
  stored = new Map();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
});
afterEach(() => {
  if (!hasDom) return;
  unmount();
  document.body.innerHTML = '';
  resetStorageBackend();
});

function unmount() {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
}

/** The sidebar beside the page it opens: What's new for the release picked, as the window shows it. */
function Window({ updated }: { updated: string }) {
  const [page, setPage] = useState<string | null>(null);
  return (
    <SidebarProvider>
      <Sidebar
        page="inbox"
        projectId={null}
        inboxCount={0}
        projects={[]}
        projectCounts={new Map()}
        update={null}
        restarting={false}
        updated={updated}
        version={updated}
        onInbox={() => {}}
        onProject={() => {}}
        onSettings={() => {}}
        onUpdate={() => {}}
        onWhatsNew={(version) => setPage(version)}
        onShortcuts={() => {}}
        onTour={() => {}}
        onFeedback={() => {}}
      />
      {page && <WhatsNewPage version={page} model={null} error={null} update={null} onBack={() => setPage(null)} onUpdate={() => {}} />}
    </SidebarProvider>
  );
}

/** A fresh window (a reload, or another window of this browser) on an Inbox that just updated to `updated`. */
function draw(updated: string) {
  unmount();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Window updated={updated} />));
}

const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const settle = () => act(async () => await new Promise((done) => setTimeout(done, 50)));
const dots = async () => {
  const onButton = one('[data-help-dot]') !== null;
  const name = one('[data-help-button]')!.getAttribute('aria-label');
  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  const onRow = one('[data-help-item="whats-new"] .ib-help-rowdot') !== null;
  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  await settle();
  return { onButton, onRow, name };
};

test.skipIf(!hasDom)('What\'s new opened from the menu\'s row: both dots go, and stay gone in a new window; a newer release brings them back', async () => {
  draw('0.29.8');
  expect(await dots()).toEqual({ onButton: true, onRow: true, name: "Help, what's new in 0.29.8" });

  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  await act(async () => one<HTMLElement>('[data-help-menu] [data-help-item="whats-new"]')!.click());
  await settle();
  expect(one('[data-whats-new-page="0.29.8"]')).not.toBeNull();
  expect(await dots()).toEqual({ onButton: false, onRow: false, name: 'Help' });
  // The notice above the row stays for the run, a plain link.
  expect(one('[data-whats-new-link="0.29.8"]')).not.toBeNull();

  draw('0.29.8');
  expect(await dots()).toEqual({ onButton: false, onRow: false, name: 'Help' });

  draw('0.29.9');
  expect(await dots()).toEqual({ onButton: true, onRow: true, name: "Help, what's new in 0.29.9" });
});

test.skipIf(!hasDom)('What\'s new opened from the "What\'s new in X" notice clears the dots too', async () => {
  draw('0.29.8');
  expect((await dots()).onButton).toBe(true);
  await act(async () => one<HTMLButtonElement>('[data-whats-new-link="0.29.8"]')!.click());
  await settle();
  expect(one('[data-whats-new-page="0.29.8"]')).not.toBeNull();
  expect(await dots()).toEqual({ onButton: false, onRow: false, name: 'Help' });
});
