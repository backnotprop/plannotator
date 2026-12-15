/**
 * Super threads' switch in Settings → Capabilities, in Routines' place (SuperSwitchRow.tsx), with what the window does
 * around it: the settings the save answers (superOn.ts `useSuperOnFromSettings`), the sidebar group, Routines' own row
 * (only while Super threads are off), and the `capabilities` frame every window then hears. What this catches: no
 * switch in Capabilities, or one left in Experimental; a press that turns another feature; Routines' row beside it while
 * on, or gone while off; the sidebar group not appearing once on; the save's own frame turning Super threads off again.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { SettingsPage } = (hasDom ? await import('../components/Settings') : {}) as typeof import('../components/Settings');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { SuperSection } = (hasDom ? await import('./SuperSection') : {}) as typeof import('./SuperSection');
const { adoptSuperOn, useSuperOnFromSettings } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { withCapabilities } = (hasDom ? await import('../capabilities') : {}) as typeof import('../capabilities');
const { dispatchInboxFrame } = (hasDom ? await import('../eventFrames') : {}) as typeof import('../eventFrames');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  adoptSuperOn(false);
});

const OFF = { on: false, env: null };
const experimental = (on: boolean) => ({ decision_mode: OFF, grid: OFF, swarm: OFF, thread_pane: OFF, coordinator: OFF, assistant: OFF, super: { on, env: null } });
const MODEL = {
  serverSession: 's',
  version: '0.29.4',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/charlie',
  data_dir: '/home/charlie/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  phones: false,
  store_dir: '/home/charlie/.plannotator/inbox',
  board: { on: false },
  scheduled_threads: { on: true },
  experimental: experimental(false),
};

const turns: [boolean, string | undefined][] = [];
let hear: (frame: object) => void = () => {};

/** Settings and the sidebar group over one settings model, as App holds them; a press saves as the server answers. */
function Window() {
  const [settings, setSettings] = useState<typeof MODEL>(MODEL);
  useSuperOnFromSettings(settings as never);
  hear = (frame) =>
    dispatchInboxFrame({ name: 'capabilities', data: JSON.stringify(frame), id: null }, { onRecord: () => {}, onStatus: () => {}, onCapabilities: (c) => setSettings((s) => withCapabilities(s as never, c)) });
  const noop = () => {};
  return (
    <SidebarProvider>
      <SettingsPage
        settings={settings as never}
        context={null}
        error={null}
        onToggleTool={noop}
        onToggleExperimental={(next, feature) => {
          turns.push([next, feature]);
          setSettings((s) => ({ ...s, experimental: { ...s.experimental, [feature ?? 'grid']: { on: next, env: null } } }));
        }}
        onToggleBoard={noop}
        onToggleScheduled={noop}
        onToggleTailscale={noop}
        tailscaleBusy={false}
        permission="granted"
        onToggleNotifications={noop}
        onDeleteThread={async () => {}}
        onDeleteProject={async () => {}}
        section="capabilities"
        phone={false}
      />
      <SuperSection rows={[]} pick={(go) => go} phone={false} />
    </SidebarProvider>
  );
}

test.skipIf(!hasDom)('Capabilities has the Super threads switch in Routines’ place; off, Routines’ row follows it; turning it on brings the group, and the frame after keeps it', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Window />);
  });
  expect(host.querySelector('[data-settings-experimental] [data-settings-super-switch]')).toBeNull();
  const rows = () => [...host!.querySelectorAll('[data-settings-capabilities] .ib-prow')].map((r) => (r.hasAttribute('data-settings-super-switch') ? 'super' : r.hasAttribute('data-settings-scheduled') ? 'routines' : 'other'));
  expect(rows().filter((r) => r !== 'other')).toEqual(['super', 'routines']);
  const sw = host.querySelector<HTMLButtonElement>('[data-settings-capabilities] [data-settings-super-switch] [role="switch"]')!;
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(host.querySelector('[data-sidebar-section="super"]')).toBeNull();

  await act(async () => sw.click());
  expect(turns).toEqual([[true, 'super']]);
  expect(sw.getAttribute('aria-checked')).toBe('true');
  expect(rows().filter((r) => r !== 'other')).toEqual(['super']);
  expect(host.querySelector('[data-sidebar-section="super"]')).not.toBeNull();

  // Every window hears the save as a `capabilities` frame carrying all the experimental switches.
  await act(async () => hear({ experimental: experimental(true) }));
  expect(host.querySelector('[data-settings-super-switch] [role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  expect(host.querySelector('[data-sidebar-section="super"]')).not.toBeNull();
});
