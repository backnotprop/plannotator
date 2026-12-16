/**
 * Settings → Agents carries the sidebar's Connect agent pill by its title, always: once the sidebar's pill is off
 * (its own switch, or the server turning it off a day after the first agent wrote) this page is where it is found
 * again, and a phone, whose sidebar never draws it, has it here too. Code review only, whose sidebar never draws it,
 * leaves it out here as well. What regresses: the page losing the pill while the sidebar's is hidden, the page's pill
 * copying something other than the sidebar's prompt, focus leaving it after a press, or it showing in code review only.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgentsModel } from '@plannotator/core/inbox-types';
import type { SettingsModel } from './api';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SettingsPage } = (hasDom ? await import('./components/Settings') : {}) as typeof import('./components/Settings');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { CONNECT_COPIED_MS } = (hasDom ? await import('./parts/ConnectAgentPill') : {}) as typeof import('./parts/ConnectAgentPill');
const { PHONE_QUERY } = (hasDom ? await import('./phone') : {}) as typeof import('./phone');
const { hearSidebarEvent, resetSidebarLayoutForTests } = await import('./sidebarLayout');
const { INBOX_SIDEBAR_DEFAULT } = await import('@plannotator/core/inbox-sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const BIN = '/Users/ada/.local/bin/plannotator';
const NAME = 'Connect agent by copying a prompt';

const settingsModel = {
  serverSession: 's',
  version: '0.29.0',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: [BIN, 'inbox', 'mcp'],
  home: '/Users/ada',
  data_dir: '/Users/ada/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  phones: false,
  store_dir: '/Users/ada/.plannotator/inbox',
} as unknown as SettingsModel;

const agentsModel: InboxAgentsModel = {
  agents: [],
  last_report: null,
  connecting: false,
  connect_env_off: false,
  tool_env: null,
  notes_offered: true,
  note_text: 'note',
};

let root: Root | null = null;
let host: HTMLElement | null = null;
const restorers: Array<() => void> = [];
const stored = new Map<string, string>();

function override(target: object, key: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restorers.push(() => {
    if (original) Object.defineProperty(target, key, original);
    else delete (target as Record<string, unknown>)[key];
  });
}

function phoneAt(phone: boolean) {
  override(window, 'matchMedia', (query: string) => ({
    matches: phone && query === PHONE_QUERY,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  stored.clear();
  setStorageBackend({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value),
    removeItem: (key) => void stored.delete(key),
  });
  resetSidebarLayoutForTests();
});

afterEach(() => {
  jest.useRealTimers();
  if (hasDom) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  resetStorageBackend();
  resetSidebarLayoutForTests();
  while (restorers.length > 0) restorers.pop()!();
  if (hasDom) document.body.innerHTML = '';
});

/** The window as it is on Settings → Agents: the sidebar beside the page. */
function draw(settings: SettingsModel = settingsModel) {
  const noop = () => {};
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <Sidebar
          page="settings"
          projectId={null}
          inboxCount={0}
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
          mcpCommand={settings.mcp_command ?? null}
        />
        <SettingsPage
          settings={settings}
          section="agents"
          agents={agentsModel}
          onAgents={noop}
          context={null}
          error={null}
          onToggleTool={noop}
          onToggleTailscale={noop}
          tailscaleBusy={false}
          permission="granted"
          onToggleNotifications={noop}
          onDeleteThread={async () => {}}
          onDeleteProject={async () => {}}
        />
      </SidebarProvider>,
    ),
  );
}

const sidebarPill = () => document.querySelector('.ib-side-foot button[data-connect-prompt]');
const pagePill = () => document.querySelector<HTMLButtonElement>('[data-settings-section="agents"] button[data-connect-prompt]');

test.skipIf(!hasDom)("with the sidebar's pill hidden, Agents has it by its title; a press copies the same prompt and focus stays on it", async () => {
  phoneAt(false);
  const written: string[] = [];
  override(navigator, 'clipboard', { writeText: async (text: string) => void written.push(text) });
  jest.useFakeTimers();
  draw();
  await act(async () => hearSidebarEvent({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['copy-prompt'] }, 1));
  expect(sidebarPill()).toBeNull();
  const pill = pagePill()!;
  expect(pill).not.toBeNull();
  expect(pill.closest('.ib-spg-h')!.querySelector('h1')!.textContent).toBe('Agents');
  expect(pill.textContent).toBe(NAME);

  pill.focus();
  await act(async () => pill.click());
  expect(written).toHaveLength(1);
  expect(written[0]).toContain(`\`${BIN} inbox --help\``);
  expect(pagePill()!.textContent).toBe('Copied');
  expectFocusOn(pagePill(), 'the pill showing Copied');
  act(() => jest.advanceTimersByTime(CONNECT_COPIED_MS));
  expect(pagePill()!.textContent).toBe(NAME);
  expectFocusOn(pagePill(), 'the pill back to its name');
});

test.skipIf(!hasDom)("while the sidebar's pill shows, Agents still has its own", async () => {
  phoneAt(false);
  draw();
  expect(sidebarPill()).not.toBeNull();
  expect(pagePill()).not.toBeNull();
});

test.skipIf(!hasDom)('on a phone, whose sidebar never draws the pill, Agents has it', () => {
  phoneAt(true);
  draw();
  expect(sidebarPill()).toBeNull();
  expect(pagePill()).not.toBeNull();
});

test.skipIf(!hasDom)('code review only, whose sidebar never draws the pill, leaves it out of Agents too', () => {
  phoneAt(false);
  draw({ ...settingsModel, full_inbox: { on: false } } as unknown as SettingsModel);
  expect(document.querySelector('[data-settings-section="agents"]')).not.toBeNull();
  expect(pagePill()).toBeNull();
});
