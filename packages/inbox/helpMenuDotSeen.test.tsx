/**
 * The Help menu's dot goes once What's new was looked at (whatsNewSeen.ts; the owner, 2026-11-30: "a persistent like
 * little dot that I can't get rid of ... I clicked and clicked on the new version and it's still just a purple little
 * dot"). After an update, "?" and the What's new row carry the dot; once the What's new page has shown that release
 * (opened from the menu's row or from the "What's new in X" notice) both go, with the notice, and a newer release brings
 * them back. The Inbox keeps the stamp, so a look on one device clears the dot in every window of it: the list read and
 * `event: status` carry `whats_new_seen`. Against an older Inbox (no such field, no such route) this browser's copy still
 * clears it. "Reload Claude Code N" stays when the notice goes. The menu's rows and the dot's first rule: helpMenu.test.tsx.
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
const { inboxApi, resetListReads } = (hasDom ? await import('./api') : {}) as typeof import('./api');
const { dispatchInboxFrame } = (hasDom ? await import('./eventFrames') : {}) as typeof import('./eventFrames');
const { resetWhatsNewSeenForTests } = await import('./whatsNewSeen');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

let root: Root | null = null;
let host: HTMLElement | null = null;
/** The browser's storage: kept across draws in a test, as cookies are across reloads and windows. */
let stored = new Map<string, string>();

/** The Inbox as the window meets it: a newer one keeps the stamp and answers the write; an older one has neither. */
let inbox: { newer: boolean; seen: string | null } = { newer: true, seen: null };
let posted: Array<{ path: string; body: Record<string, unknown> }> = [];
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  stored = new Map();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  resetWhatsNewSeenForTests();
  resetListReads();
  inbox = { newer: true, seen: null };
  posted = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posted.push({ path, body });
      if (!inbox.newer || !path.startsWith('/api/inbox/whats-new/seen')) return json({ error: 'Not found.', code: 'not_found' }, 404);
      // The Inbox refuses a write without this run's serverSession (the window has it from the list read).
      if (body.serverSession !== 's') return json({ error: 'Window only.', code: 'window_only' }, 403);
      inbox.seen = String(body.version);
      return json({ whats_new_seen: inbox.seen });
    }
    if (path.startsWith('/api/inbox/threads')) {
      return json({ serverSession: 's', version: '0.29.8', cursor: 0, update: null, updated: '0.29.8', ...(inbox.newer ? { whats_new_seen: inbox.seen } : {}), notice: null, projects: [], project: null, sections: [] });
    }
    return json({ error: 'Not found.', code: 'not_found' }, 404);
  }) as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  unmount();
  document.body.innerHTML = '';
  resetStorageBackend();
  globalThis.fetch = savedFetch;
});

function unmount() {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
}

const notes = (version: string) => ({ version, current: version, published_at: null, release_url: `https://example.invalid/v${version}`, notes: 'Faster lists.', skipped: [] });

/** The sidebar beside the page it opens: What's new for the release picked, its notes loaded, as the window shows it. */
function Window({ updated, reload = 0 }: { updated: string; reload?: number }) {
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
        restartClaudeCode={reload}
        onRestartSessions={() => {}}
      />
      {page && <WhatsNewPage version={page} model={notes(page)} error={null} update={null} onBack={() => setPage(null)} onUpdate={() => {}} />}
    </SidebarProvider>
  );
}

/** A fresh window (a reload, or another window of this browser) on an Inbox that just updated to `updated`. */
function draw(updated: string, reload = 0) {
  unmount();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Window updated={updated} reload={reload} />));
}

/** Another device's window: this browser's storage is not its, and it has heard nothing from the Inbox yet. */
function anotherDevice() {
  stored = new Map();
  resetWhatsNewSeenForTests();
  resetListReads();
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
const lit = { onButton: true, onRow: true, name: "Help, what's new in 0.29.8" };
const gone = { onButton: false, onRow: false, name: 'Help' };
const openFromRow = async () => {
  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  await act(async () => one<HTMLElement>('[data-help-menu] [data-help-item="whats-new"]')!.click());
  await settle();
};

test.skipIf(!hasDom)('What\'s new opened from the menu\'s row: both dots go, the Inbox is told, they stay gone after a reload; a newer release brings them back', async () => {
  await inboxApi.list();
  draw('0.29.8');
  expect(await dots()).toEqual(lit);

  await openFromRow();
  expect(one('[data-whats-new-page="0.29.8"]')).not.toBeNull();
  expect(await dots()).toEqual(gone);
  expect(posted.filter((p) => p.path.startsWith('/api/inbox/whats-new/seen')).map((p) => p.body.version)).toEqual(['0.29.8']);
  // The notice above the row goes with the dots.
  expect(one('[data-whats-new-link]')).toBeNull();

  draw('0.29.8');
  expect(await dots()).toEqual(gone);
  expect(one('[data-whats-new-link]')).toBeNull();

  draw('0.29.9');
  expect(await dots()).toEqual({ ...lit, name: "Help, what's new in 0.29.9" });
  expect(one('[data-whats-new-link="0.29.9"]')).not.toBeNull();
});

test.skipIf(!hasDom)('"Reload Claude Code N" stays above Settings when the notice above it goes', async () => {
  await inboxApi.list();
  draw('0.29.8', 2);
  const foot = () => [...one('.ib-side-foot')!.children].map((el) => (el.matches('[data-whats-new-link]') ? 'whats-new' : el.matches('[data-restart-sidebar]') ? 'reload' : el.matches('[data-sidebar-item="settings"]') ? 'settings' : null)).filter(Boolean);
  expect(foot()).toEqual(['whats-new', 'reload', 'settings']);
  await openFromRow();
  expect(foot()).toEqual(['reload', 'settings']);
  expect(one('[data-restart-sidebar="2"]')!.textContent).toContain('Reload Claude Code');
});

test.skipIf(!hasDom)('What\'s new opened from the "What\'s new in X" notice clears the dots too', async () => {
  draw('0.29.8');
  expect((await dots()).onButton).toBe(true);
  await act(async () => one<HTMLButtonElement>('[data-whats-new-link="0.29.8"]')!.click());
  await settle();
  expect(one('[data-whats-new-page="0.29.8"]')).not.toBeNull();
  expect(await dots()).toEqual(gone);
  expect(one('[data-whats-new-link]')).toBeNull();
});

test.skipIf(!hasDom)('looked at on another device: a window whose Inbox says so shows no dot, with nothing in this browser', async () => {
  inbox.seen = '0.29.8';
  anotherDevice();
  await inboxApi.list();
  draw('0.29.8');
  expect(stored.size).toBe(0);
  expect(await dots()).toEqual(gone);
  // A newer release than the one looked at: the dot is back.
  draw('0.29.9');
  expect((await dots()).onButton).toBe(true);
});

test.skipIf(!hasDom)('an open window loses its dot without a reload when another window looks (event: status)', async () => {
  await inboxApi.list();
  draw('0.29.8');
  expect(await dots()).toEqual(lit);
  const handlers = { onRecord: () => {}, onStatus: () => {} } as unknown as Parameters<typeof dispatchInboxFrame>[1];
  await act(async () => dispatchInboxFrame({ name: 'status', id: null, data: JSON.stringify({ update: null, updated: '0.29.8', whats_new_seen: '0.29.8' }) }, handlers));
  expect(await dots()).toEqual(gone);
  expect(one('[data-whats-new-link]')).toBeNull();
});

test.skipIf(!hasDom)('an older Inbox (no whats_new_seen, no route): opening What\'s new still clears the dot in this browser, without an error', async () => {
  inbox.newer = false;
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(event.reason);
  window.addEventListener('unhandledrejection', onUnhandled);
  try {
    await inboxApi.list();
    draw('0.29.8');
    expect(await dots()).toEqual(lit);
    await openFromRow();
    expect(posted.some((p) => p.path.startsWith('/api/inbox/whats-new/seen'))).toBe(true);
    expect(await dots()).toEqual(gone);
    draw('0.29.8');
    expect(await dots()).toEqual(gone);
    expect(unhandled).toEqual([]);
  } finally {
    window.removeEventListener('unhandledrejection', onUnhandled);
  }
});

test.skipIf(!hasDom)('a mistyped What\'s new link (no such release) marks nothing, here or on the Inbox', async () => {
  draw('0.29.8');
  act(() =>
    createRoot(document.body.appendChild(document.createElement('div'))).render(
      <SidebarProvider>
        <WhatsNewPage version="9.9.9" model={null} error={{ message: 'No notes.', code: 'notes_not_found' }} update={null} onBack={() => {}} onUpdate={() => {}} />
      </SidebarProvider>,
    ),
  );
  await settle();
  expect(posted).toEqual([]);
  expect(await dots()).toEqual(lit);
});

/** What's new's releases panel as an offline Inbox answers it: the release it runs, nothing newer. */
const panel = { latest: '0.29.8', current: '0.29.8', releases: [{ version: '0.29.8', published_at: null, tldr: [], listed: null, sentence: null, saved: false }], refreshing: false, offline: true, fetched_at: null };
type PageProps = Parameters<typeof WhatsNewPage>[0];
/** The What's new page on its own, beside the window `draw` made; redrawn with new props in place (a switch). */
function showPage() {
  const pageRoot = createRoot(document.body.appendChild(document.createElement('div')));
  const base: PageProps = { version: null, model: null, error: null, releases: panel, update: null, onBack: () => {}, onUpdate: () => {} };
  return {
    show: async (props: Partial<PageProps>) => {
      act(() => pageRoot.render(<SidebarProvider><WhatsNewPage {...base} {...props} /></SidebarProvider>));
      await settle();
    },
    close: () => act(() => pageRoot.unmount()),
  };
}
const seenPosts = () => posted.filter((p) => p.path.startsWith('/api/inbox/whats-new/seen')).map((p) => p.body.version);

test.skipIf(!hasDom)('GitHub out of reach, or no network: a release the window does not know (a mistyped link) is not marked; one it knows is', async () => {
  await inboxApi.list();
  draw('0.29.8');
  const page = showPage();
  await page.show({ version: '9.9.9', error: { message: "Can't reach GitHub.", code: 'notes_unreachable' } });
  await page.show({ version: '9.9.9', error: 'Failed to fetch' });
  expect(seenPosts()).toEqual([]);
  expect(stored.size).toBe(0);
  expect(await dots()).toEqual(lit);
  // The release this Inbox runs (a row of its panel): its notes could not be fetched, it is still looked at.
  await page.show({ version: '0.29.8', error: { message: "Can't reach GitHub.", code: 'notes_unreachable' } });
  expect(seenPosts()).toEqual(['0.29.8']);
  expect(await dots()).toEqual(gone);
  page.close();
});

test.skipIf(!hasDom)('a switch to another release: the error the release before got is not taken for the next one\'s', async () => {
  await inboxApi.list();
  draw('0.29.8');
  const page = showPage();
  const unreachable = { message: "Can't reach GitHub.", code: 'notes_unreachable', version: '0.29.7' };
  await page.show({ version: '0.29.7', error: unreachable });
  // The window switched to 0.29.8: for one draw it still holds 0.29.7's error, before 0.29.8's own answer.
  await page.show({ version: '0.29.8', error: unreachable });
  expect(seenPosts()).toEqual([]);
  expect(await dots()).toEqual(lit);
  await page.show({ version: '0.29.8', error: null, model: notes('0.29.8') });
  expect(seenPosts()).toEqual(['0.29.8']);
  page.close();
});

test.skipIf(!hasDom)('a link straight to What\'s new, before the first list read: the Inbox is told once that read brings its session', async () => {
  draw('0.29.8');
  await act(async () => one<HTMLButtonElement>('[data-whats-new-link="0.29.8"]')!.click());
  await settle();
  // This browser's copy clears the dot at once; the Inbox's write waits for the session.
  expect(await dots()).toEqual(gone);
  expect(seenPosts()).toEqual([]);
  await act(async () => void (await inboxApi.list()));
  await settle();
  expect(posted.filter((p) => p.path.startsWith('/api/inbox/whats-new/seen')).map((p) => p.body)).toEqual([{ version: '0.29.8', serverSession: 's' }]);
  expect(inbox.seen).toBe('0.29.8');
  // Sent once: a later read sends nothing again.
  await act(async () => void (await inboxApi.list()));
  await settle();
  expect(seenPosts()).toEqual(['0.29.8']);
});
