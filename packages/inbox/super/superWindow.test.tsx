/**
 * Super threads in the window (Step 1, hidden behind `experimental.super`), each piece in its real component over a
 * mocked fetch: the sidebar group, the dialog, a super thread's top line in its thread, a super row's sender slot.
 * What this catches: anything drawn, read or listened for while the switch is off; the group not folded by default,
 * reading the server before it is opened, or counting wrong; a sidebar press that does not show only that super
 * thread's rows; the dialog creating with the wrong payload; a top line that does not open the settings; a super row
 * that loses its mark or name.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { SuperSection, SUPER_OPEN_COOKIE } = (hasDom ? await import('./SuperSection') : {}) as typeof import('./SuperSection');
const { SuperDialogHost } = (hasDom ? await import('./SuperDialog') : {}) as typeof import('./SuperDialog');
const { useSuperLine } = (hasDom ? await import('./SuperTopLine') : {}) as typeof import('./SuperTopLine');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { dispatchInboxFrame } = (hasDom ? await import('../eventFrames') : {}) as typeof import('../eventFrames');
const { superLook, SuperTile } = (hasDom ? await import('./rowLook') : {}) as typeof import('./rowLook');
const { RowSlot } = (hasDom ? await import('../components/RowSlot') : {}) as typeof import('../components/RowSlot');
const { LIST_FILTER_COOKIE, resetListFilterForTests, writeListFilter, NO_LIST_FILTER } = (hasDom ? await import('../listFilter') : {}) as typeof import('../listFilter');
const { storage, setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');
const stored = new Map<string, string>();

const HARBOR = 'sch_01M9SUPERWNDW0000000000HA';
const FERN = 'sch_01M9SUPERWNDW0000000000FE';
const now = new Date().toISOString();
const record = (id: string, name: string, grouping: string) => ({
  id,
  name,
  enabled: true,
  approved_at: now,
  prompt: '',
  schedule: null,
  if_missed: 'skip',
  runs_on: 'this_computer',
  folder: { scratch: true },
  agent: 'claude-code',
  attachments: [],
  thread_id: null,
  handled_through: null,
  triggers: [{ kind: 'github', repos: ['acme/harbor'] }],
  reach: 'every',
  grouping,
  created_at: now,
  updated_at: now,
});
const row = (id: string, extra: Partial<InboxListRow>): InboxListRow =>
  ({ thread_id: id, project: { id: 'prj_1', name: 'scratch' }, project_id: 'prj_1', last_at: now, unread: false, thread_name: null, participants: [], ...extra }) as unknown as InboxListRow;
const ROWS = [
  row('msg_a', { super: { id: HARBOR, name: 'harbor PRs', source: 'github', event_count: 1 }, unread: true }),
  row('msg_b', { super: { id: HARBOR, name: 'harbor PRs', source: 'github', event_count: 1 }, unread: true }),
  row('msg_c', { super: { id: FERN, name: 'fern-api PRs', source: 'github', event_count: 3 } }),
  row('msg_d', { unread: true }),
];
const THREAD = {
  thread_id: 'msg_a',
  messages: [{ created_at: now, super_event: { super_id: HARBOR, source: 'github' as const, key: 'gh:acme/harbor#212', name: 'harbor PRs' } }],
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let calls: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
/** The server's answer to a write, when a test wants it refused (`{ error, code, field? }`). */
let refuse: { error: string; code: string; field?: string } | null = null;
/** The list read's GitHub connection, when a test wants another. */
let github: { connected: boolean; state: string; via: string | null } | null = null;
const counts = (today: number) => ({ quiet: 0, surfaced: today, deduped: 0, today, last_event_at: now, last_poll_at: now, last_error: null });

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  calls = [];
  refuse = null;
  github = null;
  adoptSuperOn(false);
  resetSuperStoreForTests();
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  storage.removeItem(SUPER_OPEN_COOKIE);
  writeListFilter(NO_LIST_FILTER);
  resetListFilterForTests();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ path, method, body });
    if (path.startsWith('/api/inbox/super')) {
      if (method === 'POST' && refuse) return Response.json(refuse, { status: refuse.code === 'window_only' ? 403 : 422 });
      if (method === 'POST') return Response.json({ super: { ...record('sch_01M9SUPERWNDW0000000000NE', String(body?.name), String(body?.grouping)) } }, { status: 201 });
      // The paged read of a super thread's events (the server's `/quiet`), as inbox-super-ledger.ts answers it.
      if (path.includes('/quiet?')) return Response.json({ items: [{ id: 'sev_1', key: 'gh:acme/harbor#212', title: 'Fix the retry loop in the uploader', reason: 'review_requested', count: 1, at: now, url: 'https://github.com/acme/harbor/pull/212', verdict: 'surfaced' }], next: null, counts: counts(4) });
      return Response.json({ super: [record(HARBOR, 'harbor PRs', 'per_item'), record(FERN, 'fern-api PRs', 'rolling')], counts: { [HARBOR]: counts(4), [FERN]: counts(1) }, sources: { github: github ?? { connected: true, state: 'ok', via: 'gh' } } });
    }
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
  storage.removeItem(SUPER_OPEN_COOKIE);
  writeListFilter(NO_LIST_FILTER);
  resetStorageBackend();
});

async function settle(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function TopLine() {
  const ui = useSuperLine({ row: null as ReactNode }, THREAD);
  return <div data-meta="">{ui.row}</div>;
}

async function draw(node: ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await settle();
}

const everything = () => (
  <>
    <SuperSection rows={ROWS} pick={(go) => go} phone={false} />
    <TopLine />
    <RowSlot row={superLook(ROWS[0]!, true)} session={null} project="scratch" tip={false} />
    <SuperDialogHost />
  </>
);
const superCalls = () => calls.filter((c) => c.path.startsWith('/api/inbox/super'));
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
  await settle();
};

test.skipIf(!hasDom)('off: nothing of super threads draws, reads or answers, even with a dialog asked for or a counts frame heard', async () => {
  await draw(everything());
  await act(async () => openSuperDialog({ kind: 'new' }));
  await act(async () => dispatchInboxFrame({ name: 'super-counts', data: JSON.stringify({ counts: { [HARBOR]: counts(9) } }), id: null }, { onRecord: () => {}, onStatus: () => {} }));
  await settle();
  // The row slot reads the look, which only draws a super thread's name while on: off, it is the project.
  const text = document.body.textContent ?? '';
  expect(text).not.toContain('Super threads');
  expect(text).not.toContain('every event');
  expect(text).not.toContain('New super thread');
  expect(document.querySelector('[data-super-section], [data-super-top], dialog, [data-super-tile]')).toBeNull();
  expect(superCalls()).toEqual([]);
  // Turned on later, the frame heard while off left nothing behind: the top line counts from the server's read.
  await act(async () => adoptSuperOn(true));
  await settle(50);
  expect(document.querySelector('[data-super-top]')?.textContent).toContain('4 today');
});

test.skipIf(!hasDom)('on: the group starts folded with how many have something new, reads nothing until opened, then lists them', async () => {
  adoptSuperOn(true);
  await draw(<SuperSection rows={ROWS} pick={(go) => go} phone={false} />);
  const head = document.querySelector('[data-sidebar-section="super"]')!;
  expect(head.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('[data-super-new]')?.textContent).toBe('1 new');
  expect(document.querySelectorAll('[data-super-row]').length).toBe(0);
  expect(superCalls()).toEqual([]);
  await click(head);
  await settle(50);
  expect(head.getAttribute('aria-expanded')).toBe('true');
  expect(superCalls().map((c) => c.method)).toEqual(['GET']);
  // The super threads, not the routines that share their records.
  const rows = [...document.querySelectorAll('[data-super-row]')];
  expect(rows.map((r) => r.textContent)).toEqual(['harbor PRs2 new', 'fern-api PRs']);
  // A press shows only that super thread's rows (the list filter); a second press shows every thread again.
  await click(rows[0]!);
  expect(JSON.parse(storage.getItem(LIST_FILTER_COOKIE) ?? '{}').supers).toEqual([HARBOR]);
  await click(document.querySelector(`[data-super-row="${HARBOR}"]`));
  expect(storage.getItem(LIST_FILTER_COOKIE)).toBeNull();
});

test.skipIf(!hasDom)('on: New super thread starts at its sources, and Start watching sends what the dialog shows', async () => {
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle(50);
  // GitHub is the one source: nothing is offered that does nothing. "An agent decides" (the server refuses
  // `needs_me`) is said as coming later, never a control.
  expect([...document.querySelectorAll('[data-super-source]')].map((b) => b.getAttribute('data-super-source'))).toEqual(['github']);
  const later = document.querySelector('[data-super-later]')!;
  expect(later.textContent).toContain('An agent decides');
  expect(later.closest('button, label') ?? later.querySelector('button, input, label, [role="radio"]')).toBeNull();
  expect(document.querySelectorAll('[data-super-kinds] input, [data-super-kinds] button').length).toBe(0);
  await click(document.querySelector('[data-super-source="github"]'));
  const set = async (selector: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await set('[data-super-name]', 'harbor PRs');
  await set('[data-super-repos]', 'acme/harbor');
  await click(document.querySelector('[data-super-reason="review_requested"]'));
  await click(document.querySelector('[data-super-grouping="rolling"]'));
  await click(document.querySelector('[data-super-save]'));
  await settle(50);
  const post = superCalls().find((c) => c.method === 'POST');
  expect(post?.path).toBe('/api/inbox/super');
  expect(post?.body).toMatchObject({ name: 'harbor PRs', triggers: [{ kind: 'github', repos: ['acme/harbor'], reasons: ['review_requested'] }], reach: 'every', grouping: 'rolling' });
  expect(post?.body?.icon).toBeUndefined();
  expect(document.querySelector('dialog')).toBeNull();
});

test.skipIf(!hasDom)('on: a ready-made starter fills the GitHub settings; Back returns to the sources', async () => {
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle(50);
  await click(document.querySelector('[data-super-starter="checks"]'));
  expect(document.querySelector<HTMLInputElement>('[data-super-name]')?.value).toBe('Checks');
  expect(document.querySelector<HTMLInputElement>('[data-super-reason="ci_activity"]')?.checked).toBe(true);
  await click(document.querySelector('[data-super-back]'));
  expect(document.querySelector('[data-super-source="github"]')).not.toBeNull();
  await click(document.querySelector('[data-super-starter="reviews"]'));
  await click(document.querySelector('[data-super-save]'));
  await settle(50);
  expect(superCalls().find((c) => c.method === 'POST')?.body).toMatchObject({ name: 'Review requests', triggers: [{ kind: 'github', reasons: ['review_requested'] }], reach: 'every', grouping: 'per_item' });
});

test.skipIf(!hasDom)("on: a refusal says the person's words by its code, and the dialog stays open", async () => {
  adoptSuperOn(true);
  refuse = { error: 'Super threads are changed in the Inbox window.', code: 'window_only' };
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle(50);
  await click(document.querySelector('[data-super-source="github"]'));
  await click(document.querySelector('[data-super-save]'));
  await settle(50);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Super threads are changed in the Inbox window.');
  refuse = { error: 'name: required.', code: 'validation_error', field: 'name' };
  await click(document.querySelector('[data-super-save]'));
  await settle(50);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Give it a name, up to 80 characters.');
  expect(document.querySelector('dialog')).not.toBeNull();
});

test.skipIf(!hasDom)("on: GitHub not signed in says so in the settings", async () => {
  adoptSuperOn(true);
  github = { connected: false, state: 'signed_out', via: null };
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle(50);
  await click(document.querySelector('[data-super-source="github"]'));
  await settle(50);
  expect(document.querySelector('[data-super-github="signed_out"]')?.textContent).toContain('Not signed in to GitHub');
});

test.skipIf(!hasDom)('on: the thread top line names its super thread and opens its settings', async () => {
  adoptSuperOn(true);
  await draw(
    <>
      <TopLine />
      <SuperDialogHost />
    </>,
  );
  await settle(50);
  // The super thread's events today, from the server's counts; a `super-counts` frame moves them.
  const top = document.querySelector(`[data-super-top="${HARBOR}"]`)!;
  expect(top.textContent).toContain('harbor PRs');
  expect(top.textContent).toContain('every event, no AI · 4 today');
  await act(async () => dispatchInboxFrame({ name: 'super-counts', data: JSON.stringify({ counts: { [HARBOR]: counts(5) } }), id: null }, { onRecord: () => {}, onStatus: () => {} }));
  expect(top.textContent).toContain('· 5 today');
  await click(top);
  await settle(50);
  expect(document.querySelector<HTMLInputElement>('[data-super-name]')?.value).toBe('harbor PRs');
  expect(document.querySelector('[data-super-github="ok"]')).not.toBeNull();
  // Its recent events: the paged read, asking for what reached the Inbox (Step 1 records no `quiet`). No test event
  // is offered: the server's test route writes one into the Inbox.
  const quiet = superCalls().find((c) => c.path.includes('/quiet?'))!;
  expect(new URL(quiet.path, 'http://x').searchParams.get('verdicts')).toBe('surfaced,digest');
  expect(document.querySelector('[data-super-event="gh:acme/harbor#212"]')?.textContent).toContain('Fix the retry loop in the uploader');
  expect(superCalls().some((c) => c.path.endsWith('/test'))).toBe(false);
});

test.skipIf(!hasDom)('on: a super row names its super thread where the project sits, with its mark in the agents place', async () => {
  adoptSuperOn(true);
  const look = superLook(ROWS[0]!, true);
  await draw(
    <>
      <RowSlot row={look} session={null} project="scratch" tip={false} />
      <SuperTile row={look} />
    </>,
  );
  expect(document.querySelector('[data-super-sender]')?.textContent).toBe('harbor PRs');
  expect(document.querySelector('[data-super-tile="github"]')?.getAttribute('aria-label')).toBe('GitHub');
  expect(document.body.textContent).not.toContain('scratch');
});
