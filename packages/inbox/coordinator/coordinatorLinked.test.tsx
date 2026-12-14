/**
 * A coordinator on a linked computer in this window (mark `coordinators`; coordinatorStore.ts), no server: the window's
 * read and writes are answered by a stand-in fetch. What this catches: the window not asking for linked computers'
 * coordinators (`machines=1`), so their workers and chat stay ordinary rows in the main list; a far coordinator's
 * workers not folding under its entry; a press on it going to this Inbox instead of the computer it lives on, or its
 * answer losing which computer it is (the next press would go here).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

const hasDom = typeof document !== 'undefined';
const STUDIO = 'ibx_01JZSTVD10000000000000000S';
const ID = 'coo_01KBZ0000000000000000000AB';
const at = new Date().toISOString();
const far: InboxCoordinator = { id: ID, thread_id: 'msg_chat', name: 'Release week', created_at: at, machine: STUDIO, managed: [{ thread_id: 'msg_worker', how: 'adopted', from_message_id: null, added_at: at }] };

let root: Root | null = null;
const realFetch = globalThis.fetch;
afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  document.body.innerHTML = '';
  root = null;
  globalThis.fetch = realFetch;
  (await import('./coordinatorStore')).resetCoordinatorsForTest();
});

test.skipIf(!hasDom)("a linked computer's coordinator folds its workers here, its chat leaves the main list, and a press on it goes to that computer", async () => {
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    sent.push({ method, path, body: JSON.parse(String(init?.body ?? '{}')) });
    if (method === 'GET') return Response.json({ serverSession: 's', coordinators: path.includes('machines=1') ? [{ ...far }] : [] });
    // The far Inbox answers with its own record: no `machine` on it.
    const { machine: _machine, ...there } = far;
    return Response.json({ serverSession: 's', ok: true, coordinator: { ...there, instructions: { text: 'Propose first.', at } } });
  }) as typeof fetch;
  const store = await import('./coordinatorStore');
  store.setCoordinatorsForTest(true, []);
  await store.readCoordinators();

  // Studio's rows in the merged list: its coordinator's chat and worker leave the main list; an ordinary row stays.
  const row = (id: string) => ({ thread_id: id, thread_name: id, subject: id, machine: STUDIO, section: 'quiet', last_at: at, created_at: at, resolved_at: null, participants: [], sent: null, waiting_since: null, project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', author: { kind: 'agent', host: 'codex', session: 'ses_worker' }, questions: { open: 0, prompt: null } });
  const sections = [{ id: 'quiet', threads: ['msg_chat', 'msg_worker', 'msg_other'].map(row) }] as unknown as InboxListSection[];
  let live: readonly InboxCoordinator[] = [];
  let main: string[] = [];
  function Probe() {
    live = store.useCoordinators().live;
    main = store.withoutCoordinators(sections, store.useCoordinatorListIds())[0]!.threads.map((r) => r.thread_id);
    return null;
  }
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const { CoordinatorInbox } = await import('./CoordinatorInbox');
  const client = new QueryClient();
  putList(client, { sections, machines: [{ id: STUDIO, name: 'Studio', state: 'online' }] } as unknown as Parameters<typeof putList>[1]);
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
  expect(sent[0]).toMatchObject({ method: 'GET', path: '/api/inbox/coordinators?machines=1' });
  expect(live.map((c) => [c.id, c.machine])).toEqual([[ID, STUDIO]]);
  expect(main).toEqual(['msg_other']);

  // Its entry above the list: its worker folds under it.
  await act(async () => root!.render(<QueryClientProvider client={client}><Probe /><CoordinatorInbox live={live} onOpen={() => {}} /></QueryClientProvider>));
  const entry = host.querySelector(`[data-co-inbox="${ID}"]`)!;
  expect(entry.querySelector('.ib-co-n')?.textContent).toBe('1 thread');
  await act(async () => entry.querySelector<HTMLButtonElement>('.ib-co-inbox-head [aria-expanded]')!.click());
  expect([...entry.querySelectorAll<HTMLElement>('[data-co-child]')].map((b) => b.dataset.coChild)).toEqual(['msg_worker']);

  // A press goes to Studio through the forward; its answer stays Studio's, so the next press goes there too.
  await act(async () => void (await store.coordinatorWrites.instructions(ID, 'Propose first.')));
  await act(async () => void (await store.coordinatorWrites.end(ID)));
  expect(sent.filter((s) => s.method === 'POST').map((s) => s.path)).toEqual([`/api/inbox/m/${STUDIO}/coordinators/${ID}/instructions`, `/api/inbox/m/${STUDIO}/coordinators/${ID}/end`]);
  expect(live.find((c) => c.id === ID)?.machine).toBe(STUDIO);
});
