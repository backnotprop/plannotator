/**
 * The Inbox page's first run (app/firstRun.ts). What this catches: a person whose only threads are super threads (rows
 * in the server's hidden backing project, left out of the list's `projects`) seeing "Two ways to start" instead of
 * their rows; or an empty Inbox losing its first run.
 */
import { expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { isFirstRun } from './firstRun';

const row = { thread_id: 'msg_01M9SUPERFIRSTRUN00000001', project_id: 'prj_hidden', super: { id: 'sch_1', name: 'harbor PRs', source: 'github' } } as unknown as InboxListRow;

test('an empty Inbox is a first run; a list not read yet is not', () => {
  expect(isFirstRun({ projects: [], sections: [{ id: 'new', label: 'New', threads: [] }] } as never)).toBe(true);
  expect(isFirstRun(null)).toBe(false);
});

test("rows in no listed project (super threads' hidden one) are not a first run", () => {
  expect(isFirstRun({ projects: [], sections: [{ id: 'new', label: 'New', threads: [row] }] } as never)).toBe(false);
});
