/**
 * New message's line for the latest unsent draft (UnsentDraftLine.tsx): the real ComposeDialog over its `transport` seam
 * (no Inbox server). What can regress: an empty New message says nothing of a draft kept earlier, so the person writes
 * the same message twice; the line stays once something is written, names a draft that is going or the dialog's own, or
 * shows where no message starts empty (a reopened draft, New review, words filled in); it moves the field, or takes the
 * caret. Opening the draft and the Drafts page, over the whole window: packages/inbox/compose.test.tsx.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DraftView } from '../api';
import type { ComposeRequest } from './dialogProps';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./ComposeDialog') : {}) as typeof import('./ComposeDialog');
const { draftLeaves } = (hasDom ? await import('../data/queries/drafts') : {}) as typeof import('../data/queries/drafts');
const { laterArm, laterDisarm } = (hasDom ? await import('../data/later') : {}) as typeof import('../data/later');
const { pickAssistant, useAssistantSwitchFromSettings } = (hasDom ? await import('../assistant/assistantStore') : {}) as typeof import('../assistant/assistantStore');
const catalog = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const ROOT = '/work/harbor';
const AT = '2026-12-28T09:45:00.000Z';
const draft = (id: string, over: Partial<DraftView>): DraftView => ({ v: 1, id, created_at: AT, updated_at: AT, body: '', to: null, project: null, files: [], status: 'none', ...over });
const NIGHTLY = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AC01', { body: 'Check why the nightly export runs twice\n\nSince Friday.' });
const NAMED = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AC02', { body: 'Which ones run out in January?', thread_name: 'Harbor certificates' });
const OLDER = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AC03', { body: 'Re-run the ledger export' });

const SESSIONS = {
  serverSession: 's',
  home: '/Users/me',
  projects: [{ project: { id: 'p1', name: 'harbor', root: ROOT }, sessions: [{ session: 'ses_1', host: 'claude-code', started_at: AT, last_seen_at: AT, busy: false, idle_since: null, last_thread: null }] }],
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let sheet: HTMLStyleElement | null = null;
let savedFetch: typeof fetch;
let opened: string[];
let all: number;
let closed: number;

beforeEach(() => {
  if (!hasDom) return;
  opened = [];
  all = 0;
  closed = 0;
  savedFetch = globalThis.fetch;
  // The dialog's own draft saves land; nothing else is asked for.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const id = /\/drafts\/([^/?]+)$/.exec(String(input))?.[1];
    if (!id || init?.method !== 'POST') return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ draft: draft(id, { body: JSON.parse(String(init.body)).body }) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  catalog.resetSkillCatalogCache();
  catalog.setSkillCatalogTransport(async () => []);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  sheet?.remove();
  root = null;
  host = null;
  sheet = null;
  globalThis.fetch = savedFetch;
  catalog.resetSkillCatalogTransport();
  catalog.resetSkillCatalogCache();
});

const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement;
const field = () => dialog().querySelector<HTMLTextAreaElement>('[data-compose-text] textarea')!;
const line = () => dialog().querySelector<HTMLElement>('[data-unsent-draft]');
const openLink = () => dialog().querySelector<HTMLButtonElement>('[data-unsent-draft-open]')!;
const allLink = () => dialog().querySelector<HTMLButtonElement>('[data-unsent-draft-all]');

async function show(drafts: DraftView[] | null, request: ComposeRequest = {}, phone = false, ownInbox = false) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(
      <ComposeDialog
        request={request}
        phone={phone}
        current={{ id: 'p1', root: ROOT, name: 'harbor' }}
        lastSent={null}
        home="/Users/me"
        onSent={() => {}}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => closed++}
        unsentDrafts={{ drafts, onOpen: (d) => opened.push(d.id), onShowAll: () => all++ }}
        // The Inbox assistant is offered only over the window's own Inbox, never over a transport.
        transport={ownInbox ? undefined : {
          sessions: async () => SESSIONS,
          startThread: async () => ({ thread_id: 't1' }),
          drafts: true,
          uploads: true,
        }}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
  });
}

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.skipIf(!hasDom)('an empty New message names the latest unsent draft and opens it; a second link leads to all of them only when there are more', async () => {
  await show([NIGHTLY]);
  expect(line()!.textContent).toBe('Not sent yet:Check why the nightly export runs twice');
  expect(openLink().getAttribute('aria-label')).toBe('Open draft: Check why the nightly export runs twice');
  expect(allLink()).toBeNull();

  await show([NAMED, NIGHTLY]);
  expect(openLink().textContent).toBe('Harbor certificates');
  expect(allLink()!.textContent).toBe('Show both drafts');
  await show([NAMED, NIGHTLY, OLDER]);
  expect(allLink()!.textContent).toBe('Show all 3 drafts');
  act(() => openLink().click());
  expect(opened).toEqual([NAMED.id]);
  act(() => allLink()!.click());
  expect(all).toBe(1);
  // Both in the tab order.
  expect([openLink().tabIndex, allLink()!.tabIndex]).toEqual([0, 0]);

  // No draft, or none read yet: nothing.
  await show([]);
  expect(line()).toBeNull();
  await show(null);
  expect(line()).toBeNull();
});

test.skipIf(!hasDom)('the line leaves with the first key, a thread name or a file', async () => {
  await show([NIGHTLY]);
  await type(field(), 'S');
  expect(line()).toBeNull();
  await type(field(), '');
  expect(line()).not.toBeNull();

  const name = dialog().querySelector<HTMLInputElement>('[data-compose-thread-name] input')!;
  await type(name, 'Exports');
  expect(line()).toBeNull();
  await type(name, '');
  expect(line()).not.toBeNull();

  const picker = dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'report.txt', { type: 'text/plain' })] });
  await act(async () => void picker.dispatchEvent(new Event('change', { bubbles: true })));
  expect(line()).toBeNull();
});

test.skipIf(!hasDom)('offered whatever is already chosen for the message, never where it does not start empty', async () => {
  const cases: [string, ComposeRequest, boolean][] = [
    ['an agent', { session: 'ses_1' }, true],
    ['a project', { start: { projectId: 'p1', machine: null, agent: 'claude-code' } }, true],
    ['a pull request with no words', { pulls: { keys: ['k'], projects: ['p1'] } as ComposeRequest['pulls'] }, true],
    ['words filled in', { body: 'Look at this' }, false],
    ['a thread name filled in', { threadName: 'Icons' }, false],
    ['a reopened draft, emptied', { draft: draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AC09', {}) }, false],
    ['New review', { review: {} }, false],
    ['New coordinator', { coordinator: true }, false],
  ];
  for (const [what, request, offered] of cases) {
    await show([NIGHTLY], request);
    expect([what, line() !== null]).toEqual([what, offered]);
    act(() => root!.unmount());
    host!.remove();
    host = null;
  }
});

/** `run` with the Inbox assistant's experimental switch on, as the window's settings set it. */
async function withAssistant(run: () => Promise<void>) {
  function Switch({ on }: { on: boolean }) {
    useAssistantSwitchFromSettings({ experimental: on ? { assistant: { on: true, env: null } } : {} } as never);
    return null;
  }
  const settings = createRoot(document.createElement('div'));
  await act(async () => settings.render(<Switch on />));
  try {
    await run();
  } finally {
    await act(async () => settings.render(<Switch on={false} />));
    act(() => settings.unmount());
  }
}

test.skipIf(!hasDom)('To set to the Inbox assistant: no line, and it is back with another To', async () => {
  await withAssistant(async () => {
    await show([NIGHTLY], {}, false, true);
    expect(line()).not.toBeNull();
    act(() => pickAssistant(true));
    expect(line()).toBeNull();
    act(() => pickAssistant(false));
    expect(line()).not.toBeNull();
  });
});

// Neither of these Sends tells the window that the message went (it only closes New message), so the list still holds its
// draft when the next New message opens.
for (const [how, id, arm] of [
  ['Send later', 'drf_01M4XZ7Q2V8D9C1X5RZ3N0AC11', () => laterArm('compose', new Date(Date.now() + 3_600_000).toISOString())],
  ['a Send to the Inbox assistant', 'drf_01M4XZ7Q2V8D9C1X5RZ3N0AC12', () => pickAssistant(true)],
] as const) {
  test.skipIf(!hasDom)(`after ${how}, the next New message does not offer the message that just went`, async () => {
    const went = draft(id, { body: 'Rotate the staging keys', to: { host: 'claude-code', session: 'ses_1', project_root: ROOT, project_name: 'harbor', started_at: AT }, status: 'live' });
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0]!;
      if (init?.method === 'POST') asked.push(path);
      if (path.endsWith('/sessions')) return Response.json(SESSIONS);
      if (path.endsWith('/assistant/send')) return Response.json({ ticket: 't' });
      if (path.endsWith('/later')) return Response.json({ later: { id: 'ltr_1', kind: 'new', state: 'waiting', send_at: AT, words: went.body, files: [] } });
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    await withAssistant(async () => {
      try {
        await show([went, NIGHTLY], { draft: went }, false, true);
        act(arm);
        await act(async () => {
          dialog().querySelector<HTMLButtonElement>('[data-compose-send]')!.click();
          for (let i = 0; i < 100 && closed === 0; i++) await new Promise((r) => setTimeout(r, 20));
        });
        expect(closed).toBe(1);
        expect(asked.some((path) => path.endsWith(how === 'Send later' ? '/later' : '/assistant/send'))).toBe(true);
        act(() => root!.unmount());
        host!.remove();
        host = null;
        await show([went, NIGHTLY]);
        expect(line()!.dataset.unsentDraft).toBe(NIGHTLY.id);
        expect(allLink()).toBeNull();
      } finally {
        act(() => laterDisarm('compose'));
        act(() => pickAssistant(false));
      }
    });
  });
}

test.skipIf(!hasDom)("a draft on its way out is not offered, nor the one this message's own words were just kept in", async () => {
  const back = draftLeaves(NAMED.id);
  try {
    await show([NAMED, NIGHTLY]);
    expect(line()!.dataset.unsentDraft).toBe(NIGHTLY.id);
    expect(allLink()).toBeNull();
  } finally {
    back();
  }
  // The delete failed (or was undone): offered again.
  await show([NAMED, NIGHTLY]);
  expect(line()!.dataset.unsentDraft).toBe(NAMED.id);

  // Typed, saved by the pause, and read back into the window's list; emptied again, it is still this message's own.
  let own = '';
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/delete')) return new Promise<Response>(() => {});
    own = /\/drafts\/([^/?]+)$/.exec(String(input))?.[1] ?? own;
    return answer(input, init);
  }) as unknown as typeof fetch;
  await type(field(), 'Something else');
  for (let i = 0; i < 100 && !own; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  expect(own).not.toBe('');
  await show([draft(own, { body: 'Something else' }), NIGHTLY]);
  await type(field(), '');
  expect(line()!.dataset.unsentDraft).toBe(NIGHTLY.id);
  expect(allLink()).toBeNull();
  // Closed at once: its delete is still on its way, and the next New message does not offer what was just thrown out.
  act(() => root!.unmount());
  host!.remove();
  host = null;
  await show([draft(own, { body: 'Something else' }), NIGHTLY]);
  expect(line()!.dataset.unsentDraft).toBe(NIGHTLY.id);
});

test.skipIf(!hasDom)('the caret stays in the message, and the line takes no room: a late list or a first key moves nothing', async () => {
  sheet = document.createElement('style');
  sheet.textContent = readFileSync(join(import.meta.dir, 'unsentDraftLine.css'), 'utf8');
  document.head.append(sheet);
  for (const phone of [false, true]) {
    await show(null, {}, phone);
    act(() => field().focus());
    // The list lands after the dialog opened.
    await show([NAMED, NIGHTLY], {}, phone);
    expect(document.activeElement).toBe(field());
    // A press on it leaves the caret (and a phone's keyboard) where it is.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    openLink().dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(getComputedStyle(line()!.parentElement!).height).toBe('0px');
    expect(getComputedStyle(line()!).position).toBe('absolute');
    // A long title gives way; the link after it never does.
    expect(getComputedStyle(openLink().firstElementChild!).textOverflow).toBe('ellipsis');
    expect(getComputedStyle(allLink()!).flexShrink).toBe('0');
    if (phone) expect([getComputedStyle(openLink()).minHeight, getComputedStyle(allLink()!).minHeight]).toEqual(['44px', '44px']);
    act(() => root!.unmount());
    host!.remove();
    host = null;
  }
});
