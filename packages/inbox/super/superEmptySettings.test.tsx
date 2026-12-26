/**
 * A super thread with no events yet (an app thread just made, a quiet GitHub one) has no thread, so no top line and no
 * row ⋯: its settings must still open, from its sidebar row's right-click menu (SuperSection.tsx) and from the list's
 * empty state when its row is pressed (SuperEmpty.tsx, through ListFilterEmpty). What this catches: a super thread
 * whose settings cannot be reached at all; "No threads match" (with Clear filters as the only way on) said for a super
 * thread that simply has brought nothing yet; that empty state shown while the switch is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { SuperSection, setSuperGroupOpen } = (hasDom ? await import('./SuperSection') : {}) as typeof import('./SuperSection');
const { SuperDialogHost } = (hasDom ? await import('./SuperDialogHost') : {}) as typeof import('./SuperDialogHost');
const { closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { ListFilterEmpty } = (hasDom ? await import('../components/ListFilter') : {}) as typeof import('../components/ListFilter');
const { NO_LIST_FILTER, resetListFilterForTests, writeListFilter } = (hasDom ? await import('../listFilter') : {}) as typeof import('../listFilter');
const { setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');

const STRIPE = 'sch_01M9SUPEREMPTY000000000ST';
const now = new Date().toISOString();
const RECORD = { id: STRIPE, name: 'Stripe payouts', enabled: true, reach: 'every', grouping: 'per_item', created_at: now, updated_at: now, triggers: [{ kind: 'composio', toolkit: 'stripe', toolkit_name: 'Stripe', triggers: ['STRIPE_PAYOUT_PAID'] }] };
const stored = new Map<string, string>();
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  resetSuperStoreForTests();
  writeListFilter(NO_LIST_FILTER);
  resetListFilterForTests();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/composio/')) return Response.json({ toolkits: [], triggers: [], error: null, error_code: null });
    if (path.includes('/events') || path.includes('/quiet')) return Response.json({ items: [], next: null });
    // Its record, and no counts: it has had no event at all.
    if (path.startsWith('/api/inbox/super')) return Response.json({ super: [RECORD], counts: {}, sources: { github: { connected: true, state: 'ok', via: 'gh' } }, modes: ['every', 'needs_me'] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  closeSuperDialog();
  globalThis.fetch = savedFetch;
  adoptSuperOn(false);
  writeListFilter(NO_LIST_FILTER);
  resetStorageBackend();
});

const settle = async (ms = 30) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function draw(node: ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
/** The dialog loads on first use, which takes longer than `settle` on a busy machine. */
const settingsOpenFor = async () => {
  for (let i = 0; i < 200 && !$('[data-super-name]'); i++) await settle(10);
  return $<HTMLInputElement>('[data-super-name]')?.value ?? null;
};

test.skipIf(!hasDom)('a super thread with no events opens its settings from its sidebar row’s right-click menu', async () => {
  adoptSuperOn(true);
  setSuperGroupOpen(true);
  await draw(
    <>
      <SuperSection rows={[]} pick={(go) => go} phone={false} />
      <SuperDialogHost />
    </>,
  );
  const row = $(`[data-super-row="${STRIPE}"]`);
  expect(row).not.toBeNull();
  await act(async () => void row!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 200 })));
  await settle();
  const item = $(`[data-super-menu="${STRIPE}"] [data-row-action="super-settings"]`);
  expect(item?.textContent).toContain('Stripe payouts settings');
  await act(async () => item!.click());
  await settle();
  expect(await settingsOpenFor()).toBe('Stripe payouts');
});

test.skipIf(!hasDom)('its row pressed with nothing to show: the list says nothing came from it yet, and Settings opens them', async () => {
  adoptSuperOn(true);
  writeListFilter({ ...NO_LIST_FILTER, supers: [STRIPE] });
  await draw(
    <>
      <ListFilterEmpty onClear={() => {}} />
      <SuperDialogHost />
    </>,
  );
  expect($(`[data-super-empty="${STRIPE}"]`)?.textContent).toContain('Nothing from Stripe payouts yet');
  expect($('[data-list-filter-empty]')).toBeNull();
  await act(async () => $('[data-super-empty-settings]')!.click());
  await settle();
  expect(await settingsOpenFor()).toBe('Stripe payouts');
});

test.skipIf(!hasDom)('with the switch off, or another pick beside it, the filter’s own “No threads match” stays', async () => {
  writeListFilter({ ...NO_LIST_FILTER, supers: [STRIPE] });
  await draw(<ListFilterEmpty onClear={() => {}} />);
  expect($('[data-super-empty]')).toBeNull();
  expect($('[data-list-filter-empty]')).not.toBeNull();
  act(() => adoptSuperOn(true));
  act(() => writeListFilter({ ...NO_LIST_FILTER, supers: [STRIPE], notSeen: true }));
  await settle();
  expect($('[data-super-empty]')).toBeNull();
  expect($('[data-list-filter-empty]')).not.toBeNull();
});
