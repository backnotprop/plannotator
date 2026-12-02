/**
 * The sidebar's "?" and its Help menu (components/HelpMenu.tsx; the owner's pick, 2026-11-30, option A): the Settings
 * row holds Settings, "?" and light/dark; the menu's rows, in their order, and what each opens; the unread dot (the
 * "What's new in X" notice's rule); a development build without What's new. The phone's bottom sheet is in
 * phoneSidebarSheet.test.tsx, the switch and its migration in sidebarCustomize.test.tsx and core inbox-sidebar.test.ts,
 * focus going back to "?" in tests/e2e/inbox-sidebar-help.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SidebarProps } from './components/Sidebar';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { whatsNewRelease } = await import('./components/HelpMenu');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

let root: Root | null = null;
let host: HTMLElement | null = null;
const calls: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  calls.length = 0;
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  resetStorageBackend();
});

function draw(over: Partial<SidebarProps> = {}) {
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
  }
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
          onInbox={() => {}}
          onProject={() => {}}
          onSettings={() => calls.push('settings')}
          onUpdate={() => {}}
          onWhatsNew={(version) => calls.push(`whats-new ${version}`)}
          onShortcuts={() => calls.push('shortcuts')}
          onTour={() => calls.push('tour')}
          onFeedback={(tab) => calls.push(`feedback ${tab}`)}
          {...over}
        />
      </SidebarProvider>,
    ),
  );
}
const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const openMenu = async () => act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
const items = () => [...document.querySelectorAll('[data-help-menu] [data-help-item]')].map((el) => el.getAttribute('data-help-item'));
const pick = async (item: string) => {
  await openMenu();
  await act(async () => one<HTMLElement>(`[data-help-menu] [data-help-item="${item}"]`)!.click());
  // The menu closes first; a dialog opens once it has (focus back on "?").
  await act(async () => await new Promise((done) => setTimeout(done, 50)));
};

test.skipIf(!hasDom)('the Settings row is Settings, "?" named Help, then light/dark; no Feedback row and no keyboard button', () => {
  draw();
  const row = one('.ib-setrow')!;
  const parts = [...row.querySelectorAll('button')].map((b) => (b.hasAttribute('data-help-button') ? `? (${b.getAttribute('aria-label')})` : b.hasAttribute('data-theme-toggle') ? 'theme' : b.textContent));
  expect(parts).toEqual(['Settings', '? (Help)', 'theme']);
  // Only that the old row is gone: nothing here sends (the preload points PLANNOTATOR_FEEDBACK_URL at a closed port).
  expect(one('[data-feedback-nav], [data-shortcut-map-button]')).toBeNull();
  expect([...document.querySelectorAll('.ib-side-foot button')].some((b) => b.textContent === 'Feedback')).toBe(false);
});

test.skipIf(!hasDom)('the menu, in order: What\'s new with its release, Keyboard shortcuts with its key, Take the tour, Docs; Feedback, Common questions; Connect agent; the version line', async () => {
  draw();
  await openMenu();
  const menu = one('[data-help-menu]')!;
  expect(menu.getAttribute('role')).toBe('menu');
  expect(menu.getAttribute('aria-label')).toBe('Help');
  expect(items()).toEqual(['whats-new', 'shortcuts', 'tour', 'docs', 'feedback', 'questions', 'connect']);
  expect(menu.querySelector('[data-help-item="whats-new"] .ib-pmi-n')!.textContent).toBe('0.29.8');
  expect(menu.querySelector('[data-help-item="shortcuts"] kbd')!.getAttribute('data-keycap')).toBe('?');
  // Three lines: before Feedback, before the Connect agent pill (helpMenuConnect.test.tsx), and before the version.
  const kids = [...menu.children].map((el) => el.getAttribute('data-help-item') ?? (el.getAttribute('role') === 'separator' ? '—' : el.hasAttribute('data-help-version') ? 'version' : null)).filter(Boolean);
  expect(kids).toEqual(['whats-new', 'shortcuts', 'tour', 'docs', '—', 'feedback', 'questions', '—', 'connect', '—', 'version']);
  expect(menu.querySelector('[data-help-version]')!.textContent).toBe('Plannotator 0.29.8');
  const docs = menu.querySelector<HTMLAnchorElement>('[data-help-item="docs"]')!;
  expect(docs.href).toBe('https://plannotator.ai/docs/reference/inbox/');
  expect(docs.target).toBe('_blank');
  expect(docs.rel).toContain('noopener');
});

test.skipIf(!hasDom)('each row opens what it opened before: What\'s new, the map, the tour, Feedback on Message, Feedback on Common questions', async () => {
  draw();
  for (const item of ['whats-new', 'shortcuts', 'tour', 'feedback', 'questions']) await pick(item);
  expect(calls).toEqual(['whats-new 0.29.8', 'shortcuts', 'tour', 'feedback message', 'feedback questions']);
});

test.skipIf(!hasDom)('a dialog opened from the menu opens with focus on "?", so closing it lands there (the dialog gives focus back to its opener)', async () => {
  const where: string[] = [];
  const at = (name: string) => () => where.push(`${name}: ${document.activeElement?.hasAttribute('data-help-button') ? '?' : (document.activeElement?.tagName ?? 'none')}`);
  draw({ onShortcuts: at('shortcuts'), onFeedback: (tab) => at(`feedback ${tab}`)() });
  for (const item of ['shortcuts', 'feedback', 'questions']) await pick(item);
  expect(where).toEqual(['shortcuts: ?', 'feedback message: ?', 'feedback questions: ?']);
});

test.skipIf(!hasDom)('a pick still waiting when the menu is opened again is dropped: it never opens on a later close', async () => {
  draw();
  await openMenu();
  // Feedback picked, and the menu opened again before its close ended.
  act(() => one<HTMLElement>('[data-help-menu] [data-help-item="feedback"]')!.click());
  act(() => one<HTMLButtonElement>('[data-help-button]')!.click());
  await act(async () => await new Promise((done) => setTimeout(done, 50)));
  expect(one('[data-help-menu]')).not.toBeNull();
  // The next close (here the "?" again) opens nothing.
  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  await act(async () => await new Promise((done) => setTimeout(done, 50)));
  expect(one('[data-help-menu]')).toBeNull();
  expect(calls).toEqual([]);
});

test.skipIf(!hasDom)('What\'s new and Take the tour: what they open keeps the focus it takes; the menu never pulls it back to "?"', async () => {
  const outside = document.createElement('button');
  document.body.appendChild(outside);
  // As the page or the tour's card takes focus once it is drawn (an effect, after the click), before the menu has closed.
  const takeFocus = () => void setTimeout(() => outside.focus(), 0);
  draw({ onWhatsNew: takeFocus, onTour: takeFocus });
  for (const item of ['whats-new', 'tour']) {
    await pick(item);
    expect(`${item}: ${document.activeElement === outside ? 'page' : document.activeElement?.hasAttribute('data-help-button') ? '?' : (document.activeElement?.tagName ?? 'none')}`).toBe(`${item}: page`);
    outside.blur();
  }
  // What opens takes no focus (the What's new page today: the sidebar stays beside it): focus is back on "?", never lost.
  draw({ onWhatsNew: () => {} });
  await pick('whats-new');
  expect(document.activeElement?.hasAttribute('data-help-button')).toBe(true);
});

test.skipIf(!hasDom)('no tour on this Inbox, or a development build: those rows are not offered', async () => {
  draw({ onTour: undefined, version: 'dev' });
  await openMenu();
  expect(items()).toEqual(['shortcuts', 'docs', 'feedback', 'questions', 'connect']);
  expect(one('[data-help-version]')!.textContent).toBe('Plannotator dev');
});

test.skipIf(!hasDom)('the dot: on "?" and on What\'s new while the "What\'s new in X" notice above shows; the row\'s name stays "What\'s new in X"', async () => {
  draw();
  expect(one('[data-help-dot]')).toBeNull();
  draw({ updated: '0.29.8' });
  // The notice and the dot together.
  expect(one('[data-whats-new-link]')).not.toBeNull();
  expect(one('[data-help-dot]')).not.toBeNull();
  expect(one('[data-help-button]')!.getAttribute('aria-label')).toBe("Help, what's new in 0.29.8");
  await openMenu();
  expect(one('[data-help-item="whats-new"] .ib-help-rowdot')).not.toBeNull();
  // The row's name never says the notes are unread (the dot goes once they are looked at: helpMenuDotSeen.test.tsx).
  expect(one('[data-help-item="whats-new"]')!.getAttribute('aria-label')).toBe("What's new in 0.29.8");
  // A newer update known: the notice gives way to the Update button, and the dot goes with it.
  draw({ updated: '0.29.8', update: { state: 'available', version: '0.29.9' } as SidebarProps['update'] });
  expect(one('[data-whats-new-link]')).toBeNull();
  expect(one('[data-help-dot]')).toBeNull();
  expect(one('[data-help-button]')!.getAttribute('aria-label')).toBe('Help');
});

test.skipIf(!hasDom)('a sidebar drawn without Feedback (the tour\'s): no "?", and light/dark stays', () => {
  draw({ onFeedback: undefined });
  expect(one('[data-help-button]')).toBeNull();
  expect(one('.ib-setrow [data-theme-toggle]')).not.toBeNull();
});

test('What\'s new opens this run\'s update, else the running release; a development build has none', () => {
  expect(whatsNewRelease('0.29.8', '0.29.8')).toBe('0.29.8');
  expect(whatsNewRelease(null, '0.29.8')).toBe('0.29.8');
  expect(whatsNewRelease(null, 'dev')).toBeNull();
  expect(whatsNewRelease(null, '0.29.8-dev.3')).toBeNull();
  expect(whatsNewRelease('0.29.9', 'dev')).toBe('0.29.9');
});
