/**
 * The usage facts the address tells (routeUsage.ts, called by writeRoute): a thread opened, a project's list opened
 * from anywhere, and the Settings sections nothing else counts. Only the kind of page is read: never which thread,
 * project or section leaves (the facts are fixed names).
 */
import { expect, test } from 'bun:test';
import type { Route } from './app/route';
import { routeUsageFacts } from './routeUsage';

const list: Route = { page: 'inbox', project: null, thread: null };
const project = (id: string): Route => ({ page: 'inbox', project: id, thread: null });
const thread = (id: string, projectId: string | null = null): Route => ({ page: 'inbox', project: projectId, thread: id });
const settings = (section: string | null): Route => ({ page: 'settings', project: null, thread: null, section: section as never, pair: false });

test('opening a thread, from the list or from another thread, marks a thread opened; staying on it does not', () => {
  expect(routeUsageFacts(thread('msg_a'), list)).toEqual(['inbox.window.thread_opened']);
  expect(routeUsageFacts(thread('msg_b'), thread('msg_a'))).toEqual(['inbox.window.thread_opened']);
  expect(routeUsageFacts({ ...thread('msg_a'), artifacts: true }, thread('msg_a'))).toEqual([]);
  expect(routeUsageFacts(list, thread('msg_a'))).toEqual([]);
});

test("a project's list opened from anywhere marks it; another project's too; the same one again does not", () => {
  expect(routeUsageFacts(project('prj_harbor'), list)).toEqual(['ui.nav.project_page']);
  expect(routeUsageFacts(project('prj_harbor'), settings('general'))).toEqual(['ui.nav.project_page']);
  expect(routeUsageFacts(project('prj_ledger'), project('prj_harbor'))).toEqual(['ui.nav.project_page']);
  expect(routeUsageFacts(project('prj_harbor'), thread('msg_a', 'prj_harbor'))).toEqual(['ui.nav.project_page']);
  expect(routeUsageFacts(project('prj_harbor'), project('prj_harbor'))).toEqual([]);
  // A thread inside a project is a thread opened, not the project's list.
  expect(routeUsageFacts(thread('msg_a', 'prj_harbor'), project('prj_harbor'))).toEqual(['inbox.window.thread_opened']);
});

test('the Settings sections with no other signal each mark their own fact; the others, and staying, mark nothing', () => {
  const pairs: [string, string][] = [
    ['prompts', 'ui.settings.prompts'],
    ['cloud-agents', 'ui.settings.cloud_agents'],
    ['accounts', 'ui.settings.accounts'],
    ['activity', 'ui.settings.activity'],
    ['archived', 'ui.settings.archived'],
    ['storage', 'ui.settings.storage'],
  ];
  for (const [section, fact] of pairs) expect(routeUsageFacts(settings(section), settings(null))).toEqual([fact as never]);
  expect(routeUsageFacts(settings('general'), list)).toEqual([]);
  expect(routeUsageFacts(settings(null), list)).toEqual([]);
  expect(routeUsageFacts(settings('storage'), settings('storage'))).toEqual([]);
});
