/**
 * Mark done on a linked machine's thread (doneWrites.ts): a machine whose list was read without `done-marks` runs an
 * older Plannotator, so the window says to update it and sends nothing; one that has the mark gets the write.
 */
import { afterEach, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { doneWrites } from './doneWrites';
import { rememberMachine, resetMachineRoutes, setSelfMachine } from './inboxUrl';

const SELF = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZA';
const LAPTOP = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZB';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetMachineRoutes();
});

function world(marks: string[]) {
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio' },
    { id: LAPTOP, name: 'Laptop', marks, list_cursor: 3, state: 'online' },
  ]);
  rememberMachine(['msg_far'], LAPTOP);
  const posted: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    posted.push(String(url));
    return Response.json({ before: null, read: false });
  }) as typeof fetch;
  const toasts: { icon: string; lead: string }[] = [];
  const { markDone } = doneWrites({
    routeRef: { current: { thread: null } },
    closeOpen: () => {},
    afterWrite: async () => {},
    settleRow: () => {},
    showError: (cause) => toasts.push({ icon: 'warn', lead: String(cause) }),
    showToast: (toast) => toasts.push({ icon: toast.icon, lead: toast.lead }),
    say: () => {},
  });
  const row = { thread_id: 'msg_far', subject: 'Retry worker' } as InboxListRow;
  return { markDone, row, posted, toasts };
}

test('an older linked machine: Mark done says to update it, and sends nothing', async () => {
  const { markDone, row, posted, toasts } = world(['star', 'priority']);
  expect(await markDone(row, true)).toBe(false);
  expect(posted).toEqual([]);
  expect(toasts).toEqual([{ icon: 'warn', lead: 'Update Plannotator on Laptop to mark its threads done. Nothing changed.' }]);
});

test('a linked machine with done-marks: the write goes to that machine', async () => {
  const { markDone, row, posted, toasts } = world(['star', 'done-marks']);
  expect(await markDone(row, true)).toBe(true);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toContain(`/api/inbox/m/${LAPTOP}/threads/msg_far/done`);
  expect(toasts.map((t) => t.lead)).toEqual(['Marked done']);
});
