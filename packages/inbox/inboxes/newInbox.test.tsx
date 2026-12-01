/**
 * New Inbox's ways in with one Inbox (the owner's picks, 2026-11-30): the sidebar header's + (hidden at rest, shown on
 * hover and while focus is in the row, always in the tab order), the one-time tip under the header, and New Inbox in
 * the "?" menu. Each opens the Inboxes card at New Inbox with its name field focused. With two Inboxes there is no +.
 *
 * The failures this catches: a + that is always shown, or hidden in a way the keyboard and screen readers cannot reach
 * (display: none, visibility, aria-hidden); a + or menu row that opens the card's list instead of New Inbox, or leaves
 * focus behind; the tip shown twice on a load, with other words, while another one-time thing is up, when the page
 * was not offered it, or with two Inboxes; the card opened before the tip not retiring it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_FIRST_ID, type InboxWithWaits } from '@plannotator/core/inbox-inboxes';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { learnInboxes, setInboxesOn } = (hasDom ? await import('./current') : {}) as typeof import('./current');
// The feature on for this file (config.json `inboxMultipleInboxes`, said by the settings answer); off is switchOff.test.tsx.
if (hasDom) setInboxesOn(true);
const tip = (hasDom ? await import('./newInbox') : {}) as typeof import('./newInbox');
const { noteOneTimeDialogShown, resetOneTimeDialogShownForTests } = (hasDom ? await import('../reveal') : {}) as typeof import('../reveal');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const AT = '2026-11-30T09:00:00.000Z';
const FIRST: InboxWithWaits = { id: INBOX_FIRST_ID, name: 'Inbox', colour: 'violet', order: 0, created_at: AT, waiting: 0, new: 0, top: null, tab: 0 };
const HOME: InboxWithWaits = { id: 'box_01M8PV5Z31XYPWTBAVWNMJYG2W', name: 'Home lab', colour: 'teal', order: 1, created_at: AT, waiting: 0, new: 0, top: null, tab: 0 };

let root: Root | null = null;
let host: HTMLElement | null = null;
const posted: Record<string, unknown>[] = [];
let tipAnswer = true;
const savedFetch = globalThis.fetch;
const savedTimes = { ...(tip?.NEW_INBOX_TIP_TIMES ?? {}) };
const style = hasDom ? document.createElement('style') : null;

beforeEach(() => {
  if (!hasDom) return;
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  Object.assign(tip.NEW_INBOX_TIP_TIMES, { settleMs: 5, recheckMs: 5, leaveMs: 5 });
  tip.resetNewInboxTipForTests();
  resetOneTimeDialogShownForTests();
  tipAnswer = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (init?.method === 'POST') posted.push(body);
    if (String(input) === '/api/inbox/reveal') return Response.json({ show: body.used ? false : tipAnswer, reveal: { next: null }, board: { on: false } });
    return Response.json({ ok: true });
  }) as typeof fetch;
  // The window's own rules for the + (inboxes.css), so its computed look is the real one.
  style!.textContent = readFileSync(new URL('./inboxes.css', import.meta.url), 'utf8');
  document.head.appendChild(style!);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  style!.remove();
  posted.length = 0;
  globalThis.fetch = savedFetch;
  Object.assign(tip.NEW_INBOX_TIP_TIMES, savedTimes);
  resetStorageBackend();
});

/** The App's offer of the tip (its due and its gates), as App passes it. */
function Offer({ due }: { due: boolean }) {
  tip.useNewInboxTipHost(due);
  return null;
}

function draw(list: InboxWithWaits[], due = false) {
  act(() => learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list } }));
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() =>
    root!.render(
      <SidebarProvider>
        <Offer due={due} />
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
          onSettings={() => {}}
          onUpdate={() => {}}
          onWhatsNew={() => {}}
          onShortcuts={() => {}}
          onTour={() => {}}
          onFeedback={() => {}}
        />
      </SidebarProvider>,
    ),
  );
}

async function settle(ms = 0) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }
}

const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const plus = () => one<HTMLButtonElement>('[data-sidebar-item="logo"] [data-ibx-plus]');
const card = () => one('[data-ibx-card]');
const nameField = () => one<HTMLInputElement>('[data-ibx-card] [data-ibx-new] input[aria-label="New Inbox"]');
const tipCard = () => one('[data-new-inbox-tip]');
const claims = () => posted.filter((body) => body.id === 'inboxes_tip' && !body.used);

test.skipIf(!hasDom)('one Inbox: the wordmark, and a + hidden at rest that is still a named button in the tab order', async () => {
  draw([FIRST]);
  await settle();
  const head = one('[data-sidebar-item="logo"]')!;
  expect(head.querySelector('b')!.textContent).toBe('Plannotator');
  const button = plus()!;
  expect(button).not.toBeNull();
  expect(button.tagName).toBe('BUTTON');
  expect(button.getAttribute('aria-label')).toBe('New Inbox');
  // Reachable: no aria-hidden, not disabled, not taken out of the tab order, not display: none or visibility: hidden.
  expect(button.closest('[aria-hidden="true"], [inert], [hidden]')).toBeNull();
  expect(button.disabled).toBe(false);
  expect(button.tabIndex).toBeGreaterThanOrEqual(0);
  const rest = getComputedStyle(button);
  expect(rest.display).not.toBe('none');
  expect(rest.visibility).not.toBe('hidden');
  expect(rest.opacity).toBe('0');
  // Focus in the row shows it (the keyboard's way to it).
  act(() => button.focus());
  expectFocusOn(button);
  expect(getComputedStyle(button).opacity).toBe('1');
});

test.skipIf(!hasDom)("the + shows on the row's hover (a pointer that hovers), never at rest", () => {
  // The rule as the browser applies it: hover of the row, inside (hover: hover), so a touch screen keeps it hidden.
  const rules = [...style!.sheet!.cssRules];
  const media = rules.filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && /\(hover:\s*hover\)/.test(rule.media.mediaText));
  const hover = media.flatMap((rule) => [...rule.cssRules]).find((rule) => /\.ib-brand:hover > \.ib-ibx-plus/.test(rule.cssText));
  expect(hover?.cssText).toMatch(/opacity:\s*1/);
  const outside = rules.find((rule) => !(rule instanceof CSSMediaRule) && /\.ib-brand:hover > \.ib-ibx-plus/.test(rule.cssText));
  expect(outside).toBeUndefined();
});

test.skipIf(!hasDom)('pressing the + opens the card at New Inbox with its name field focused', async () => {
  draw([FIRST]);
  await settle();
  await act(async () => plus()!.click());
  await settle(10);
  expect(card()).not.toBeNull();
  expect(nameField()).not.toBeNull();
  expectFocusOn(nameField(), 'the name field');
});

test.skipIf(!hasDom)('"?" → New Inbox opens the card at New Inbox with its name field focused', async () => {
  draw([FIRST]);
  await settle();
  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  const row = one<HTMLElement>('[data-help-menu] [data-help-item="new-inbox"]')!;
  expect(row.textContent).toBe('New Inbox');
  await act(async () => row.click());
  await settle(20);
  expect(one('[data-help-menu]')).toBeNull();
  expect(card()).not.toBeNull();
  expectFocusOn(nameField(), 'the name field');
});

test.skipIf(!hasDom)('two Inboxes: no +; the header is the name with the switch arrow; "?" still has New Inbox', async () => {
  draw([FIRST, HOME], true);
  await settle(20);
  expect(plus()).toBeNull();
  expect(one('[data-ibx-head] .ib-ibx-chev')).not.toBeNull();
  expect(tipCard()).toBeNull();
  expect(claims()).toHaveLength(0);
  await act(async () => one<HTMLButtonElement>('[data-help-button]')!.click());
  await act(async () => one<HTMLElement>('[data-help-menu] [data-help-item="new-inbox"]')!.click());
  await settle(20);
  expectFocusOn(nameField(), 'the name field');
});

test.skipIf(!hasDom)('the tip: once, in its words, under the header; its close takes it away for the load', async () => {
  draw([FIRST], true);
  await settle(20);
  expect(tipCard()!.textContent).toBe('Want a separate Inbox? Add one here.');
  expect(claims()).toHaveLength(1);
  // While it points at the +, the + shows.
  expect(getComputedStyle(plus()!).opacity).toBe('1');
  await act(async () => one<HTMLButtonElement>('[data-new-inbox-tip-close]')!.click());
  await settle(20);
  expect(tipCard()).toBeNull();
  // Drawn again on this load (the sidebar closed and opened): not shown, not asked again.
  act(() => root!.unmount());
  root = createRoot(host!);
  draw([FIRST], true);
  await settle(20);
  expect(tipCard()).toBeNull();
  expect(claims()).toHaveLength(1);
});

test.skipIf(!hasDom)('the tip goes when the + is pressed, and the card opens at New Inbox', async () => {
  draw([FIRST], true);
  await settle(20);
  expect(tipCard()).not.toBeNull();
  await act(async () => plus()!.click());
  await settle(20);
  expect(tipCard()).toBeNull();
  expectFocusOn(nameField(), 'the name field');
});

test.skipIf(!hasDom)('the tip: not when the page was not offered it, not while another one-time thing showed on this load, not on a no', async () => {
  draw([FIRST], false);
  await settle(20);
  expect(tipCard()).toBeNull();
  expect(claims()).toHaveLength(0);
  noteOneTimeDialogShown();
  draw([FIRST], true);
  await settle(20);
  expect(tipCard()).toBeNull();
  expect(claims()).toHaveLength(0);
});

test.skipIf(!hasDom)('the Inbox says no (shown before, or a second Inbox was ever made): no tip', async () => {
  tipAnswer = false;
  draw([FIRST], true);
  await settle(20);
  expect(claims()).toHaveLength(1);
  expect(tipCard()).toBeNull();
});

test.skipIf(!hasDom)('the card opened before the tip ever showed retires it (used), once', async () => {
  Object.assign(tip.NEW_INBOX_TIP_TIMES, { settleMs: 10_000 });
  draw([FIRST], true);
  await settle();
  await act(async () => plus()!.click());
  await settle(10);
  expect(posted.filter((body) => body.id === 'inboxes_tip' && body.used === true)).toHaveLength(1);
  expect(tipCard()).toBeNull();
});
