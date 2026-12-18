/**
 * Settings → Appearance, its own page (`#settings/appearance`, right after General): the rows that were General's
 * "Appearance" group live there now, and every way in that used to land on General's Theme, Text size or Colors
 * lands on the new page instead: the theme chooser's "Choose your own" (themeChooser.ts `openThemeSettings`), the
 * Rows page's "Text size is in Appearance" link, and the Feedback dialog's known answer for themes.
 *
 * What regresses: an old way in still opening General, where those rows no longer are; a row left behind on General
 * or missing from Appearance; the tab out of its place after General.
 *
 * The page is the real SettingsPage, read from the address the way the window reads it (settingsRoute.ts), with no
 * Inbox behind it: fetch answers `{}`.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SettingsModel } from './api';
import type { SettingsSection } from './settingsRoute';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { SettingsPage } = (hasDom ? await import('./components/Settings') : {}) as typeof import('./components/Settings');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { parseSettingsHash, settingsHash } = (hasDom ? await import('./settingsRoute') : {}) as typeof import('./settingsRoute');
const { openThemeSettings } = (hasDom ? await import('./themeChooser') : {}) as typeof import('./themeChooser');
const { KNOWN_ANSWERS } = (hasDom ? await import('./feedbackKnown') : {}) as typeof import('./feedbackKnown');

let root: Root | null = null;
let host: HTMLElement | null = null;
const savedFetch = globalThis.fetch;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  if (hasDom) {
    document.body.innerHTML = '';
    window.location.hash = '';
  }
});

const model = {
  serverSession: 's',
  version: '0.29.1',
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
} as unknown as SettingsModel;

const sectionNow = (): SettingsSection | null => parseSettingsHash(window.location.hash.slice(1))?.section ?? null;

/** Settings as the window draws it: the section is the address's, and a nav click writes the address. */
function Page() {
  const [section, setSection] = useState(sectionNow);
  useEffect(() => {
    const read = () => setSection(sectionNow());
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const noop = () => {};
  return (
    <SidebarProvider>
      <SettingsPage
        settings={model}
        context={null}
        error={null}
        onToggleTool={noop}
        onToggleTailscale={noop}
        tailscaleBusy={false}
        permission="granted"
        onToggleNotifications={noop}
        onDeleteThread={async () => {}}
        onDeleteProject={async () => {}}
        section={section}
        onSection={(next) => {
          window.location.hash = `#${settingsHash({ section: next })}`;
          setSection(next);
        }}
      />
    </SidebarProvider>
  );
}

function render(hash: string) {
  globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({})) as typeof fetch;
  window.location.hash = hash;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Page />);
  });
  return host;
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      window.dispatchEvent(new Event('hashchange'));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

const shown = () => document.querySelector('[data-settings-section]')?.getAttribute('data-settings-section') ?? null;
const LOOK_ROWS = ['[data-settings-theme]', '[data-settings-text-size]', '[data-settings-font]', '[data-settings-sidebar]', '[data-settings-agent-status]', '[data-settings-palettes]'];

describe('Settings → Appearance', () => {
  test.skipIf(!hasDom)('its tab sits right after General and holds the look rows; General keeps none of them', async () => {
    render('#settings');
    expect(shown()).toBe('general');
    const nav = [...document.querySelectorAll<HTMLAnchorElement>('.ib-snav a')].map((a) => a.getAttribute('data-settings-link'));
    expect(nav.slice(0, 3)).toEqual(['general', 'appearance', 'rows']);
    for (const row of LOOK_ROWS) expect(document.querySelector(row)).toBeNull();
    act(() => document.querySelector<HTMLAnchorElement>('.ib-snav a[data-settings-link="appearance"]')!.click());
    await until(() => shown() === 'appearance', 'the Appearance page');
    expect(window.location.hash).toBe('#settings/appearance');
    expect(document.querySelector('[data-settings-section] h1')?.textContent).toBe('Appearance');
    for (const row of LOOK_ROWS) expect(document.querySelector(`[data-settings-section="appearance"] ${row}`)).not.toBeNull();
  });

  test.skipIf(!hasDom)('"Choose your own" from General lands on Appearance with focus on the Colors half in use', async () => {
    render('#settings/general');
    expect(shown()).toBe('general');
    // The address change, as the browser reports it (happy-dom does not on its own).
    act(() => {
      openThemeSettings();
      window.dispatchEvent(new Event('hashchange'));
    });
    await until(() => shown() === 'appearance', 'the Appearance page');
    expect(window.location.hash).toBe('#settings/appearance');
    const half = () => document.querySelector<HTMLElement>('[data-settings-palettes] [role="tab"][aria-selected="true"]');
    await until(() => half() !== null && document.activeElement === half(), 'focus on the Colors half');
    expectFocusOn(half(), 'the Colors half in use');
  });

  test.skipIf(!hasDom)("Rows' Text size link opens Appearance, where Text size is", async () => {
    render('#settings/rows');
    expect(shown()).toBe('rows');
    const link = document.querySelector<HTMLButtonElement>('[data-rows-appearance-link]')!;
    expect(link.textContent).toBe('Appearance');
    act(() => link.click());
    await until(() => shown() === 'appearance', 'the Appearance page');
    expect(document.querySelector('[data-settings-text-size]')).not.toBeNull();
  });

  test.skipIf(!hasDom)("Feedback's answer for themes opens the page that holds Theme, Text size and Colors", async () => {
    const theme = KNOWN_ANSWERS.find((answer) => answer.id === 'theme')!;
    const kind = theme.action!.kind;
    expect(kind.startsWith('settings-')).toBe(true);
    render(`#${settingsHash({ section: kind.slice('settings-'.length) as SettingsSection })}`);
    for (const row of ['[data-settings-theme]', '[data-settings-text-size]', '[data-settings-palettes]']) expect(document.querySelector(row)).not.toBeNull();
  });
});
