/**
 * The `ui` usage facts on a real list row (usageMarks.ts), as InboxList draws it with rows a real store gives: the
 * hover Archive button counts `ui.row.hover_archive`, an item of the row's menu (a right-click) counts its own fact,
 * and opening the menu or pressing the row itself counts nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. happy-dom has no `isTrusted`, so the
 * listener is given its own `trusted` (usageMarks.test.tsx checks the page's own).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor } from '@plannotator/core/inbox-types';
import type { UsageWindowFact } from '@plannotator/core/usage-metrics';
import { inboxListSections } from '../shared/inbox/list';
import { InboxStore } from '../shared/inbox/store';
import { hover, settle } from './testing/tooltip';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const marks = (hasDom ? await import('./usageMarks') : {}) as typeof import('./usageMarks');

const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };

const dirs: string[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let stop: (() => void) | null = null;
let counted: UsageWindowFact[] = [];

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
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  document.body.innerHTML = '';
});

/** A store with one question waiting (a row in Waiting on you). */
function draw(): string {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-inbox-usage-marks-list-'));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'harbor', root: '/work/harbor' });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: ':::question\nUse the spring tide table?\n- [ ] Yes\n- [ ] No\n:::' }).message;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <InboxList
          title="Inbox"
          path={null}
          sections={inboxListSections(store.listRows())}
          filtered={false}
          narrow={false}
          selectedThreadId={null}
          notice={null}
          onShowNew={() => {}}
          onOpen={() => {}}
          onMarkRead={() => {}}
          onMarkUnread={() => {}}
          onRowAction={() => {}}
          onSnooze={() => {}}
        />
      </SidebarProvider>,
    ),
  );
  stop = marks.installUsageMarks(document, (f) => counted.push(f), { trusted: () => true });
  // Only the presses: the window's own facts are usageMarks.test.tsx's.
  counted = [];
  return asked.id;
}

const rowOf = (id: string) => host!.querySelector<HTMLElement>(`.ib-lbody [data-row="${id}"] [data-thread-id]`)!;

test.skipIf(!hasDom)("a row's hover Archive counts ui.row.hover_archive; pressing the row itself counts nothing", () => {
  const id = draw();
  act(() => rowOf(id).click());
  expect(counted).toEqual([]);
  hover(rowOf(id));
  const archive = host!.querySelector<HTMLElement>(`[data-row="${id}"] [data-row-archive]`);
  expect(archive).not.toBeNull();
  act(() => archive!.click());
  expect(counted).toEqual(['ui.row.hover_archive']);
});

test.skipIf(!hasDom)("a row's menu (right-click): opening it counts nothing; Copy link and Archive each count their own item", async () => {
  const id = draw();
  const open = async () => {
    await act(async () => void rowOf(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 })));
    await settle(50);
  };
  await open();
  const menu = () => document.querySelector<HTMLElement>(`[data-row-menu="${id}"]`);
  expect(menu()).not.toBeNull();
  expect(counted).toEqual([]);
  const copy = menu()!.querySelector<HTMLElement>('[data-row-action="copy-link"]');
  expect(copy).not.toBeNull();
  await act(async () => copy!.click());
  expect(counted).toEqual(['ui.row.menu_copy']);
  await settle(50);
  if (!menu()) await open();
  const archive = menu()!.querySelector<HTMLElement>('[data-row-action="archive"]');
  expect(archive).not.toBeNull();
  await act(async () => archive!.click());
  expect(counted).toEqual(['ui.row.menu_copy', 'ui.row.menu_archive']);
});
