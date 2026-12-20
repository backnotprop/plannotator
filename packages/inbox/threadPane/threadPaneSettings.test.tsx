/**
 * Work and decisions' row in Settings → Capabilities → Experimental (threadPane/ThreadPaneSettingsRow.tsx), rendered on
 * its own, no server. What this catches: the row missing or out of place (first in Experimental), its switch not saying the
 * setting or turning another feature, an environment variable's lock not shown, the row shown by an older Inbox that
 * reports no such switch, the Capabilities row's value not naming it when it is on, or the Default tab control failing
 * to persist, serialize overlapping saves, survive intervening capabilities frames, or roll back to the last saved tab.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ThreadPaneDefaultTab } from '@plannotator/shared/inbox/thread-pane';
import { dispatchInboxFrame, inboxApi, type SettingsModel } from '../api';
import { setWriteIdleForTests } from '../apiWrite';
import { withCapabilities } from '../capabilities';
import {
  getThreadPaneDefaultTab,
  resetThreadPaneTabForTests,
  setThreadPaneTabAdopter,
} from '../data/actions/threadPaneTab';
import { useThreadPaneOn } from './threadPaneOn';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch | undefined;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  if (savedFetch) {
    globalThis.fetch = savedFetch;
    savedFetch = undefined;
  }
  setWriteIdleForTests(null);
  resetThreadPaneTabForTests();
});

const MODEL = {
  serverSession: 's',
  version: '0.29.4',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  phones: false,
  store_dir: '/home/u/.plannotator/inbox',
  board: { on: false },
};
const OFF = { on: false, env: null };
const experimental = (threadPane: { on: boolean; env: boolean | null } | null) => ({ decision_mode: OFF, grid: OFF, swarm: OFF, ...(threadPane ? { thread_pane: threadPane } : {}) });

async function renderSettings(settings: object, section: 'capabilities' | null, onToggle: (next: boolean, feature?: string) => void) {
  const { SettingsPage } = await import('../components/Settings');
  const { SidebarProvider } = await import('../shell/sidebar');
  const noop = () => {};
  const page = (
    <SidebarProvider>
      <SettingsPage
        settings={settings as never}
        context={null}
        error={null}
        onToggleTool={noop}
        onToggleExperimental={onToggle}
        onToggleBoard={noop}
        onToggleTailscale={noop}
        tailscaleBusy={false}
        permission="granted"
        onToggleNotifications={noop}
        onDeleteThread={async () => {}}
        onDeleteProject={async () => {}}
        section={section}
        phone={section === null}
      />
    </SidebarProvider>
  );
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    act(() => {
      root = createRoot(host!);
    });
  }
  act(() => root!.render(page));
  return host;
}

/**
 * Stateful harness matching App.tsx: keeps `settings` in React state, wires `setThreadPaneTabAdopter` (as
 * `useSettingsSaves` does), syncs `useThreadPaneOn(settings)`, and lets tests deliver real `event: capabilities`
 * frames through `dispatchInboxFrame` + `withCapabilities`.
 */
async function renderStatefulSettings(initial: object) {
  const { SettingsPage } = await import('../components/Settings');
  const { SidebarProvider } = await import('../shell/sidebar');
  const noop = () => {};
  let latest: Record<string, unknown> = initial as Record<string, unknown>;
  let setExternal: ((updater: (current: SettingsModel) => SettingsModel) => void) | null = null;

  function Harness() {
    const [settings, setSettings] = useState<SettingsModel>(initial as SettingsModel);
    latest = settings as unknown as Record<string, unknown>;
    useThreadPaneOn(settings);
    useEffect(() => {
      setExternal = (updater) => setSettings((current) => updater(current));
      setThreadPaneTabAdopter(
        (tab) => setSettings((s) => ({ ...s, thread_pane_tab: tab } as SettingsModel)),
        () => {
          void inboxApi
            .settings()
            .then((next) => {
              if ('thread_pane_tab' in next) {
                setSettings((s) => ({ ...s, thread_pane_tab: next.thread_pane_tab } as SettingsModel));
              }
            })
            .catch(() => {});
        },
      );
      return () => {
        setExternal = null;
        setThreadPaneTabAdopter(null);
      };
    }, []);
    return (
      <SidebarProvider>
        <SettingsPage
          settings={settings}
          context={null}
          error={null}
          onToggleTool={noop}
          onToggleExperimental={noop}
          onToggleBoard={noop}
          onToggleTailscale={noop}
          tailscaleBusy={false}
          permission="granted"
          onToggleNotifications={noop}
          onDeleteThread={async () => {}}
          onDeleteProject={async () => {}}
          section="capabilities"
          phone={false}
        />
      </SidebarProvider>
    );
  }

  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Harness />);
  });
  const hearCapabilities = (frame: Record<string, unknown>) => {
    act(() => {
      dispatchInboxFrame(
        { name: 'capabilities', id: null, data: JSON.stringify(frame) },
        {
          onRecord: () => {},
          onStatus: () => {},
          onCapabilities: (capabilities) => setExternal?.((current) => withCapabilities(current, capabilities)),
        },
      );
    });
  };
  return { el: host, settings: () => latest, hearCapabilities };
}

const flush = async (times = 3) => {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

test.skipIf(!hasDom)('Experimental has Work and decisions first, off by default, and a press turns it alone', async () => {
  const turns: [boolean, string | undefined][] = [];
  const el = await renderSettings({ ...MODEL, experimental: experimental(OFF) }, 'capabilities', (next, feature) => turns.push([next, feature]));
  const names = [...el.querySelectorAll<HTMLElement>('[data-settings-experimental] .ib-prow')].map((row) => row.querySelector('.ib-l')!.textContent);
  expect(names[0]).toBe('Work and decisions');
  const row = el.querySelector<HTMLElement>('[data-settings-experimental] [data-settings-thread-pane]')!;
  expect(row.querySelector('.ib-desc')!.textContent).not.toMatch(/PLANNOTATOR_EXPERIMENTAL/);
  const sw = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(sw.disabled).toBe(false);
  act(() => sw.click());
  expect(turns).toEqual([[true, 'thread_pane']]);
});

test.skipIf(!hasDom)('an older Inbox that reports no such switch: no row', async () => {
  const el = await renderSettings({ ...MODEL, experimental: experimental(null) }, 'capabilities', () => {});
  expect(el.querySelector('[data-settings-swarm]')).not.toBeNull();
  expect(el.querySelector('[data-settings-thread-pane]')).toBeNull();
});

test.skipIf(!hasDom)('PLANNOTATOR_EXPERIMENTAL deciding it: the row says so and its switch is locked; on, the phone row names it', async () => {
  const el = await renderSettings({ ...MODEL, experimental: experimental({ on: true, env: true }) }, 'capabilities', () => {});
  const row = el.querySelector<HTMLElement>('[data-settings-thread-pane]')!;
  expect(row.querySelector('.ib-desc')!.textContent).toBe('PLANNOTATOR_EXPERIMENTAL turns it on.');
  expect(row.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
  await renderSettings({ ...MODEL, experimental: experimental({ on: true, env: null }) }, null, () => {});
  expect(el.querySelector('[data-settings-list] [data-settings-link="capabilities"] .ib-v')?.textContent).toBe('Work and decisions');
});

test.skipIf(!hasDom)('default tab selector: hidden while off or on an older Inbox; shown while on, saves chosen tab, and failed subsequent save rolls back to the last saved tab', async () => {
  // Off: hidden even when server reports thread_pane_tab.
  const offEl = await renderSettings({ ...MODEL, experimental: experimental(OFF), thread_pane_tab: 'last' }, 'capabilities', () => {});
  expect(offEl.querySelector('[data-settings-thread-pane-tab]')).toBeNull();

  // Older Inbox (no thread_pane_tab): hidden even while on.
  await renderSettings({ ...MODEL, experimental: experimental({ on: true, env: null }) }, 'capabilities', () => {});
  expect(offEl.querySelector('[data-settings-thread-pane-tab]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetThreadPaneTabForTests();

  // Stateful Settings harness: save "waiting", confirm adoption, then fail "decided" and confirm rollback to "waiting".
  const server: { persisted: ThreadPaneDefaultTab } = { persisted: 'last' };
  const posted: ThreadPaneDefaultTab[] = [];
  let failNext = false;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes('/api/inbox/settings') || init?.method !== 'POST') return Response.json({});
    const body = JSON.parse(String(init.body)) as { thread_pane_tab: ThreadPaneDefaultTab };
    posted.push(body.thread_pane_tab);
    if (failNext) return Response.json({ error: 'disk full' }, { status: 500 });
    server.persisted = body.thread_pane_tab;
    return Response.json({ thread_pane_tab: server.persisted });
  }) as typeof fetch;

  const { el, settings } = await renderStatefulSettings({
    ...MODEL,
    experimental: experimental({ on: true, env: null }),
    thread_pane_tab: 'last',
  });
  expect([...el.querySelectorAll<HTMLElement>('[data-settings-experimental] .ib-prow')].map((r) => r.querySelector('.ib-l')!.textContent)[0]).toBe('Work and decisions');
  const control = el.querySelector<HTMLElement>('[data-settings-thread-pane-tab]')!;
  expect(control.dataset.settingsThreadPaneTab).toBe('last');

  const waitingRadio = control.querySelector<HTMLInputElement>('input[value="waiting"]')!;
  act(() => waitingRadio.click());
  await flush();
  expect(posted).toEqual(['waiting']);
  expect(server.persisted).toBe('waiting');
  expect(settings().thread_pane_tab).toBe('waiting');
  expect(getThreadPaneDefaultTab()).toBe('waiting');
  expect(control.dataset.settingsThreadPaneTab).toBe('waiting');
  expect(waitingRadio.checked).toBe(true);

  // Subsequent failed save ("decided") must roll back to the successfully saved "waiting" (not "last").
  failNext = true;
  const decidedRadio = control.querySelector<HTMLInputElement>('input[value="decided"]')!;
  act(() => decidedRadio.click());
  await flush();
  expect(posted).toEqual(['waiting', 'decided']);
  expect(server.persisted).toBe('waiting');
  expect(settings().thread_pane_tab).toBe('waiting');
  expect(getThreadPaneDefaultTab()).toBe('waiting');
  expect(control.dataset.settingsThreadPaneTab).toBe('waiting');
  expect(waitingRadio.checked).toBe(true);
  expect(decidedRadio.checked).toBe(false);
  const desc = control.querySelector<HTMLElement>('.ib-desc')!;
  expect(desc.getAttribute('aria-live')).toBe('polite');
  expect(desc.textContent).toBe('Not saved. Try again.');
});

test.skipIf(!hasDom)('overlapping saves with delayed responses and an intervening capabilities frame keep and persist the latest selection', async () => {
  type PendingReq = { tab: ThreadPaneDefaultTab; resolve: (res: Response) => void };
  const inflight: PendingReq[] = [];
  let serverPersisted: ThreadPaneDefaultTab = 'last';
  savedFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes('/api/inbox/settings') || init?.method !== 'POST') return Promise.resolve(Response.json({}));
    const body = JSON.parse(String(init.body)) as { thread_pane_tab: ThreadPaneDefaultTab };
    return new Promise<Response>((resolve) => {
      inflight.push({ tab: body.thread_pane_tab, resolve });
    });
  }) as typeof fetch;

  const { el, settings, hearCapabilities } = await renderStatefulSettings({
    ...MODEL,
    experimental: experimental({ on: true, env: null }),
    thread_pane_tab: 'last',
  });
  const control = el.querySelector<HTMLElement>('[data-settings-thread-pane-tab]')!;
  const radio = (tab: ThreadPaneDefaultTab) => control.querySelector<HTMLInputElement>(`input[value="${tab}"]`)!;

  // Click "waiting", then while its POST is still delayed, click "decided" and then "working".
  act(() => radio('waiting').click());
  act(() => radio('decided').click());
  act(() => radio('working').click());

  expect(inflight.map((r) => r.tab)).toEqual(['waiting']);
  expect(control.dataset.settingsThreadPaneTab).toBe('working');
  expect(getThreadPaneDefaultTab()).toBe('working');

  // Intervening capabilities frame from another window or earlier save must not clear the pending "working" choice.
  hearCapabilities({ thread_pane_tab: 'waiting' });
  expect(control.dataset.settingsThreadPaneTab).toBe('working');
  expect(radio('working').checked).toBe(true);
  expect(getThreadPaneDefaultTab()).toBe('working');

  // First request finishes: server persists "waiting", then queued "working" is dispatched next within this window.
  serverPersisted = inflight[0]!.tab;
  inflight[0]!.resolve(Response.json({ thread_pane_tab: serverPersisted }));
  await flush();

  expect(inflight.map((r) => r.tab)).toEqual(['waiting', 'working']);
  expect(control.dataset.settingsThreadPaneTab).toBe('working');
  expect(getThreadPaneDefaultTab()).toBe('working');

  // Intervening capabilities frame echoing request #1 while request #2 is still in flight.
  hearCapabilities({ thread_pane_tab: 'waiting' });
  expect(control.dataset.settingsThreadPaneTab).toBe('working');
  expect(getThreadPaneDefaultTab()).toBe('working');

  // Second request finishes: displayed UI, settings state, pane state and server all converge on "working".
  serverPersisted = inflight[1]!.tab;
  inflight[1]!.resolve(Response.json({ thread_pane_tab: serverPersisted }));
  await flush();

  expect(serverPersisted).toBe('working');
  expect(settings().thread_pane_tab).toBe('working');
  expect(getThreadPaneDefaultTab()).toBe('working');
  expect(control.dataset.settingsThreadPaneTab).toBe('working');
  expect(radio('working').checked).toBe(true);
});

test.skipIf(!hasDom)('stalled first save recovers after timeout for a newer click, and an unconfirmed timeout reconciles cleanly', async () => {
  setWriteIdleForTests(60);
  type PendingReq = { tab: ThreadPaneDefaultTab; signal: AbortSignal | null; resolve: (res: Response) => void };
  const posts: PendingReq[] = [];
  let settingsReads = 0;
  const server: { persisted: ThreadPaneDefaultTab } = { persisted: 'last' };

  savedFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/inbox/settings') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { thread_pane_tab: ThreadPaneDefaultTab };
      return new Promise<Response>((resolve, reject) => {
        const signal = init.signal ?? null;
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        posts.push({ tab: body.thread_pane_tab, signal, resolve });
      });
    }
    if (url.includes('/api/inbox/settings') && (!init?.method || init.method === 'GET')) {
      settingsReads += 1;
      return Promise.resolve(Response.json({ ...MODEL, thread_pane_tab: server.persisted }));
    }
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;

  const { el, settings } = await renderStatefulSettings({
    ...MODEL,
    experimental: experimental({ on: true, env: null }),
    thread_pane_tab: 'last',
  });
  const control = el.querySelector<HTMLElement>('[data-settings-thread-pane-tab]')!;
  const radio = (tab: ThreadPaneDefaultTab) => control.querySelector<HTMLInputElement>(`input[value="${tab}"]`)!;
  const desc = control.querySelector<HTMLElement>('.ib-desc')!;

  // Click "waiting" (stalls silently), then click "decided" before the timeout expires.
  act(() => radio('waiting').click());
  act(() => radio('decided').click());
  expect(posts.map((p) => p.tab)).toEqual(['waiting']);
  expect(control.dataset.settingsThreadPaneTab).toBe('decided');

  // Wait past the 60ms test write timeout so request #1 aborts and request #2 ("decided") is dispatched.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 110));
  });
  expect(posts[0]!.signal?.aborted).toBe(true);
  expect(posts.map((p) => p.tab)).toEqual(['waiting', 'decided']);

  // Request #2 succeeds: UI, settings, pane and server converge on "decided".
  server.persisted = posts[1]!.tab;
  posts[1]!.resolve(Response.json({ thread_pane_tab: server.persisted }));
  await flush();

  expect(server.persisted).toBe('decided');
  expect(settings().thread_pane_tab).toBe('decided');
  expect(getThreadPaneDefaultTab()).toBe('decided');
  expect(control.dataset.settingsThreadPaneTab).toBe('decided');
  expect(radio('decided').checked).toBe(true);
  expect(desc.textContent).toBe('Always opens on Decided.');

  // Now click "working" with no follow-up click; let it stall and time out while server still holds "decided".
  const readsBefore = settingsReads;
  act(() => radio('working').click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 110));
  });
  await flush();

  expect(posts[2]!.signal?.aborted).toBe(true);
  expect(settingsReads).toBeGreaterThan(readsBefore);
  expect(server.persisted).toBe('decided');
  expect(control.dataset.settingsThreadPaneTab).toBe('decided');
  expect(radio('decided').checked).toBe(true);
  expect(radio('working').checked).toBe(false);
  expect(desc.textContent).toBe('Couldn’t confirm save. Try again.');
});
