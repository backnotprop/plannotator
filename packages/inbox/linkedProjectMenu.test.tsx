/**
 * A linked computer's project in the sidebar (mark `project-writes`): its ⋯ offers Rename… as this computer's projects
 * do, and the rename warning offers to combine it only with another project of its own computer. The real Sidebar and
 * ProjectRow; only the window's callbacks are stand-ins.
 *
 * What this catches: Rename… left out of a linked computer's project whose Inbox takes it; Rename… offered on a
 * computer too old to take it; a Combine offered across two computers (the window never combines across them).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProjectFolder } from './api';
import type { SidebarProps } from './components/Sidebar';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setSelfMachine, resetMachineRoutes } = await import('./inboxUrl');

const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MINI = `ibx_01K${'0'.repeat(22)}N`;
const OLD = `ibx_01K${'0'.repeat(22)}L`;
const folder = (id: string, name: string, machine: string) => ({ id, name, root: `/code/${name}`, key: id, created_at: '2026-12-01T00:00:00Z', threads: 1, unread: 0, listed: 1, machine }) as unknown as ProjectFolder;
const HERE = folder('prj_here', 'docs', SELF);
const MINI_SITE = folder('prj_mini_site', 'site', MINI);
const MINI_DOCS = folder('prj_mini_docs', 'notes', MINI);
const OLD_WEB = folder('prj_old_web', 'web', OLD);

let root: Root | null = null;
let host: HTMLElement | null = null;
let renamed: [string, string | null][] = [];

beforeEach(() => {
  if (!hasDom) return;
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio' },
    { id: MINI, name: 'Mini', marks: ['project-writes'], list_cursor: 1, state: 'online' },
    { id: OLD, name: 'Laptop', marks: [], list_cursor: 1, state: 'online' },
  ]);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  renamed = [];
  document.body.innerHTML = '';
  resetMachineRoutes();
});

function draw() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  const noop = () => {};
  const props = {
    page: 'inbox',
    projectId: null,
    inboxCount: 4,
    projects: [HERE, MINI_SITE, MINI_DOCS, OLD_WEB],
    projectCounts: new Map([HERE, MINI_SITE, MINI_DOCS, OLD_WEB].map((p) => [p.id, 1])),
    update: null,
    restarting: false,
    updated: null,
    pins: [],
    onInbox: noop,
    onProject: noop,
    onSettings: noop,
    onUpdate: noop,
    onWhatsNew: noop,
    onMachine: noop,
    onProjectAction: noop,
    onProjectRename: async (id: string, name: string | null) => {
      renamed.push([id, name]);
      return true;
    },
    onProjectCombine: async () => true,
  } as unknown as SidebarProps;
  act(() => root!.render(<SidebarProvider>{<Sidebar {...props} />}</SidebarProvider>));
}

async function openMenu(projectId: string) {
  const more = document.querySelector<HTMLElement>(`[data-pmore="${projectId}"]`)!;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    more.click();
  });
}

const renameItem = () => document.querySelector<HTMLElement>('[data-project-action="rename"]');
const field = () => document.querySelector<HTMLInputElement>('[data-project-name-field]');

async function type(text: string) {
  const input = field()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.skipIf(!hasDom)("a linked computer's project is renamed as this computer's are, and combines only with its own computer's", async () => {
  draw();
  await openMenu(MINI_SITE.id);
  expect(renameItem()).not.toBeNull();
  await act(async () => {
    renameItem()!.click();
  });
  // "docs" is this computer's project: no Combine across computers.
  await type('docs');
  expect(document.querySelector('[data-project-clash]')).toBeNull();
  // "notes" is Mini's own: the warning offers it.
  await type('notes');
  expect(document.querySelector(`[data-project-combine="${MINI_DOCS.id}"]`)).not.toBeNull();
  await type('site two');
  await act(async () => {
    field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  expect(renamed).toEqual([[MINI_SITE.id, 'site two']]);
});

test.skipIf(!hasDom)('a computer too old to take it offers no Rename… on its projects', async () => {
  draw();
  await openMenu(OLD_WEB.id);
  expect(document.querySelector(`[data-project-menu="${OLD_WEB.id}"]`)).not.toBeNull();
  expect(renameItem()).toBeNull();
});
