/**
 * Coordinator's row in Settings → Capabilities → Experimental (coordinator/CoordinatorSettingsRow.tsx), rendered on its
 * own, no server. What this catches: the row missing or out of place (after Work and decisions), its switch not saying
 * the setting or turning another feature, an environment variable's lock not shown, the row shown by an older Inbox
 * that reports no such switch, or the Capabilities row's value not naming it when it is on.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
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
type Value = { on: boolean; env: boolean | null };
const OFF: Value = { on: false, env: null };
const experimental = (coordinator: Value | null) => ({ decision_mode: OFF, grid: OFF, swarm: OFF, thread_pane: OFF, ...(coordinator ? { coordinator } : {}) });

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

test.skipIf(!hasDom)('Experimental has Coordinator after Work and decisions, off by default, and a press turns it alone', async () => {
  const turns: [boolean, string | undefined][] = [];
  const el = await renderSettings({ ...MODEL, experimental: experimental(OFF) }, 'capabilities', (next, feature) => turns.push([next, feature]));
  const names = [...el.querySelectorAll<HTMLElement>('[data-settings-experimental] .ib-prow')].map((row) => row.querySelector('.ib-l')!.textContent);
  expect(names.slice(0, 4)).toEqual(['Grid', 'Swarm', 'Work and decisions', 'Coordinator']);
  const row = el.querySelector<HTMLElement>('[data-settings-experimental] [data-settings-coordinator]')!;
  expect(row.querySelector('.ib-desc')!.textContent).not.toMatch(/PLANNOTATOR_EXPERIMENTAL/);
  const sw = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(sw.disabled).toBe(false);
  act(() => sw.click());
  expect(turns).toEqual([[true, 'coordinator']]);
  // On, a press turns it off.
  await renderSettings({ ...MODEL, experimental: experimental({ on: true, env: null }) }, 'capabilities', (next, feature) => turns.push([next, feature]));
  const on = el.querySelector<HTMLButtonElement>('[data-settings-coordinator] [role="switch"]')!;
  expect(on.getAttribute('aria-checked')).toBe('true');
  act(() => on.click());
  expect(turns).toEqual([[true, 'coordinator'], [false, 'coordinator']]);
});

test.skipIf(!hasDom)('an older Inbox that reports no such switch: no row', async () => {
  const el = await renderSettings({ ...MODEL, experimental: experimental(null) }, 'capabilities', () => {});
  expect(el.querySelector('[data-settings-thread-pane]')).not.toBeNull();
  expect(el.querySelector('[data-settings-coordinator]')).toBeNull();
});

test.skipIf(!hasDom)('PLANNOTATOR_EXPERIMENTAL deciding it: the row says so and its switch is locked; on, the phone row names it', async () => {
  const el = await renderSettings({ ...MODEL, experimental: experimental({ on: false, env: false }) }, 'capabilities', () => {});
  const row = el.querySelector<HTMLElement>('[data-settings-coordinator]')!;
  expect(row.querySelector('.ib-desc')!.textContent).toBe('PLANNOTATOR_EXPERIMENTAL turns it off.');
  expect(row.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
  await renderSettings({ ...MODEL, experimental: experimental({ on: true, env: true }) }, 'capabilities', () => {});
  expect(el.querySelector('[data-settings-coordinator] .ib-desc')!.textContent).toBe('PLANNOTATOR_EXPERIMENTAL turns it on.');
  await renderSettings({ ...MODEL, experimental: experimental({ on: true, env: null }) }, null, () => {});
  expect(el.querySelector('[data-settings-list] [data-settings-link="capabilities"] .ib-v')?.textContent).toBe('Coordinator');
});
