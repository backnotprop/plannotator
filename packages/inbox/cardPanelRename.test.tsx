/**
 * Rename on the opened Board card: a quiet pen after the title turns the title into the project rename field (the
 * editing keys of a thread's Rename…), holding the title, all selected. Enter sends the trimmed title once
 * (`POST /api/inbox/cards/:id` `{ op: "edit", title }`), the card takes it and the pen gets its focus back; Escape,
 * leaving the field and the same title close it with nothing sent, and Escape never closes the card; an empty or too
 * long title is refused with nothing sent; a refused save keeps the field and the words typed, and says so. A write
 * held for a linked machine that is away announces no rename; after a slow successful save, focus the person moved elsewhere
 * stays there. A panel given no rename draws no pen.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardWire } from '@plannotator/core/inbox-types';
import type { CardPanelProps } from './board/CardPanel';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { OpenedCard } = (hasDom ? await import('./board/OpenedCard') : {}) as typeof import('./board/OpenedCard');
const { CardPanel } = (hasDom ? await import('./board/CardPanel') : {}) as typeof import('./board/CardPanel');

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
const AT = '2026-12-12T02:00:00.000Z';
const TITLE = 'Phone pairing QR';

const CARD = {
  id: 'crd_1',
  project_id: 'prj_1',
  title: TITLE,
  column: 'in_progress',
  you: null,
  said: null,
  threads: [],
  prs: [],
  refs: [],
  agent: CLAUDE,
  created_at: AT,
  created_by: CLAUDE,
  moved_at: AT,
  heard_at: AT,
  heard_by: CLAUDE,
  dropped: null,
  aside_from: null,
  idempotency_key: null,
  notes: null,
  sent: null,
} as unknown as InboxCardWire;

let root: Root | null = null;
let host: HTMLElement | null = null;
const posted: { path: string; body: Record<string, unknown> }[] = [];
let refuse = false;
let closed = 0;
const savedFetch = globalThis.fetch;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  posted.length = 0;
  refuse = false;
  closed = 0;
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const noop = () => {};

/** The Board's part: it holds the card, and takes the one a write answers with (as App's `onChanged` does). */
function Board() {
  const [card, setCard] = useState(CARD);
  return createElement(OpenedCard, {
    card,
    projectName: 'plannotator',
    projectRoot: '/work/plannotator',
    sessions: null,
    live: null,
    machine: null,
    onHeld: noop,
    phone: false,
    now: Date.parse(AT),
    rowOf: () => null,
    onClose: () => void (closed += 1),
    onMove: async () => {},
    onLane: noop,
    dropAsk: 0,
    onSend: noop,
    onChanged: (changed?: InboxCardWire) => changed && setCard(changed),
    onOpenThread: noop,
    onCreateThread: noop,
    initiatives: [],
    onInitiative: noop,
  });
}

function mount(element: React.ReactElement) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(element));
}

async function render() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posted.push({ path, body });
      if (refuse) return Response.json({ error: 'The Inbox could not save the card.', code: 'internal_error' }, { status: 500 });
      return Response.json({ card: { ...CARD, title: body.title, heard_at: '2026-12-12T02:01:00.000Z', heard_by: { kind: 'person' } } });
    }
    if (path.startsWith('/api/inbox/cards/crd_1')) return Response.json({ card: CARD, history: [], repo: null });
    return Response.json({});
  }) as typeof fetch;
  mount(createElement(Board));
  await settle();
}

const pen = () => host!.querySelector<HTMLButtonElement>('[data-card-rename]');
const field = () => host!.querySelector<HTMLInputElement>('.ib-crdp-h[data-renaming] input[data-project-name-field]');
const heading = () => host!.querySelector('.ib-crdp-h')?.textContent ?? null;
const edits = () => posted.filter((p) => p.path === '/api/inbox/cards/crd_1');

async function rename() {
  await act(async () => pen()!.click());
  await settle();
  return field()!;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function key(input: HTMLInputElement, name: string) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('the pen turns the title into a field holding it, all selected; Enter sends the trimmed title once and the card takes it', async () => {
  await render();
  expect(heading()).toBe(TITLE);
  expect(pen()!.getAttribute('aria-label')).toBe('Rename the card');
  const input = await rename();
  expect(input.value).toBe(TITLE);
  expect(input.getAttribute('aria-label')).toBe('Card title');
  expectFocusOn(input, 'the title field');
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, TITLE.length]);
  await type(input, '  Phone pairing:   QR screens ');
  await key(input, 'Enter');
  expect(edits()).toEqual([{ path: '/api/inbox/cards/crd_1', body: expect.objectContaining({ op: 'edit', title: 'Phone pairing: QR screens' }) }]);
  // Only the title: the notes are left as they are.
  expect('notes' in edits()[0]!.body).toBe(false);
  expect(field()).toBeNull();
  expect(heading()).toBe('Phone pairing: QR screens');
  expectFocusOn(pen(), 'the pen');
  expect(closed).toBe(0);
});

test.skipIf(!hasDom)('Escape, leaving the field and the same title close it with nothing sent; Escape leaves the card open', async () => {
  await render();
  let input = await rename();
  await type(input, 'Something else');
  await key(input, 'Escape');
  expect(field()).toBeNull();
  expect(heading()).toBe(TITLE);
  expect(closed).toBe(0);
  expectFocusOn(pen(), 'the pen');

  input = await rename();
  await type(input, 'Something else');
  await act(async () => {
    input.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: document.body }));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
  });
  await settle();
  expect(field()).toBeNull();

  input = await rename();
  await key(input, 'Enter');
  expect(field()).toBeNull();
  expect(edits()).toEqual([]);
});

test.skipIf(!hasDom)('an empty or too long title is refused with nothing sent; a refused save keeps the field and the words, and says so', async () => {
  await render();
  const input = await rename();
  await type(input, '   ');
  await key(input, 'Enter');
  expect(field()).not.toBeNull();
  expect(field()!.getAttribute('aria-invalid')).toBe('true');
  await type(field()!, 'x'.repeat(121));
  await key(field()!, 'Enter');
  expect(field()!.getAttribute('aria-invalid')).toBe('true');
  expect(edits()).toEqual([]);

  refuse = true;
  await type(field()!, 'Phone pairing: QR screens');
  await key(field()!, 'Enter');
  expect(edits().length).toBe(1);
  expect(field()?.value).toBe('Phone pairing: QR screens');
  expect(host!.querySelector('[data-card-rename-error][role="alert"]')).not.toBeNull();
  // Cancelled, the failure goes with the field.
  await key(field()!, 'Escape');
  expect(host!.querySelector('[data-card-rename-error]')).toBeNull();
  expect(heading()).toBe(TITLE);
});

const panelProps = (more: Partial<CardPanelProps> = {}): CardPanelProps =>
  ({
    card: CARD,
    history: [],
    refs: [],
    projectName: 'plannotator',
    repo: null,
    state: null,
    canAsk: false,
    rowOf: () => null,
    phone: false,
    now: Date.parse(AT),
    onClose: noop,
    onColumn: noop,
    onShip: noop,
    onRestore: noop,
    onDrop: noop,
    onSend: noop,
    onStart: async () => null,
    onAsk: async () => null,
    onNotes: async () => true,
    onLink: async () => null,
    onOpenThread: noop,
    onCreateThread: noop,
    ...more,
  }) as CardPanelProps;

const said = () => host!.querySelector('[data-card-panel] [aria-live="polite"]')?.textContent ?? '';

test.skipIf(!hasDom)('a rename held for a linked machine that is away closes the field and announces no rename; a saved one does', async () => {
  mount(createElement(CardPanel, panelProps({ onRename: async () => 'held' })));
  let input = await rename();
  await type(input, 'Phone pairing: QR screens');
  await key(input, 'Enter');
  expect(field()).toBeNull();
  expect(said()).not.toContain('Renamed');
  expect(host!.querySelector('[data-card-rename-error]')).toBeNull();
  act(() => root!.unmount());
  host!.remove();

  mount(createElement(CardPanel, panelProps({ onRename: async () => 'saved' })));
  input = await rename();
  await type(input, 'Phone pairing: QR screens');
  await key(input, 'Enter');
  expect(said()).toBe('Renamed to “Phone pairing: QR screens”.');
});

test.skipIf(!hasDom)('a slow successful save: focus the person moved elsewhere meanwhile stays there', async () => {
  let finish: (outcome: 'saved') => void = () => {};
  mount(createElement(CardPanel, panelProps({ onRename: () => new Promise((resolve) => (finish = resolve)) })));
  const input = await rename();
  await type(input, 'Phone pairing: QR screens');
  await key(input, 'Enter');
  // Still saving: the person tabs on to the link field.
  const links = host!.querySelector<HTMLInputElement>('[data-card-link-field]')!;
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: links }));
    links.focus();
  });
  await act(async () => finish('saved'));
  await settle();
  expect(field()).toBeNull();
  expectFocusOn(links, 'the link field');
});

test.skipIf(!hasDom)('a panel given no rename draws no pen', () => {
  mount(createElement(CardPanel, panelProps()));
  expect(heading()).toBe(TITLE);
  expect(pen()).toBeNull();
});
