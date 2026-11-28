/**
 * A comment on a file an agent's message names (ReferencedFilePane.tsx) when the thread lives on a linked computer
 * (Laptop) and the comment's save is held for it (`202`, "Sending to Laptop: this applies once Laptop confirms.").
 *
 * Failures to catch: the held sentence drawn as the pane's red error; once Laptop took it, the held comment sent
 * again (Laptop gets it twice) or the comments made meanwhile never sent; refused there, the words of a comment made
 * while it waited missing from the unsaved list (lost), Try again missing or sending twice on a double press; a real
 * failure no longer said in red with its words and Try again.
 *
 * The real pane; the markdown viewer is a stand-in with one control that makes a comment (its own comment UI is
 * tested elsewhere). fetch is stubbed, no Inbox server. DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MachineView, OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';

const hasDom = typeof document !== 'undefined';
let words = '';
let made = 0;
if (hasDom) {
  const real = await import('@plannotator/ui/components/Viewer');
  mock.module('@plannotator/ui/components/Viewer', () => ({
    ...real,
    Viewer: ({ onAddAnnotation }: { onAddAnnotation: (annotation: object) => void }) => (
      <button type="button" data-test-comment="" onClick={() => onAddAnnotation({ id: `ann-${(made += 1)}`, text: words })}>
        comment
      </button>
    ),
  }));
}
const { ReferencedFilePane } = (hasDom ? await import('./components/ReferencedFilePane') : {}) as typeof import('./components/ReferencedFilePane');
const { HeldScopeContext } = (hasDom ? await import('./components/heldWrite') : {}) as typeof import('./components/heldWrite');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}F`;
const THREAD = 'msg_01KHELDREFFILE0000000001';
const ATTACHMENT = 'att_01KHELDREFFILE0000000001';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const REFUSED = 'Not delivered: That thread is archived on Laptop.';
const FIRST = 'Name the retry budget here.';
const SECOND = 'And say who owns the queue.';
const laptop = (): MachineView => ({ id: LAPTOP_ID, name: 'Laptop', self: false, state: 'online', since: '2026-11-20T10:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true });
const entry = (state: OutboxView['state'], answer: unknown = null): OutboxView => ({
  key: 'k1',
  machine: LAPTOP_ID,
  route: 'annotations',
  thread: THREAD,
  state,
  queued_at: '2026-11-20T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
  status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
  answer: state === 'refused' ? { error: 'That thread is archived on Laptop.' } : answer,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
  dismissed: false,
});

let host: HTMLElement | null = null;
let root: Root | null = null;
let savedFetch: typeof fetch;
/** Each comment save's comment id, in order. */
let saved: string[] = [];
let attaches = 0;
let opened: (string | null)[] = [];
let attachMode: 'kept' | 'error' = 'kept';
let saveMode: 'held' | 'kept' = 'held';

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  rememberMachine([THREAD], LAPTOP_ID);
  savedFetch = globalThis.fetch;
  saved = [];
  attaches = 0;
  opened = [];
  made = 0;
  attachMode = 'kept';
  saveMode = 'held';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const at = String(input);
    if (init?.method === 'POST' && at.includes('/open-in/file/attach')) {
      attaches += 1;
      if (attachMode === 'error') return Response.json({ error: 'The Inbox is busy.', code: 'internal_error' }, { status: 500 });
      return Response.json({ attachment: { id: ATTACHMENT } });
    }
    if (init?.method === 'POST' && at.includes('/annotations')) {
      const id = String((JSON.parse(String(init.body)) as { annotation: { id: string } }).annotation.id);
      saved.push(id);
      if (saveMode === 'kept') return Response.json({ annotation: { id } });
      return Response.json({ outbox: entry('queued'), machine: laptop() }, { status: 202 });
    }
    if (at.includes('/open-in/file/view')) return Response.json({ found: true, name: 'plan.md', path: 'docs/plan.md', kind: 'markdown', contents: '# Plan\n\nShip it.\n' });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  if (root) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetMachineRoutes();
});

async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => new Promise((done) => setTimeout(done, 0)));
}

const draw = (outbox: ReadonlyMap<string, OutboxView>) => (
  <HeldScopeContext.Provider value={{ entries: outbox, shown: [], machine: null, thread: THREAD }}>
    <ReferencedFilePane threadId={THREAD} fileRef={{ path: 'docs/plan.md', messageId: THREAD }} phone={false} full={false} onOpen={() => {}} onClose={() => {}} onAttached={(_, first) => void opened.push(first)} />
  </HeldScopeContext.Provider>
);

async function open() {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(draw(new Map()));
  });
  for (let i = 0; i < 50 && !host.querySelector('[data-test-comment]'); i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(host.querySelector('[data-test-comment]') !== null).toBe(true);
}

async function frame(outbox: ReadonlyMap<string, OutboxView>) {
  await act(async () => root!.render(draw(outbox)));
  await settle();
}

async function comment(text: string) {
  words = text;
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-test-comment]')!.click());
  await settle();
}

const heldLine = () => host!.querySelector('.ib-view-held[data-held-line]')?.textContent ?? '';
const errorText = () => host!.querySelector('[data-ref-error]')?.textContent ?? '';
const alerts = (text: string) => [...host!.querySelectorAll('[role="alert"], .ib-error')].filter((el) => el.textContent?.includes(text)).length;
const unsavedWords = () => [...host!.querySelectorAll('[data-ref-unsaved]')].map((el) => el.textContent ?? '');
const retries = () => host!.querySelectorAll('[data-ref-retry]').length;

test.skipIf(!hasDom)('held: a status in the error’s place; once Laptop took it, it is kept once and the comment made meanwhile goes after it', async () => {
  await open();
  await comment(FIRST);
  expect(saved).toEqual(['ann-1']);
  expect(heldLine().includes(SENDING)).toBe(true);
  expect(alerts(SENDING)).toBe(0);
  expect(errorText()).toBe('');
  await comment(SECOND);
  expect(saved).toEqual(['ann-1']);
  saveMode = 'kept';
  await frame(new Map([['k1', entry('delivered', { annotation: { id: 'ann-1' } })]]));
  expect(saved).toEqual(['ann-1', 'ann-2']);
  expect(attaches).toBe(1);
  expect(opened).toEqual(['ann-1']);
  expect(heldLine()).toBe('');
  expect(errorText()).toBe('');
});

test.skipIf(!hasDom)('refused on Laptop: the reason once, the words of both comments (one made while it waited), Try again once; a double press sends each once', async () => {
  await open();
  await comment(FIRST);
  await comment(SECOND);
  await frame(new Map([['k1', entry('refused')]]));
  expect(heldLine()).toBe('');
  expect(alerts(REFUSED)).toBe(1);
  expect(unsavedWords()).toEqual([FIRST, SECOND]);
  expect(retries()).toBe(1);
  saveMode = 'kept';
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[data-ref-retry]')!.click();
    host!.querySelector<HTMLButtonElement>('[data-ref-retry]')!.click();
  });
  await settle();
  expect(saved).toEqual(['ann-1', 'ann-1', 'ann-2']);
  expect(attaches).toBe(1);
  expect(opened).toEqual(['ann-1']);
  expect(errorText()).toBe('');
});

test.skipIf(!hasDom)('a real failure: said in red with the words and Try again, as before; nothing held', async () => {
  attachMode = 'error';
  await open();
  await comment(FIRST);
  expect(heldLine()).toBe('');
  expect(host!.querySelector('[data-ref-error]')?.getAttribute('role')).toBe('alert');
  expect(errorText().includes('The Inbox is busy.')).toBe(true);
  expect(unsavedWords()).toEqual([FIRST]);
  expect(retries()).toBe(1);
  attachMode = 'kept';
  saveMode = 'kept';
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-ref-retry]')!.click());
  await settle();
  expect(attaches).toBe(2);
  expect(saved).toEqual(['ann-1']);
  expect(opened).toEqual(['ann-1']);
});
