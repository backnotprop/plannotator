/**
 * The Help menu always carries the sidebar pill's Connect agent copy, as a plain row in its own section after Common
 * questions and before the version line (components/HelpMenu.tsx, parts/ConnectAgentPill.tsx `ConnectAgentMenuItem`):
 * the sidebar's pill turns itself off a day after the first agent wrote, and a phone's sidebar never draws it. What
 * regresses: the row leaving the menu once the sidebar's pill is off or on a phone, the pill look coming back, a press
 * (click, Enter, Space) copying something other than the connect prompt, the menu closing before "Copied" or "Couldn't
 * copy" can be seen, focus leaving it, the arrows skipping it, its live region sitting inside the menu, or it showing
 * in code review only (whose sidebar and Settings → Agents leave it out).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SidebarProps } from './components/Sidebar';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { CONNECT_COPIED_MS, CONNECT_COPY_FAILED_MS } = (hasDom ? await import('./parts/ConnectAgentPill') : {}) as typeof import('./parts/ConnectAgentPill');
const { PHONE_QUERY } = (hasDom ? await import('./phone') : {}) as typeof import('./phone');
const { connectPrompt } = await import('./connectPrompt');
const { hearSidebarEvent, resetSidebarLayoutForTests } = await import('./sidebarLayout');
const { INBOX_SIDEBAR_DEFAULT } = await import('@plannotator/core/inbox-sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const BIN = '/Users/ada/.local/bin/plannotator';
const COMMAND = [BIN, 'inbox', 'mcp'];
const NAME = 'Connect agent by copying a prompt';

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
  if (!hasDom) return;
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
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  resetStorageBackend();
  resetSidebarLayoutForTests();
  while (restorers.length > 0) restorers.pop()!();
  document.body.innerHTML = '';
});

function draw(over: Partial<SidebarProps> = {}) {
  const noop = () => {};
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <Sidebar
          page="inbox"
          projectId={null}
          inboxCount={0}
          projects={[]}
          projectCounts={new Map()}
          update={null}
          restarting={false}
          updated={null}
          version="0.29.8"
          onInbox={noop}
          onProject={noop}
          onSettings={noop}
          onUpdate={noop}
          onWhatsNew={noop}
          onShortcuts={noop}
          onFeedback={noop}
          mcpCommand={COMMAND}
          {...over}
        />
      </SidebarProvider>,
    ),
  );
}

/** The server turned the sidebar's pill off (inbox-connect-pill-off.ts saves the layout with it hidden). */
async function sidebarPillOff() {
  await act(async () => hearSidebarEvent({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['copy-prompt'] }, 1));
}

const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const help = () => one<HTMLButtonElement>('[data-help-button]')!;
const menu = () => one('[data-help-menu]');
const sidebarPill = () => one('.ib-side-foot [data-connect-prompt]');
const menuPill = () => one<HTMLElement>('[data-help-menu] [data-connect-prompt]');
const live = () => one<HTMLElement>('.ib-pm-pos [data-connect-prompt-live]');
const openMenu = async () => act(async () => help().click());
const settle = async () => act(async () => await new Promise((done) => setTimeout(done, 20)));
const key = async (name: string) => act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));

test.skipIf(!hasDom)("with the sidebar's pill off, the Help menu has it in its own section; a press copies the connect prompt, says Copied, and the menu stays open", async () => {
  phoneAt(false);
  const written: string[] = [];
  override(navigator, 'clipboard', { writeText: async (text: string) => void written.push(text) });
  jest.useFakeTimers();
  draw();
  await sidebarPillOff();
  expect(sidebarPill()).toBeNull();

  await openMenu();
  const pill = menuPill()!;
  expect(pill).not.toBeNull();
  expect(pill.getAttribute('role')).toBe('menuitem');
  expect(pill.textContent).toBe(NAME);
  // A plain row like the others (the owner: as its own row it "no longer needs the pill look"), not the pill.
  expect(pill.classList.contains('ib-pmi')).toBe(true);
  expect(menu()!.querySelector('.ib-cpill')).toBeNull();
  // The pill's four agent marks lead it (the owner: "keep the damn agent icons"), decorative, and no single icon.
  const marks = pill.querySelector<HTMLElement>('.ib-cpill-ags')!;
  expect(marks).not.toBeNull();
  expect(marks.getAttribute('aria-hidden')).toBe('true');
  expect(marks.querySelectorAll('.ib-cpill-ag').length).toBe(4);
  expect(pill.firstElementChild).toBe(marks);
  expect(pill.querySelector('.ib-ic')).toBeNull();
  // Its own section: a line after Common questions, the row, a line, then the version.
  const kids = [...menu()!.children]
    .map((el) => el.getAttribute('data-help-item') ?? (el.getAttribute('role') === 'separator' ? '—' : el.hasAttribute('data-help-version') ? 'version' : null))
    .filter(Boolean);
  expect(kids.slice(-5)).toEqual(['questions', '—', 'connect', '—', 'version']);

  pill.focus();
  await act(async () => pill.click());
  expect(written).toEqual([connectPrompt(COMMAND)]);
  expect(menu()).not.toBeNull();
  expect(menuPill()!.textContent).toBe('Copied');
  expect(menuPill()!.dataset.connectPrompt).toBe('copied');
  // The marks stay, the check follows them.
  expect(menuPill()!.querySelectorAll('.ib-cpill-ags .ib-cpill-ag').length).toBe(4);
  expect(menuPill()!.querySelector('.ib-cpill-ags + .ib-ic')).not.toBeNull();
  // The live region speaks, and sits beside the menu, not in it (ARIA allows no status inside a `menu`).
  expect(live()!.textContent).toBe('Connect prompt copied.');
  expect(live()!.closest('[role="menu"]')).toBeNull();
  expectFocusOn(menuPill(), 'the Help menu pill showing Copied');
  act(() => jest.advanceTimersByTime(CONNECT_COPIED_MS));
  expect(menu()).not.toBeNull();
  expect(menuPill()!.textContent).toBe(NAME);
});

test.skipIf(!hasDom)('the arrows reach it like the other rows: down from Common questions, up back to it, End lands on it, Enter copies', async () => {
  phoneAt(false);
  const written: string[] = [];
  override(navigator, 'clipboard', { writeText: async (text: string) => void written.push(text) });
  draw();
  await sidebarPillOff();
  act(() => help().focus());
  await openMenu();
  await settle();
  for (let i = 0; i < 8 && document.activeElement?.getAttribute('data-help-item') !== 'questions'; i++) await key('ArrowDown');
  expectFocusOn(one('[data-help-item="questions"]'), 'the Common questions row');
  await key('ArrowDown');
  expectFocusOn(menuPill(), 'the Connect agent pill');
  await key('ArrowUp');
  expectFocusOn(one('[data-help-item="questions"]'), 'the Common questions row');
  await key('End');
  expectFocusOn(menuPill(), 'the Connect agent pill (the last row)');
  await key('Enter');
  await settle();
  expect(written).toEqual([connectPrompt(COMMAND)]);
  expect(menu()).not.toBeNull();
  expectFocusOn(menuPill(), 'the Connect agent pill after Enter');
});

test.skipIf(!hasDom)('Space on the row copies too, and the menu stays open on Copied', async () => {
  phoneAt(false);
  const written: string[] = [];
  override(navigator, 'clipboard', { writeText: async (text: string) => void written.push(text) });
  draw();
  act(() => help().focus());
  await openMenu();
  await settle();
  await key('End');
  expectFocusOn(menuPill(), 'the Connect agent row');
  await act(async () => {
    menuPill()!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    menuPill()!.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
  });
  await settle();
  expect(written).toEqual([connectPrompt(COMMAND)]);
  expect(menu()).not.toBeNull();
  expect(menuPill()!.textContent).toBe('Copied');
  expectFocusOn(menuPill(), 'the Connect agent row after Space');
});

test.skipIf(!hasDom)("a failed copy says Couldn't copy in the row, announces it, and the menu stays open", async () => {
  phoneAt(false);
  override(navigator, 'clipboard', { writeText: () => Promise.reject(new Error('denied')) });
  override(document, 'execCommand', () => false);
  jest.useFakeTimers();
  draw();
  await openMenu();
  menuPill()!.focus();
  await act(async () => menuPill()!.click());
  expect(menu()).not.toBeNull();
  expect(menuPill()!.textContent).toBe("Couldn't copy");
  expect(menuPill()!.dataset.connectPrompt).toBe('failed');
  expect(live()!.textContent).toBe("Couldn't copy the connect prompt.");
  act(() => jest.advanceTimersByTime(CONNECT_COPY_FAILED_MS));
  expect(menu()).not.toBeNull();
  expect(menuPill()!.textContent).toBe(NAME);
});

test.skipIf(!hasDom)('closing the menu ends a Copied: copy, Escape, reopen at once, and the row reads Connect agent with the live region empty', async () => {
  phoneAt(false);
  override(navigator, 'clipboard', { writeText: async () => {} });
  jest.useFakeTimers();
  draw();
  await openMenu();
  menuPill()!.focus();
  await act(async () => menuPill()!.click());
  expect(menuPill()!.textContent).toBe('Copied');
  await key('Escape');
  act(() => jest.advanceTimersByTime(50));
  expect(menu()).toBeNull();
  await openMenu();
  expect(menuPill()!.textContent).toBe(NAME);
  expect(menuPill()!.dataset.connectPrompt).toBe('idle');
  expect(live()!.textContent).toBe('');
});

test.skipIf(!hasDom)("on a phone, whose sidebar never draws the pill, the Help sheet has it", async () => {
  phoneAt(true);
  draw();
  expect(sidebarPill()).toBeNull();
  await openMenu();
  expect(menu()!.closest('.ib-pm-pos')!.hasAttribute('data-phone')).toBe(true);
  expect(menuPill()!.textContent).toBe(NAME);
});

test.skipIf(!hasDom)("while the sidebar's pill shows, the Help menu still has its own", async () => {
  phoneAt(false);
  draw();
  expect(sidebarPill()).not.toBeNull();
  await openMenu();
  expect(menuPill()).not.toBeNull();
});

test.skipIf(!hasDom)('code review only, whose sidebar never draws the pill, leaves it out of the Help menu too', async () => {
  phoneAt(false);
  draw({ reviewOnly: true });
  await openMenu();
  expect(menu()).not.toBeNull();
  expect(menuPill()).toBeNull();
});
