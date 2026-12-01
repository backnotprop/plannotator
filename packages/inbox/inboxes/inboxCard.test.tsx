/**
 * Multiple Inboxes: the sidebar header's card. It opens from the header, lists every Inbox with what waits in it,
 * switches the window, makes a new Inbox and lands in it, renames and deletes (asked twice) in Edit Inboxes…, moves a
 * thread from its ⋯ menu, and is reachable by keyboard with focus back on the header when it closes.
 *
 * The failures this catches: a switch that does not read the list again or does not move the address, a new Inbox
 * the window does not land in, a delete on one click, a move posting the wrong Inbox, the card a dead end for the
 * keyboard, focus lost on close.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Menu } from '@base-ui/react/menu';
import { INBOX_FIRST_ID, type InboxWithWaits } from '@plannotator/core/inbox-inboxes';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxSwitcher, MoveToInboxItem, MoveToInboxList } = (hasDom ? await import('./InboxSwitcher') : {}) as typeof import('./InboxSwitcher');
const { learnInboxes, registerInboxListReader, currentInbox, setInboxesOn } = (hasDom ? await import('./current') : {}) as typeof import('./current');

const OPEN_SOURCE = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const PERSONAL = 'box_01M8PV5Z31H3K1Z5NW7696ZYG1';
const MADE = 'box_01M8PV5Z3116FB4X1V7SVBJWHE';
const at = '2026-11-30T09:00:00.000Z';
const LIST: InboxWithWaits[] = [
  { id: INBOX_FIRST_ID, name: 'Client work', colour: 'amber', order: 0, created_at: at, waiting: 1, new: 2, top: "Bob Tully's rollback notes", tab: 3 },
  { id: OPEN_SOURCE, name: 'Open source', colour: 'green', order: 1, created_at: at, waiting: 0, new: 1, top: null, tab: 1 },
  { id: PERSONAL, name: 'Personal', colour: 'blue', order: 2, created_at: at, waiting: 0, new: 0, top: null, tab: 0 },
];

let root: Root | null = null;
let host: HTMLElement | null = null;
const posted: { path: string; body: Record<string, unknown> }[] = [];
let reads = 0;
const savedFetch = globalThis.fetch;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  posted.length = 0;
  reads = 0;
  registerInboxListReader(null);
  setInboxesOn(false);
  globalThis.fetch = savedFetch;
  window.history.replaceState(null, '', '/');
});

async function settle() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(node: React.ReactNode) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (init?.method === 'POST') posted.push({ path, body });
    if (path === '/api/inbox/inboxes' && init?.method === 'POST') return Response.json({ inbox: { id: MADE, name: body.name, colour: body.colour, order: 3, created_at: at } }, { status: 201 });
    return Response.json({ ok: true });
  }) as typeof fetch;
  // The feature on (config.json `inboxMultipleInboxes`, said by the settings answer).
  act(() => void setInboxesOn(true));
  act(() => learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: LIST } }));
  registerInboxListReader(() => {
    reads += 1;
  });
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  await settle();
}

const head = () => host!.querySelector<HTMLButtonElement>('[data-ibx-head]')!;
const card = () => host!.querySelector<HTMLElement>('[data-ibx-card]');
async function press(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
}
async function key(el: Element, name: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });
  await settle();
}
async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('the header names the Inbox in view; the card lists every Inbox with what waits in it', async () => {
  await render(<InboxSwitcher />);
  expect(head().textContent).toContain('Client work');
  expect(card()).toBeNull();
  await press(head());
  const rows = [...card()!.querySelectorAll('[data-ibx-row]')];
  expect(rows.map((row) => row.getAttribute('data-ibx-row'))).toEqual([INBOX_FIRST_ID, OPEN_SOURCE, PERSONAL]);
  expect(rows[0]!.textContent).toContain('1 waiting on you · 2 new');
  expect(rows[0]!.textContent).toContain("Bob Tully's rollback notes");
  expect(rows[0]!.getAttribute('aria-current')).toBe('true');
  expect(rows[1]!.textContent).toContain('1 new');
  expect(rows[2]!.textContent).toContain('Nothing new');
});

test.skipIf(!hasDom)('picking an Inbox switches the window: the list is read again and the address names it', async () => {
  await render(<InboxSwitcher />);
  await press(head());
  await press(card()!.querySelector(`[data-ibx-row="${OPEN_SOURCE}"]`)!);
  expect(currentInbox()).toBe(OPEN_SOURCE);
  expect(reads).toBe(1);
  expect(new URL(window.location.href).searchParams.get('inbox')).toBe(OPEN_SOURCE);
  expect(card()).toBeNull();
  expect(head().textContent).toContain('Open source');
});

test.skipIf(!hasDom)('New Inbox makes one with its name and colour and the window lands in it', async () => {
  await render(<InboxSwitcher />);
  await press(head());
  await press(card()!.querySelector('[data-ibx-new-open]')!);
  const field = card()!.querySelector<HTMLInputElement>('input[aria-label="New Inbox"]')!;
  expectFocusOn(field, 'the name field');
  expect(card()!.querySelector<HTMLButtonElement>('[data-ibx-create]')!.disabled).toBe(true);
  await type(field, 'Home lab');
  await press(card()!.querySelector('[data-ibx-colour="teal"]')!);
  await press(card()!.querySelector('[data-ibx-create]')!);
  expect(posted.find((write) => write.path === '/api/inbox/inboxes')?.body).toMatchObject({ name: 'Home lab', colour: 'teal' });
  expect(currentInbox()).toBe(MADE);
  expect(reads).toBe(1);
});

test.skipIf(!hasDom)('Edit Inboxes… renames, and deletes only on the second click; the first Inbox has no delete', async () => {
  await render(<InboxSwitcher />);
  await press(head());
  await press(card()!.querySelector('[data-ibx-edit-open]')!);
  expect(card()!.querySelector(`[data-ibx-edit="${INBOX_FIRST_ID}"] [data-ibx-delete]`)).toBeNull();
  const name = card()!.querySelector<HTMLInputElement>(`[data-ibx-edit="${OPEN_SOURCE}"] input`)!;
  await type(name, 'Open source work');
  await key(name, 'Enter');
  expect(posted.find((write) => write.path === `/api/inbox/inboxes/${OPEN_SOURCE}`)?.body).toMatchObject({ name: 'Open source work' });
  const del = card()!.querySelector<HTMLButtonElement>(`[data-ibx-edit="${PERSONAL}"] [data-ibx-delete]`)!;
  await press(del);
  expect(posted.some((write) => write.body.deleted === true)).toBe(false);
  expect(del.textContent).toBe('Delete? Click again');
  await press(del);
  expect(posted.find((write) => write.body.deleted === true)?.path).toBe(`/api/inbox/inboxes/${PERSONAL}`);
});

test.skipIf(!hasDom)('Move to Inbox… posts the Inbox picked; the one it is in posts nothing', async () => {
  await render(
    <Menu.Root open modal={false}>
      <Menu.Portal>
        <Menu.Positioner>
          <Menu.Popup>
            <MoveToInboxList threadId="msg_01M8PV5Z2ZVNPE5KW578EEMEAZ" onBack={() => {}} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>,
  );
  await press(document.querySelector(`[data-move-inbox="${INBOX_FIRST_ID}"]`)!);
  expect(posted).toHaveLength(0);
  await press(document.querySelector(`[data-move-inbox="${PERSONAL}"]`)!);
  expect(posted[0]).toMatchObject({ path: '/api/inbox/threads/msg_01M8PV5Z2ZVNPE5KW578EEMEAZ/inbox', body: { inbox: PERSONAL } });
});

test.skipIf(!hasDom)("Move to Inbox… is offered on this computer's threads, not on a linked computer's", async () => {
  const { rememberMachine } = await import('../inboxUrl');
  const FAR = 'msg_01M8PV5Z31Q72C0M9245HGGRKZ';
  rememberMachine([FAR], 'ibx_01M8PV5Z31W8RT1FMC7ZMNGESQ');
  await render(
    <Menu.Root open modal={false}>
      <Menu.Portal>
        <Menu.Positioner>
          <Menu.Popup>
            <span data-here="">
              <MoveToInboxItem threadId="msg_01M8PV5Z2ZVNPE5KW578EEMEAZ" onOpen={() => {}} />
            </span>
            <span data-far="">
              <MoveToInboxItem threadId={FAR} onOpen={() => {}} />
            </span>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>,
  );
  expect(document.querySelector('[data-here] [data-move-inbox-item]')).not.toBeNull();
  expect(document.querySelector('[data-far] [data-move-inbox-item]')).toBeNull();
});

test.skipIf(!hasDom)('the keyboard reaches every row and action; Escape closes the card and focus returns to the header', async () => {
  await render(<InboxSwitcher />);
  head().focus();
  await press(head());
  const items = [...card()!.querySelectorAll<HTMLElement>('[data-ibx-nav]')];
  expect(items.length).toBe(5);
  items[0]!.focus();
  const seen: (string | null)[] = [];
  for (let i = 0; i < items.length; i++) {
    seen.push(document.activeElement?.getAttribute('data-ibx-row') ?? document.activeElement?.textContent ?? null);
    await key(document.activeElement!, 'ArrowDown');
  }
  expect(seen).toEqual([INBOX_FIRST_ID, OPEN_SOURCE, PERSONAL, 'New Inbox', 'Edit Inboxes…']);
  expectFocusOn(items[0], 'the first item');
  await key(document.activeElement!, 'ArrowUp');
  expectFocusOn(items[4], 'the last item');
  await key(document.activeElement!, 'Escape');
  expect(card()).toBeNull();
  expectFocusOn(head());
});
