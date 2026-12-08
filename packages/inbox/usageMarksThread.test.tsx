/**
 * The `ui` usage facts on a real open thread's header and its ⋯ menu (usageMarks.ts): each control as ThreadPane draws
 * it, pressed, counts exactly its own fact. The source check (usageMarksSource.test.ts) only proves an attribute is
 * still written somewhere; this proves the selector finds the control a person presses. The same thread drawn in the
 * tour (the window's root carries `data-tour`) counts nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. happy-dom has no `isTrusted`, so the
 * listener is given its own `trusted` (usageMarks.test.tsx checks the page's own).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxListRow, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { UsageWindowFact } from '@plannotator/core/usage-metrics';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const marks = (hasDom ? await import('./usageMarks') : {}) as typeof import('./usageMarks');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-10-20T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_U1';

function message(id: string, minute: number): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: id === ROOT ? null : ROOT,
    author: AGENT,
    subject: id === ROOT ? 'Tide tables for the pilot boats' : null,
    subject_question: null,
    body: `Update ${minute}.`,
    created_at: `2026-10-20T18:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
  };
}

const THREAD: InboxThread = { thread_id: ROOT, project: PROJECT, subject: 'Tide tables for the pilot boats', thread_name: null, resolved_at: null, messages: [message(ROOT, 10), message('msg_U2', 11)] };
const ATTACHMENT = { id: 'att_1', message_id: ROOT, path: '/work/harbor/notes.md', named_path: null, kind: 'markdown', sent_sha256: '0'.repeat(64), size: 10, sent_at: '2026-10-20T18:10:00.000Z', sent_mtime: '2026-10-20T18:10:00.000Z', current: null, changed_since_sent: false, unavailable: null };
const ROW = { section: 'quiet', unseen: 0, answered_not_sent: false, resolved_at: null, read_at: null, agent_after_archive: false, unread: false, sent: null, snoozed: null } as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
let stop: (() => void) | null = null;
let counted: UsageWindowFact[] = [];
const restore: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  marks.resetUsageMarksForTests();
  counted = [];
});

afterEach(() => {
  if (!hasDom) return;
  stop?.();
  stop = null;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const undo of restore.splice(0).reverse()) undo();
  document.body.innerHTML = '';
});

async function settle(ms = 0) {
  for (let i = 0; i < 3; i++) await act(async () => void (await new Promise((done) => setTimeout(done, ms))));
}

async function until(check: () => boolean, what: string) {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => void (await new Promise((done) => setTimeout(done, 10))));
  }
}

/** A person's press: Base UI opens a menu on the pointer, and an item acts on its click. */
async function press(el: Element) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    (el as HTMLElement).click();
  });
  await settle();
}

async function render(tour = false) {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/attachments')) return Response.json({ serverSession: 's', attachments: [ATTACHMENT], annotations: [] });
    return Response.json({});
  }) as typeof fetch;
  restore.push(() => void (globalThis.fetch = savedFetch));
  host = document.createElement('div');
  host.className = 'pn-inbox';
  if (tour) host.setAttribute('data-tour', '5');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ThreadPane
        thread={THREAD}
        sent={null}
        onQuestions={() => {}}
        onChanged={async () => {}}
        onClose={() => {}}
        file={null}
        onOpenFile={() => {}}
        onOpenGuide={() => {}}
        row={ROW}
        drawn="quiet"
        onMarkRead={() => {}}
        onMarkUnread={() => {}}
        onSnooze={() => {}}
        onUnsnooze={() => {}}
        onPin={async () => {}}
        onArtifacts={() => {}}
        onFull={() => {}}
      />,
    );
  });
  await settle();
  await until(() => !!host!.querySelector('[data-artifacts-button]'), 'the Artifacts button');
  stop = marks.installUsageMarks(document, (f) => counted.push(f), { trusted: () => true });
  // Only the presses: the window's own facts are usageMarks.test.tsx's.
  counted = [];
}

const head = () => host!.querySelector<HTMLElement>('.ib-phead')!;
const threadMenu = () => document.querySelector<HTMLElement>('[data-thread-menu]');

async function menuItem(selector: string): Promise<HTMLElement> {
  if (!threadMenu()) await press(head().querySelector('[data-thread-more]')!);
  await until(() => !!threadMenu()?.querySelector(selector), `${selector} in the ⋯ menu`);
  return threadMenu()!.querySelector<HTMLElement>(selector)!;
}

test.skipIf(!hasDom)("the header's Artifacts, Expand, ⋯ and ×: each press counts its own fact", async () => {
  await render();
  await press(head().querySelector('[data-artifacts-button]')!);
  expect(counted).toEqual(['ui.head.artifacts']);
  await press(head().querySelector('[data-expand-all]')!);
  expect(counted).toEqual(['ui.head.artifacts', 'ui.head.expand']);
  await press(head().querySelector('[data-thread-more]')!);
  expect(counted).toEqual(['ui.head.artifacts', 'ui.head.expand', 'ui.head.more']);
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await press(head().querySelector('[data-thread-close]')!);
  expect(counted).toEqual(['ui.head.artifacts', 'ui.head.expand', 'ui.head.more', 'ui.head.close']);
});

test.skipIf(!hasDom)("the ⋯ menu's Rename thread, Copy link and Archive thread: each counts its own item, not the ⋯", async () => {
  await render();
  const rename = await menuItem('[data-thread-rename-item]');
  counted = [];
  await press(rename);
  expect(counted).toEqual(['ui.tmenu.rename']);
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle(20);
  const link = await menuItem('[data-copy-item="thread-link"]');
  await press(link);
  expect(counted.filter((f) => f.startsWith('ui.tmenu.'))).toEqual(['ui.tmenu.rename', 'ui.tmenu.copy_link']);
  const archive = await menuItem('[data-thread-archive-item]');
  await press(archive);
  expect(counted.filter((f) => f.startsWith('ui.tmenu.'))).toEqual(['ui.tmenu.rename', 'ui.tmenu.copy_link', 'ui.tmenu.archive']);
});

test.skipIf(!hasDom)("the same thread in the tour: its real Artifacts button and ⋯ count nothing", async () => {
  await render(true);
  await press(head().querySelector('[data-artifacts-button]')!);
  await press(head().querySelector('[data-thread-more]')!);
  expect(counted).toEqual([]);
});
