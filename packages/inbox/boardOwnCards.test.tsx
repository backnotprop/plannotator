import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import type { BoardPageProps } from './board/BoardPage';

const hasDom = typeof document !== 'undefined';
const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const PERSON: InboxAuthor = { kind: 'person' };
const AT = '2026-12-01T09:00:00.000Z';
const HARBOR = 'prj_harbor';
const FERN = 'prj_fern';

function card(id: string, project: string | null, over: Partial<InboxCardWire> = {}): InboxCardWire {
  return {
    id,
    project_id: project,
    title: id,
    column: 'backlog',
    you: null,
    said: null,
    threads: [],
    prs: [],
    refs: [],
    agent: null,
    created_at: AT,
    created_by: PERSON,
    moved_at: AT,
    heard_at: AT,
    heard_by: PERSON,
    heard_seq: 5,
    dropped: null,
    aside_from: null,
    idempotency_key: null,
    notes: null,
    sent: null,
    ...over,
  } as InboxCardWire;
}

const PROJECTS = [
  { id: HARBOR, key: 'harbor', name: 'harbor', root: '/Users/ada/src/harbor', created_at: AT, threads: 1, unread: 0 },
  { id: FERN, key: 'fern-api', name: 'fern-api', root: '/Users/ada/src/fern-api', created_at: AT, threads: 1, unread: 0 },
] as BoardPageProps['projects'];

const stored = new Map<string, string>();
const posts: Record<string, unknown>[] = [];
let root: Root | null = null;
const restorers: Array<() => void> = [];

beforeEach(() => {
  stored.clear();
  posts.length = 0;
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  if (!hasDom) return;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://127.0.0.1:1').pathname;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/inbox/cards' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { project: string | null; title: string };
      posts.push(body);
      return json({ card: card('crd_made', body.project, { title: body.title }) });
    }
    if (path === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/ada', projects: [] });
    if (path === '/api/inbox/board/intro') return json({ show: false });
    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;
  restorers.push(() => void (globalThis.fetch = original));
});

afterEach(() => {
  resetStorageBackend();
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  while (restorers.length > 0) restorers.pop()!();
});

function draw(project: string | null = null) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const props: BoardPageProps = {
    view: 'lanes',
    mcpCommand: null,
    claimIntro: false,
    model: { serverSession: 's', cursor: 1, cards: [card('crd_dock', HARBOR, { title: 'Dock lights' }), card('crd_auth', FERN, { title: 'Token refresh' })], dropped_unseen: 0, seen_seq: 10 },
    error: null,
    visitLook: 10,
    handled: new Set(),
    projects: PROJECTS,
    defaultProject: HARBOR,
    home: '/Users/ada',
    phone: false,
    openCard: null,
    project,
    onOpenCard: () => {},
    rowOf: () => null as InboxListRow | null,
    onView: () => {},
    onMove: async () => null,
    onChanged: (changed) => {
      for (const card of changed === undefined ? [] : Array.isArray(changed) ? changed : [changed]) props.model = { ...props.model!, cards: [...props.model!.cards.filter((c) => c.id !== card.id), card] };
      redraw();
    },
    onProject: (project) => {
      props.project = project;
      redraw();
    },
    onSeeDrops: () => {},
    onOpenThread: () => {},
    onCreateThread: () => {},
  };
  const redraw = () => root!.render(<SidebarProvider><BoardPage {...props} /></SidebarProvider>);
  act(redraw);
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
  });
}

async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
  await settle();
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const row = (id: string) => $(`[data-board-list] .ib-bcard[data-card-id="${id}"]`);

test.if(hasDom)('New card with No project makes a card that lists with no project name, under the filter’s No project', async () => {
  draw();
  await settle();
  act(() => $('[data-board-new]')!.click());
  await settle();
  await act(async () => {
    const input = $('[data-new-card-title]') as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renew passport');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect($('[data-new-card-project]')!.dataset.newCardProject).toBe(HARBOR);
  await press($('[data-new-card-project]')!);
  await press($('[data-new-card-project-option="none"]')!);
  expect($('[data-new-card-project]')!.getAttribute('aria-label')).toBe('Project: No project. Change');
  await act(async () => $('[data-new-card-add]')!.click());
  await settle();
  expect(posts).toEqual([expect.objectContaining({ project: null, title: 'Renew passport' })]);
  expect($('[data-board-live]')!.textContent).toBe('Added “Renew passport” to Backlog, with no project.');

  act(() => $('[data-board-layout-pick="list"]')!.click());
  expect(row('crd_made')).not.toBeNull();
  expect(row('crd_made')!.querySelector('[data-row-project]')).toBeNull();
  expect(row('crd_dock')!.querySelector('[data-row-project]')!.textContent).toBe('harbor');

  await press($('[data-board-filter-button]')!);
  await press($('[data-board-project-option="none"]')!);
  expect($('[data-board-filter-token="project"] .ib-bflt-tok-l')!.textContent).toBe('No project');
  expect($('[data-board-filter-button]')!.getAttribute('aria-label')).toBe('Filter: No project');
  expect(row('crd_made')).not.toBeNull();
  expect(row('crd_dock')).toBeNull();
});

test.if(hasDom)('the No project filter with nothing in it says the plain empty Board, not a sentence about No project', async () => {
  draw('none');
  await settle();
  expect($('[data-board-empty="project"]')).toBeNull();
  expect($('[data-board-empty=""]')!.textContent).toContain('No cards yet');
});
