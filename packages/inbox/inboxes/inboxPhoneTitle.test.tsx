/**
 * Multiple Inboxes on a phone: tapping the list's title raises the Inboxes sheet, also when the Inboxes arrive after
 * the title is drawn (the first list read lands after the first render, as it always does on a fresh page).
 *
 * The failure this catches: the title's tap wired only at the first render, before the Inboxes were known, so on a
 * phone the sheet never opened.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_FIRST_ID } from '@plannotator/core/inbox-inboxes';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxPhoneTitle } = (hasDom ? await import('./InboxPhone') : {}) as typeof import('./InboxPhone');
const { learnInboxes, setInboxesOn } = (hasDom ? await import('./current') : {}) as typeof import('./current');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
// The feature on for this file (config.json `inboxMultipleInboxes`, said by the settings answer); off is switchOff.test.tsx.
if (hasDom) setInboxesOn(true);

/** The list header's title as InboxList draws it (refresh on the name, ↻ inside the button, the mark slot first). */
function Title({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className="ib-lhead">
      <h1 className="ib-lhead-h">
        <button type="button" className="ib-lhead-title" data-list-refresh="" onClick={onRefresh}>
          <span className="ib-lhead-mark">
            <InboxPhoneTitle />
          </span>
          <span className="ib-lhead-tt">Inbox</span>
          <span className="ib-lhead-ic" data-list-refresh-icon="" />
        </button>
      </h1>
    </div>
  );
}

const AT = '2026-11-30T09:00:00.000Z';
/** The first list read's Inboxes (one Inbox). */
const learnOne = () => act(() => learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [{ id: INBOX_FIRST_ID, name: 'Inbox', colour: 'violet', order: 0, created_at: AT, waiting: 0, new: 0, top: null, tab: 0 }] } }));

async function renderDesk(open: boolean, known = true) {
  let refreshed = 0;
  if (known) learnOne();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider open={open} onOpenChange={() => {}}>
        <Title onRefresh={() => void (refreshed += 1)} />
      </SidebarProvider>,
    ),
  );
  await settle();
  return () => refreshed;
}

// First in the file: the Inboxes are module state, not known until a test learns them.
test.skipIf(!hasDom)('sidebar closed, the Inboxes not known yet (first read out, or an older Inbox): no chevron, the ↻ stays; it comes once they are', async () => {
  await renderDesk(false, false);
  expect(host!.querySelector('[data-ibx-chevron]')).toBeNull();
  expect(host!.querySelector('[data-ibx-desk-title]')).toBeNull();
  expect(host!.querySelector('.ib-lhead-h > .ib-ibx-dwrap')).toBeNull();
  learnOne();
  await settle();
  expect(host!.querySelector('h1 > .ib-ibx-dwrap > [data-ibx-chevron]')).not.toBeNull();
});

test.skipIf(!hasDom)('sidebar closed: the chevron after the name opens the card; the name still refreshes and opens nothing', async () => {
  const refreshed = await renderDesk(false);
  const chevron = host!.querySelector<HTMLButtonElement>('h1 > .ib-ibx-dwrap > [data-ibx-chevron]')!;
  expect(chevron).not.toBeNull();
  // Beside the title's button, never inside it (a button in a button).
  expect(chevron.closest('[data-list-refresh]')).toBeNull();
  await act(async () => host!.querySelector<HTMLElement>('[data-list-refresh]')!.click());
  await settle();
  expect(refreshed()).toBe(1);
  expect(host!.querySelector('[data-ibx-card]')).toBeNull();
  chevron.focus();
  await act(async () => chevron.click());
  await settle();
  expect(host!.querySelector('[data-ibx-card]')).not.toBeNull();
  expect(refreshed()).toBe(1);
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(host!.querySelector('[data-ibx-card]')).toBeNull();
  expectFocusOn(chevron);
});

test.skipIf(!hasDom)('sidebar open: no chevron; the title is as before', async () => {
  await renderDesk(true);
  expect(host!.querySelector('[data-ibx-chevron]')).toBeNull();
  expect(host!.querySelector('[data-ibx-desk-title]')).toBeNull();
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const restore: (() => void)[] = [];

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const undo of restore.splice(0).reverse()) undo();
});

async function settle() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** A phone: 390 px wide, and the width query matching it. */
function phone() {
  const width = window.innerWidth;
  const matchMedia = window.matchMedia;
  (window as { innerWidth: number }).innerWidth = 390;
  window.matchMedia = ((query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  restore.push(() => {
    (window as { innerWidth: number }).innerWidth = width;
    window.matchMedia = matchMedia;
  });
}

test.skipIf(!hasDom)('the title opens the Inboxes sheet when the Inboxes arrive after the title is drawn', async () => {
  phone();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  // The list's title as InboxList draws it, with the Inboxes not read yet.
  act(() =>
    root!.render(
      <SidebarProvider>
        <button type="button" className="ib-lhead-title">
          <span>Inbox</span>
          <InboxPhoneTitle />
        </button>
      </SidebarProvider>,
    ),
  );
  await settle();
  const at = '2026-11-30T09:00:00.000Z';
  act(() =>
    learnInboxes({
      inboxes: {
        current: INBOX_FIRST_ID,
        list: [
          { id: INBOX_FIRST_ID, name: 'Client work', colour: 'amber', order: 0, created_at: at, waiting: 1, new: 0, top: null, tab: 1 },
          { id: 'box_01M8PV5Z31XYPWTBAVWNMJYG2W', name: 'Open source', colour: 'green', order: 1, created_at: at, waiting: 0, new: 0, top: null, tab: 0 },
        ],
      },
    }),
  );
  await settle();
  expect(document.querySelector('[data-ibx-sheet]')).toBeNull();
  await act(async () => host!.querySelector<HTMLElement>('.ib-lhead-title')!.click());
  await settle();
  const sheet = document.querySelector('[data-ibx-sheet]');
  expect(sheet).not.toBeNull();
  expect([...sheet!.querySelectorAll('[data-ibx-row]')].map((row) => row.textContent)).toEqual([expect.stringContaining('Client work'), expect.stringContaining('Open source')]);
});
