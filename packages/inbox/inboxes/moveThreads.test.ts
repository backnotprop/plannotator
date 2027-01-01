/** Move to Inbox over two computers. Regressions: a thread left behind keeping its new place here, a move held for a computer that is away shown as lost, an Undo that misses a computer, and a card that moved with its thread counted as a thread. */
import { afterEach, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { INBOX_FIRST_ID, type InboxDef } from '../../shared/inbox/inbox-set';
import type { InboxToastModel } from '../components/Toast';
import { inboxUrl, rememberMachine, resetMachineRoutes, setLinkedMachines } from '../inboxUrl';
import { inboxOfRow, takeInboxes } from './current';
import { moveThreads } from './moveThreads';
import { useInboxToasts } from './useInboxes';

const first: InboxDef = { id: INBOX_FIRST_ID, name: 'Inbox', colour: 'violet', created_at: '' };
const home: InboxDef = { id: `box_${'0'.repeat(25)}1`, name: 'Home', colour: 'green', created_at: '' };
const far = `ibx_${'0'.repeat(26)}`;
const row = (id: string, more: object = {}) => ({ thread_id: id, ...more }) as unknown as InboxListRow;
const fetched = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetched;
  takeInboxes(undefined);
  resetMachineRoutes();
});

test('each computer is asked for its own threads; what was left alone goes back, and Undo reaches every computer', async () => {
  takeInboxes([first, home]);
  setLinkedMachines([{ id: far, name: 'Studio', marks: ['inboxes'], list_cursor: 1 }]);
  const [here, late, there] = [row('msg_here', { moved: 'move-0001' }), row('msg_late'), row('msg_there')];
  rememberMachine(['msg_there'], far);
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://inbox.test').pathname;
    const body = JSON.parse(String(init?.body));
    asked.push({ path, body });
    if (path.includes(far)) return Response.json({ outbox: { key: 'k', machine: far, state: 'queued' }, machine: { name: 'Studio', state: 'offline' } }, { status: 202 });
    return Response.json(body.undo ? { moved: [], skipped: [] } : { moved: [{ id: 'msg_here', from: INBOX_FIRST_ID }], skipped: [{ id: 'msg_late', why: 'a_later_reason' }] });
  }) as typeof fetch;
  const said: Omit<InboxToastModel, 'id'>[] = [];
  useInboxToasts((toast) => said.push(toast), (cause) => { throw cause; });

  await moveThreads([here, late, there], [], home, (n) => `${n} moved`);
  const [own, linked] = [inboxUrl('/threads/inbox'), inboxUrl('/threads/inbox', undefined, far)];
  expect(asked.map(({ path, body }) => [path, body.items])).toEqual([
    [own, [{ id: 'msg_here', after: 'move-0001' }, { id: 'msg_late', after: null }]],
    [linked, [{ id: 'msg_there', after: null }]],
  ]);
  expect([here, late, there].map(inboxOfRow)).toEqual([home.id, INBOX_FIRST_ID, home.id]);
  expect(said[0]).toMatchObject({ icon: 'clock', lead: '2 moved to Home', detail: '1 not moved · when Studio is back' });

  const { move } = asked[0]!.body;
  await said[0]!.onUndo!();
  expect(asked.slice(2).map(({ path, body }) => [path, body.undo])).toEqual([[own, move], [linked, move]]);
  // The list may not know of the move yet, or know only of it: either way the thread is back.
  expect([here, row('msg_here', { moved: move, inbox: home.id })].map(inboxOfRow)).toEqual([INBOX_FIRST_ID, INBOX_FIRST_ID]);
});

test('what went with a thread is said in threads: its card is not one', async () => {
  takeInboxes([first, home]);
  const along = [{ id: 'msg_a', from: INBOX_FIRST_ID }, { id: 'crd_a', from: INBOX_FIRST_ID }];
  let moved = along;
  globalThis.fetch = (async () => Response.json({ moved, skipped: [] })) as unknown as typeof fetch;
  const said: Omit<InboxToastModel, 'id'>[] = [];
  useInboxToasts((toast) => said.push(toast), (cause) => { throw cause; });
  await moveThreads([row('msg_a')], [], home, (n) => `${n} moved`);
  moved = [{ id: 'msg_b', from: INBOX_FIRST_ID }, { id: 'crd_b', from: INBOX_FIRST_ID }, { id: 'msg_child', from: INBOX_FIRST_ID }];
  await moveThreads([row('msg_b')], [], home, (n) => `${n} moved`);
  expect(said.map((toast) => toast.detail)).toEqual([undefined, '1 thread went with it']);
});
