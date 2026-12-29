/**
 * Customizing the sidebar (approval "inbox-sidebar-customize"), on the window's own Sidebar and Customize panel:
 * the right-click menu's checkboxes (only items that hide and that this Inbox draws; a tick hides the row at once,
 * keeps the menu open and saves; Reset to default only once changed; nothing that moves), the keyboard's way in
 * (Shift+F10 / the menu key on a focused control) and no menu on a touch; the panel's switches, locks, grip menu,
 * presets, Reset and Escape; an item a capability turns off keeping its place; another window's save arriving; the
 * tour's sidebar ignoring the saved layout; and the Agents section as an item that hides (listed in the menu and the
 * panel only while the sidebar draws it, the whole section gone when hidden, on a phone too, kept across a reload,
 * and shown by a layout saved before it was an item); Starred and Projects the same way (always listed, Projects shown
 * by default, the whole section gone when hidden on a desktop and a phone, and both shown by a layout saved before they
 * were items). The model itself is packages/core/inbox-sidebar.test.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxSidebarItem } from '@plannotator/core/inbox-sidebar';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { SidebarProps } from './components/Sidebar';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarCustomizer } = (hasDom ? await import('./components/SidebarCustomizer') : {}) as typeof import('./components/SidebarCustomizer');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { customizerDrawnItems, drawnSidebarItems } = await import('./sidebarItems');
const { hearSidebarEvent, openSidebarCustomizer, resetSidebarLayoutForTests, SIDEBAR_LAYOUT_COOKIE } = await import('./sidebarLayout');
const { INBOX_SIDEBAR_DEFAULT } = await import('@plannotator/core/inbox-sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
const { setInboxAgents } = await import('./agentsList');
const { resetCoordinatorsForTest, setCoordinatorsForTest } = await import('./coordinator/coordinatorStore');

const stored = new Map<string, string>();
const saves: unknown[] = [];
/**
 * The cookie while Grid is off (it is, here): its row is left out (sidebarLayout.ts); the save sends
 * the layout whole. Grid's cookie once it is on: grid/gridPage.test.tsx.
 */
const COOKIE_DEFAULT = { ...INBOX_SIDEBAR_DEFAULT, top: INBOX_SIDEBAR_DEFAULT.top.filter((id) => id !== 'grid') };
let serverRev = 0;
const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  stored.clear();
  saves.length = 0;
  serverRev = 0;
  setStorageBackend({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value),
    removeItem: (key) => void stored.delete(key),
  });
  // The settings write: answered with what it saved.
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const sidebar = (JSON.parse(init?.body ?? '{}') as { sidebar: unknown }).sidebar;
    saves.push(sidebar);
    return new Response(JSON.stringify({ sidebar, sidebar_rev: ++serverRev }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  resetSidebarLayoutForTests();
  setInboxAgents(null);
});

const realMatchMedia = hasDom ? window.matchMedia : undefined;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetStorageBackend();
  if (hasDom) act(() => root?.unmount());
  setInboxAgents(null);
  resetCoordinatorsForTest();
  if (!hasDom) return;
  window.matchMedia = realMatchMedia!;
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

const noop = () => {};
const BASE: Partial<SidebarProps> = { onSearch: noop, onCompose: noop, onBoard: noop, onFeedback: noop, onDrafts: noop, onShortcuts: noop, draftsCount: 1 };
function draw(over: Partial<SidebarProps> = {}, drawn?: ReadonlySet<InboxSidebarItem>) {
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
  }
  const props = { ...BASE, ...over };
  const items = drawn ?? drawnSidebarItems({ board: Boolean(props.onBoard), reviews: Boolean(props.onPulls), usage: false, phone: false });
  act(() =>
    root!.render(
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
          {...props}
        />
        <SidebarCustomizer drawn={items} />
      </SidebarProvider>,
    ),
  );
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const item = (id: string) => document.querySelector(`.ib-side [data-sidebar-item="${id}"]`);
const stackOf = (id: string) => (item(id)?.closest('.ib-side-foot') ? 'bottom' : item(id) ? 'top' : null);
const menu = () => document.querySelector<HTMLElement>('[data-sidebar-menu]');
const toggles = () => [...document.querySelectorAll('[data-sidebar-toggle]')].map((el) => el.getAttribute('data-sidebar-toggle'));
const panel = () => document.querySelector<HTMLElement>('[data-sidebar-customizer]');
async function rightClick(el: Element, at = { clientX: 40, clientY: 120 }) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...at });
  await act(async () => void el.dispatchEvent(event));
  return event;
}
async function click(el: Element | null) {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
  await flush();
}

test.skipIf(!hasDom)('the right-click menu: a checkbox per item that hides and is drawn, in the sidebar\'s order; Customize; nothing that moves', async () => {
  draw();
  await rightClick(document.querySelector('[data-board-nav]')!);
  expect(menu()).not.toBeNull();
  // No Inbox or Settings (they never hide), no Usage (not drawn here); Reviews, unticked: Code review is off here (sidebarShow.ts).
  expect(toggles()).toEqual(['logo', 'drafts', 'board', 'reviews', 'starred', 'projects', 'copy-prompt', 'help', 'theme']);
  const boxes = [...document.querySelectorAll('[data-sidebar-toggle]')];
  expect(boxes.every((box) => box.getAttribute('role') === 'menuitemcheckbox' && box.getAttribute('aria-checked') === String(box.getAttribute('data-sidebar-toggle') !== 'reviews'))).toBe(true);
  expect(menu()!.textContent).toContain('Customize sidebar…');
  expect(menu()!.textContent).not.toContain('Reset to default');
  expect(menu()!.textContent).not.toMatch(/Move|Hide /);
});

test.skipIf(!hasDom)('a tick hides the row at once, leaves the menu open, saves the layout, and offers Reset; Reset puts it back', async () => {
  draw();
  expect(document.querySelector('[data-help-button]')).not.toBeNull();
  await rightClick(document.querySelector('[data-board-nav]')!);
  await click(document.querySelector('[data-sidebar-toggle="help"]'));
  expect(document.querySelector('[data-help-button]')).toBeNull();
  expect(menu()).not.toBeNull();
  expect(document.querySelector('[data-sidebar-toggle="help"]')!.getAttribute('aria-checked')).toBe('false');
  expect(saves.at(-1)).toEqual({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['help'] });
  // This browser remembers it for the next paint, with Feedback and Keyboard shortcuts named too for a page an older build draws.
  expect(stored.get(SIDEBAR_LAYOUT_COOKIE)).toBe(`${COOKIE_DEFAULT.top.join(',')};${COOKIE_DEFAULT.bottom.join(',')};help,feedback,shortcuts`);
  // The logo and the Settings row's buttons hide too.
  await click(document.querySelector('[data-sidebar-toggle="logo"]'));
  await click(document.querySelector('[data-sidebar-toggle="theme"]'));
  expect(document.querySelector('.ib-brand')).toBeNull();
  expect(document.querySelector('[data-theme-toggle]')).toBeNull();
  expect(document.querySelector('.ib-setrow .ib-nav')).not.toBeNull();
  await click(document.querySelector('[data-sidebar-reset]'));
  expect(document.querySelector('[data-help-button]')).not.toBeNull();
  expect(document.querySelector('.ib-brand')).not.toBeNull();
  expect(saves.at(-1)).toEqual(INBOX_SIDEBAR_DEFAULT);
  expect(stored.has(SIDEBAR_LAYOUT_COOKIE)).toBe(false);
});

test.skipIf(!hasDom)('Shift+F10 or the menu key on a focused control opens the same menu; a touch never does', async () => {
  draw();
  const board = document.querySelector<HTMLElement>('[data-board-nav]')!;
  board.focus();
  // The keyboard's contextmenu has no pointer position.
  const keyed = await rightClick(board, { clientX: 0, clientY: 0 });
  expect(keyed.defaultPrevented).toBe(true);
  expect(menu()).not.toBeNull();
  await act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await flush();
  expect(menu()).toBeNull();

  const side = document.querySelector('.ib-side')!;
  await act(async () => void side.dispatchEvent(new Event('touchstart', { bubbles: true })));
  const touched = await rightClick(board);
  expect(touched.defaultPrevented).toBe(false);
  expect(menu()).toBeNull();
});

test.skipIf(!hasDom)('"Customize sidebar…" opens the panel, its focus on the title', async () => {
  draw();
  await rightClick(document.querySelector('[data-board-nav]')!);
  await click(document.querySelector('[data-sidebar-customize]'));
  expect(panel()).not.toBeNull();
  expect(panel()!.getAttribute('role')).toBe('dialog');
  expect(document.activeElement?.id).toBe('ib-sbc-title');
});

test.skipIf(!hasDom)('Routines on: the window\'s panel lists the Routines row the sidebar draws, with its switch; off, neither has it', async () => {
  const panelItems = (scheduled: boolean) => customizerDrawnItems({ board: true, grid: false, scheduled, reviews: false, usage: false, phone: false });
  draw({ onScheduled: noop }, panelItems(true));
  await act(async () => openSidebarCustomizer(null));
  expect(item('scheduled')).not.toBeNull();
  expect(panel()!.querySelector('[data-sbc-zone="top"] [data-sbc-row="scheduled"]')).not.toBeNull();
  expect(panel()!.querySelector('[data-sidebar-switch="scheduled"]')!.getAttribute('aria-checked')).toBe('true');
  draw({}, panelItems(false));
  expect(item('scheduled')).toBeNull();
  expect(panel()!.querySelector('[data-sbc-row="scheduled"]')).toBeNull();
});

test.skipIf(!hasDom)('the open panel names the Routines slot Super threads while the switch is on, and Routines again when it goes off', async () => {
  const { adoptSuperOn } = await import('./super/superOn');
  try {
    draw({ onScheduled: noop }, customizerDrawnItems({ board: true, grid: false, scheduled: true, reviews: false, usage: false, phone: false }));
    await act(async () => openSidebarCustomizer(null));
    const name = () => panel()!.querySelector('[data-sbc-row="scheduled"]')!.textContent;
    expect(name()).toContain('Routines');
    await act(async () => adoptSuperOn(true));
    expect(name()).toContain('Super threads');
    await act(async () => adoptSuperOn(false));
    expect(name()).toContain('Routines');
    expect(name()).not.toContain('Super threads');
  } finally {
    adoptSuperOn(false);
  }
});

test.skipIf(!hasDom)('the panel: Top and Bottom in the sidebar\'s order, a switch per item that hides, a lock on Inbox and Settings', async () => {
  draw();
  await act(async () => openSidebarCustomizer(null));
  const rows = (stack: string) => [...panel()!.querySelectorAll(`[data-sbc-zone="${stack}"] [data-sbc-row]`)].map((el) => el.getAttribute('data-sbc-row'));
  // Reviews is listed with Code review off, its switch off (sidebarShow.ts).
  expect(rows('top')).toEqual(['inbox', 'drafts', 'board', 'artifacts', 'reviews']);
  expect(rows('bottom')).toEqual(['copy-prompt', 'settings']);
  // The logo heads Top; the Settings row's buttons sit under Settings: they hide, they have no grip.
  expect(panel()!.querySelector('[data-sbc-fixed="logo"] .ib-sbc-grip')).toBeNull();
  expect(panel()!.querySelector('[data-sbc-fixed="help"]')).not.toBeNull();
  for (const locked of ['inbox', 'settings']) {
    expect(panel()!.querySelector(`[data-sbc-row="${locked}"] [role="switch"]`)).toBeNull();
    expect(panel()!.querySelector(`[data-sbc-row="${locked}"] [data-sbc-locked]`)!.textContent).toBe('Always shown');
  }
  // One Help switch where Feedback and Keyboard shortcuts had theirs; light and dark keeps its own.
  expect(panel()!.querySelector('[data-sidebar-switch="feedback"], [data-sidebar-switch="shortcuts"]')).toBeNull();
  expect(panel()!.querySelector('[data-sidebar-switch="theme"]')).not.toBeNull();
  const help = panel()!.querySelector<HTMLElement>('[data-sidebar-switch="help"]')!;
  expect(help.getAttribute('aria-checked')).toBe('true');
  // Its name is the row's words.
  expect(document.getElementById(help.getAttribute('aria-labelledby')!)!.textContent).toBe('Help');
  await click(help);
  expect(help.getAttribute('aria-checked')).toBe('false');
  expect(document.querySelector('[data-help-button]')).toBeNull();
  // Light and dark stays one click away.
  expect(document.querySelector('.ib-setrow [data-theme-toggle]')).not.toBeNull();
  await click(panel()!.querySelector('[data-sidebar-switch="copy-prompt"]'));
  expect(document.querySelector('[data-connect-prompt]')).toBeNull();
  expect(saves.at(-1)).toEqual({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['copy-prompt', 'help'] });
});

test.skipIf(!hasDom)('the grip\'s menu moves an item: Move to bottom, Move up, and Move up is off at the top of a stack', async () => {
  draw();
  await act(async () => openSidebarCustomizer(null));
  expect(stackOf('board')).toBe('top');
  await click(panel()!.querySelector('[data-sidebar-grip="board"]'));
  const moveMenu = document.querySelector('[data-sbc-move-menu="board"]')!;
  expect([...moveMenu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(['Move up', 'Move down', 'Move to bottom']);
  await click(moveMenu.querySelector('[data-sbc-move="bottom"]'));
  expect(stackOf('board')).toBe('bottom');
  // At the start of the bottom stack, next to the lists.
  expect(document.querySelector('.ib-side-foot [data-sidebar-item]')!.getAttribute('data-sidebar-item')).toBe('board');
  await click(panel()!.querySelector('[data-sidebar-grip="inbox"]'));
  expect(document.querySelector('[data-sbc-move-menu="inbox"] [data-sbc-move="up"]')!.hasAttribute('data-disabled')).toBe(true);
  await click(document.querySelector('[data-sbc-move-menu="inbox"] [data-sbc-move="down"]'));
  const order = [...panel()!.querySelectorAll('[data-sidebar-grip]')].map((el) => el.getAttribute('data-sidebar-grip'));
  expect(order.indexOf('drafts')).toBe(order.indexOf('inbox') - 1);
});

test.skipIf(!hasDom)('a layout saved while Search and New thread were in the sidebar: hidden or moved, they are not drawn or listed, and the save keeps them', async () => {
  const saved = { v: 2, top: ['inbox', 'new-message', 'drafts', 'board', 'artifacts', 'reviews'], bottom: ['search', 'copy-prompt', 'settings'], hidden: ['new-message'] };
  await act(async () => hearSidebarEvent(saved));
  draw();
  expect(document.querySelector('.ib-side :is([data-open-search], [data-open-compose])')).toBeNull();
  await act(async () => openSidebarCustomizer(null));
  expect(panel()!.querySelector('[data-sbc-row="search"], [data-sbc-row="new-message"]')).toBeNull();
  await click(panel()!.querySelector('[data-sidebar-switch="board"]'));
  const last = saves.at(-1) as { bottom: string[]; hidden: string[] };
  expect(last.bottom).toContain('search');
  expect([...last.hidden].sort()).toEqual(['board', 'new-message']);
});

test.skipIf(!hasDom)('Start from: a preset applies, says it is pressed, and a change reads Custom; Reset is off at the default; Escape closes and focus goes back', async () => {
  draw();
  await act(async () => openSidebarCustomizer(document.querySelector<HTMLElement>('[data-board-nav]')));
  const preset = (name: string) => panel()!.querySelector<HTMLElement>(`[data-preset="${name}"]`)!;
  expect(preset('default').getAttribute('aria-pressed')).toBe('true');
  expect(panel()!.querySelector<HTMLButtonElement>('[data-sidebar-reset]')!.disabled).toBe(true);
  await click(preset('all-top'));
  expect(stackOf('settings')).toBe('top');
  expect(preset('all-top').getAttribute('aria-pressed')).toBe('true');
  await click(preset('minimal'));
  expect(document.querySelector('[data-help-button]')).toBeNull();
  await click(panel()!.querySelector('[data-sidebar-switch="board"]'));
  expect(panel()!.querySelector('[data-sidebar-preset]')!.getAttribute('data-sidebar-preset')).toBe('custom');
  expect(panel()!.textContent).toContain('Custom');
  await click(panel()!.querySelector('[data-sidebar-reset]'));
  expect(preset('default').getAttribute('aria-pressed')).toBe('true');
  await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(panel()).toBeNull();
  // The Board row was drawn again by the moves: focus goes to the same row's control now.
  expect(document.activeElement?.hasAttribute('data-board-nav')).toBe(true);
});

test.skipIf(!hasDom)('an item a capability turns off is in neither the menu nor the panel, and keeps its place for when it comes back', async () => {
  draw();
  await act(async () => openSidebarCustomizer(null));
  await click(panel()!.querySelector('[data-sidebar-grip="board"]'));
  await click(document.querySelector('[data-sbc-move-menu="board"] [data-sbc-move="bottom"]'));
  // The Board is switched off.
  draw({ onBoard: undefined });
  expect(panel()!.querySelector('[data-sbc-row="board"]')).toBeNull();
  expect(item('board')).toBeNull();
  await rightClick(document.querySelector('[data-inbox-nav]')!);
  expect(toggles()).not.toContain('board');
  // And on again: where it was put.
  draw({ onBoard: noop });
  expect(stackOf('board')).toBe('bottom');
});

test.skipIf(!hasDom)('another window\'s save arrives (event: sidebar) and the sidebar takes it; an older one is not taken', async () => {
  draw();
  await act(async () => hearSidebarEvent({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['help'] }, 5));
  expect(document.querySelector('[data-help-button]')).toBeNull();
  let doubted = false;
  await act(async () => hearSidebarEvent(INBOX_SIDEBAR_DEFAULT, 4, () => (doubted = true)));
  expect(document.querySelector('[data-help-button]')).toBeNull();
  expect(doubted).toBe(true);
});

test.skipIf(!hasDom)('the server switches the Connect agent pill off (event: sidebar): it leaves, the foot keeps its order, and its switch, named Connect agent, reads off', async () => {
  draw();
  const foot = () => [...document.querySelectorAll('.ib-side-foot [data-sidebar-item]')].map((el) => el.getAttribute('data-sidebar-item'));
  expect(foot()).toEqual(['copy-prompt', 'settings']);
  await rightClick(document.querySelector('[data-board-nav]')!);
  expect(document.querySelector('[data-sidebar-toggle="copy-prompt"]')!.textContent).toBe('Connect agent');
  await act(async () => hearSidebarEvent({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['copy-prompt'] }, 1));
  expect(document.querySelector('[data-connect-prompt]')).toBeNull();
  expect(foot()).toEqual(['settings']);
  // The same switch the person would have used: off in the menu and in Customize sidebar, and on again in one press.
  expect(document.querySelector('[data-sidebar-toggle="copy-prompt"]')!.getAttribute('aria-checked')).toBe('false');
  await act(async () => openSidebarCustomizer(null));
  const sw = panel()!.querySelector<HTMLElement>('[data-sidebar-switch="copy-prompt"]')!;
  expect(document.getElementById(sw.getAttribute('aria-labelledby')!)!.textContent).toBe('Connect agent');
  expect(sw.getAttribute('aria-checked')).toBe('false');
  await click(sw);
  expect(document.querySelector('[data-connect-prompt]')).not.toBeNull();
  expect(saves.at(-1)).toEqual(INBOX_SIDEBAR_DEFAULT);
});

test.skipIf(!hasDom)('the tour\'s sidebar draws the default whatever is saved, and has no menu', async () => {
  draw();
  await act(async () => hearSidebarEvent({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['help', 'logo'] }, 1));
  draw({ rememberSections: false });
  expect(document.querySelector('[data-help-button]')).not.toBeNull();
  expect(document.querySelector('.ib-brand')).not.toBeNull();
  const event = await rightClick(document.querySelector('[data-board-nav]')!);
  expect(event.defaultPrevented).toBe(false);
  expect(menu()).toBeNull();
});

/* ---------- Agents: a section that hides (the owner, 2026-11-09) ---------- */

const agentsSection = () => document.querySelector('.ib-side [data-agents-surface]');
const agentsHeading = () => document.querySelector('.ib-side [data-sidebar-section="agents"]');
/** A reload: the page forgets what it heard and paints from this browser's cookie. */
function reload(over: Partial<SidebarProps> = {}) {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
  resetSidebarLayoutForTests();
  draw(over);
}

test.skipIf(!hasDom)('Agents is listed in the menu and the panel only while the sidebar draws the section', async () => {
  // An Inbox whose list names no agents, no machine linked: no section, so nothing to hide.
  draw();
  expect(agentsSection()).toBeNull();
  await act(async () => openSidebarCustomizer(null));
  expect(panel()!.querySelector('[data-sbc-fixed="agents"]')).toBeNull();
  // The list names agents (none running now): the section, and its row between Top and Bottom.
  await act(async () => setInboxAgents([]));
  expect(agentsSection()).not.toBeNull();
  const row = panel()!.querySelector('[data-sbc-fixed="agents"]')!;
  expect(row.textContent).toBe('Agents');
  expect(row.closest('[data-sbc-zone]')).toBeNull();
  // It hides; it does not move.
  expect(row.querySelector('.ib-sbc-grip')).toBeNull();
  expect(row.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true');
  expect(panel()!.querySelector('[data-sbc-zone="top"]')!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(panel()!.querySelector('[data-sbc-zone="bottom"]')!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  await rightClick(agentsHeading()!);
  expect(toggles()).toEqual(['logo', 'drafts', 'board', 'reviews', 'starred', 'agents', 'projects', 'copy-prompt', 'help', 'theme']);
});

test.skipIf(!hasDom)('hiding Agents takes the whole section away, saves it, and a reload keeps it; showing puts it back', async () => {
  await act(async () => setInboxAgents([]));
  draw({ projects: PROJECTS as never });
  expect(agentsHeading()).not.toBeNull();
  expect(document.querySelector('[data-agents-add="agent"]')).not.toBeNull();
  await act(async () => openSidebarCustomizer(null));
  await click(panel()!.querySelector('[data-sidebar-switch="agents"]'));
  expect(agentsSection()).toBeNull();
  expect(agentsHeading()).toBeNull();
  expect(document.querySelector('[data-agents-add]')).toBeNull();
  expect(document.querySelector('.ib-side')!.textContent).not.toContain('Agents');
  // Projects and the rest are untouched.
  expect(document.querySelector('.ib-side [data-sidebar-section="projects"]')).not.toBeNull();
  expect(saves.at(-1)).toEqual({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['agents'] });
  // The panel still lists it, switched off: the way back.
  expect(panel()!.querySelector('[data-sidebar-switch="agents"]')!.getAttribute('aria-checked')).toBe('false');

  reload({ projects: PROJECTS as never });
  expect(agentsSection()).toBeNull();
  expect(document.querySelector('.ib-side [data-sidebar-section="projects"]')).not.toBeNull();

  await rightClick(document.querySelector('[data-board-nav]')!);
  await click(document.querySelector('[data-sidebar-toggle="agents"]'));
  expect(agentsHeading()).not.toBeNull();
  expect(saves.at(-1)).toEqual(INBOX_SIDEBAR_DEFAULT);
});

test.skipIf(!hasDom)('a layout saved before Agents was an item shows the section, from the cookie and from the server', async () => {
  await act(async () => setInboxAgents([]));
  stored.set(SIDEBAR_LAYOUT_COOKIE, `${INBOX_SIDEBAR_DEFAULT.top.join(',')};${INBOX_SIDEBAR_DEFAULT.bottom.join(',')};help`);
  draw();
  expect(document.querySelector('[data-help-button]')).toBeNull();
  expect(agentsSection()).not.toBeNull();
  await act(async () => hearSidebarEvent({ top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ['logo'] }, 3));
  expect(document.querySelector('.ib-brand')).toBeNull();
  expect(agentsSection()).not.toBeNull();
});

test.skipIf(!hasDom)('on a phone: the sheet lists Agents, and hidden it is gone from the sidebar there too', async () => {
  window.matchMedia = ((query: string) => ({ media: query, matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  await act(async () => setInboxAgents([]));
  draw({}, drawnSidebarItems({ board: true, reviews: false, usage: false, phone: true }));
  expect(agentsSection()).not.toBeNull();
  await act(async () => openSidebarCustomizer(null));
  expect(panel()!.hasAttribute('data-phone')).toBe(true);
  await click(panel()!.querySelector('[data-sidebar-switch="agents"]'));
  expect(agentsSection()).toBeNull();
  expect(agentsHeading()).toBeNull();
  reload();
  expect(agentsSection()).toBeNull();
});

test.skipIf(!hasDom)('the tour\'s sidebar shows Agents whatever is saved', async () => {
  await act(async () => setInboxAgents([]));
  draw();
  await act(async () => hearSidebarEvent({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['agents'] }, 1));
  expect(agentsSection()).toBeNull();
  draw({ rememberSections: false });
  expect(agentsSection()).not.toBeNull();
});

const starredSection = () => document.querySelector('.ib-side [data-pinned-section]');
const starredHeading = () => document.querySelector('.ib-side [data-sidebar-section="pinned"]');
const projectsHeading = () => document.querySelector('.ib-side [data-sidebar-section="projects"]');
const projectsBody = () => document.querySelector('.ib-side .ib-projs');
const STARRED = [{ thread_id: 't_star', subject: 'A starred thread', project: { id: 'prj_a', name: 'alpha' }, author: { kind: 'agent', host: 'claude-code', session: 's', name: null }, section: 'quiet', unread: false, unseen: 0, read_at: null, resolved_at: null, back_from_archive: false, questions: { open: 0, holds_up: [] } } as unknown as InboxListRow];
const PROJECTS = [{ id: 'prj_a', key: 'alpha-abc123', name: 'alpha', root: '/tmp/alpha', created_at: '2026-10-11T10:00:00.000Z', threads: 1, unread: 0, listed: 1 }];
const WITH_BOTH: Partial<SidebarProps> = { pins: STARRED, projects: PROJECTS as never };

test.skipIf(!hasDom)('the panel lists Starred and Projects between Top and Bottom, both on by default, nothing starred included', async () => {
  // Before the first project there is no Projects section, but the panel still lists it.
  draw();
  expect(projectsHeading()).toBeNull();
  expect(projectsBody()).toBeNull();
  await act(async () => openSidebarCustomizer(null));
  const rows = [...panel()!.querySelectorAll('[data-sbc-fixed]')].map((row) => row.getAttribute('data-sbc-fixed'));
  expect(rows).toEqual(['logo', 'starred', 'projects', 'help', 'theme']);
  draw({ projects: PROJECTS as never });
  expect(projectsHeading()).not.toBeNull();
  for (const id of ['starred', 'projects']) {
    const row = panel()!.querySelector(`[data-sbc-fixed="${id}"]`)!;
    expect(row.textContent).toBe(id === 'starred' ? 'Starred' : 'Projects');
    expect(row.closest('[data-sbc-zone]')).toBeNull();
    expect(row.querySelector('.ib-sbc-grip')).toBeNull();
    expect(row.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true');
  }
});

/** The sidebar's section headings by the name a screen reader says; exactly one each. */
function headingNamed(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.ib-side button.ib-side-sec')].filter((el) => el.textContent?.trim() === name);
  expect([name, found.length]).toEqual([name, 1]);
  return found[0]!;
}

test.skipIf(!hasDom)('with the coordinator switch on, Projects and Coordinators are two names, and each heading folds its own section only', async () => {
  setCoordinatorsForTest(true, []);
  draw();
  expect(projectsHeading()).toBeNull();
  draw({ projects: PROJECTS as never });
  const open = () => ['Projects', 'Coordinators'].map((name) => headingNamed(name).getAttribute('aria-expanded'));
  const bodyOf = (name: string) => document.getElementById(headingNamed(name).getAttribute('aria-controls')!)!;
  expect(open()).toEqual(['true', 'true']);
  expect(bodyOf('Projects').textContent).toContain('alpha');
  expect(bodyOf('Coordinators').textContent).toContain('New coordinator');
  await click(headingNamed('Projects'));
  expect(open()).toEqual(['false', 'true']);
  expect(bodyOf('Projects').textContent).not.toContain('alpha');
  await click(headingNamed('Projects'));
  await click(headingNamed('Coordinators'));
  expect(open()).toEqual(['true', 'false']);
  expect(bodyOf('Coordinators').textContent).not.toContain('New coordinator');
  // What hides the section calls it what its heading does.
  await act(async () => openSidebarCustomizer(null));
  expect(panel()!.querySelector('[data-sbc-fixed="projects"]')!.textContent).toBe('Projects');
  await rightClick(headingNamed('Projects'));
  expect(menu()!.querySelector('[data-sidebar-toggle="projects"]')!.textContent).toBe('Projects');
  act(() => setCoordinatorsForTest(false, []));
  expect(headingNamed('Projects').getAttribute('data-sidebar-section')).toBe('projects');
});

test.skipIf(!hasDom)('hiding Starred or Projects takes the whole section away, heading and all, and a reload keeps it', async () => {
  draw(WITH_BOTH);
  expect(starredHeading()).not.toBeNull();
  expect(starredSection()).not.toBeNull();
  await act(async () => openSidebarCustomizer(null));
  await click(panel()!.querySelector('[data-sidebar-switch="starred"]'));
  expect(starredHeading()).toBeNull();
  expect(starredSection()).toBeNull();
  expect(projectsHeading()).not.toBeNull();
  expect(saves.at(-1)).toEqual({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['starred'] });
  await click(panel()!.querySelector('[data-sidebar-switch="projects"]'));
  expect(projectsHeading()).toBeNull();
  expect(projectsBody()).toBeNull();
  expect(document.querySelector('.ib-side')!.textContent).not.toContain('alpha');
  expect(saves.at(-1)).toEqual({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['starred', 'projects'] });
  reload(WITH_BOTH);
  expect(starredHeading()).toBeNull();
  expect(projectsHeading()).toBeNull();
  await rightClick(document.querySelector('[data-board-nav]')!);
  await click(document.querySelector('[data-sidebar-toggle="projects"]'));
  expect(projectsHeading()).not.toBeNull();
  expect(starredHeading()).toBeNull();
});

test.skipIf(!hasDom)('a layout saved before Starred and Projects were items shows both', async () => {
  stored.set(SIDEBAR_LAYOUT_COOKIE, `${INBOX_SIDEBAR_DEFAULT.top.join(',')};${INBOX_SIDEBAR_DEFAULT.bottom.join(',')};help`);
  draw(WITH_BOTH);
  expect(document.querySelector('[data-help-button]')).toBeNull();
  expect(starredSection()).not.toBeNull();
  expect(projectsHeading()).not.toBeNull();
  await act(async () => hearSidebarEvent({ top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ['logo', 'agents'] }, 3));
  expect(starredSection()).not.toBeNull();
  expect(projectsHeading()).not.toBeNull();
});

test.skipIf(!hasDom)('on a phone: hidden Starred and Projects are gone from the sheet too', async () => {
  window.matchMedia = ((query: string) => ({ media: query, matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  draw(WITH_BOTH, drawnSidebarItems({ board: true, reviews: false, usage: false, phone: true }));
  expect(starredHeading()).not.toBeNull();
  expect(projectsHeading()).not.toBeNull();
  await act(async () => openSidebarCustomizer(null));
  expect(panel()!.hasAttribute('data-phone')).toBe(true);
  await click(panel()!.querySelector('[data-sidebar-switch="starred"]'));
  await click(panel()!.querySelector('[data-sidebar-switch="projects"]'));
  expect(starredHeading()).toBeNull();
  expect(starredSection()).toBeNull();
  expect(projectsHeading()).toBeNull();
  expect(projectsBody()).toBeNull();
});
