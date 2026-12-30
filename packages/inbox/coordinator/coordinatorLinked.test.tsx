/**
 * A coordinator on a linked computer in this window (mark `coordinators`; coordinatorStore.ts), no server: the window's
 * read and writes are answered by a stand-in fetch. What this catches: the window not asking for linked computers'
 * coordinators (`machines=1`), so their workers stay rows in the main list; a far coordinator's chat missing from it (it
 * is an ordinary row); its workers missing from its lines; a press on it going to this Inbox instead of the computer it lives on, or its
 * answer losing which computer it is (the next press would go here); a far coordinator's worker archived or snoozed
 * there (the list's `coordinator_rows` and `snoozed`) missing from its lines, or read as this computer's.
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

test.skipIf(!hasDom)("a linked computer's coordinator holds its workers here, its chat stays an ordinary row, and a press on it goes to that computer", async () => {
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

  // Studio's rows in the merged list: its coordinator's worker leaves the main list; its chat stays in its place, as any row.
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
  const client = new QueryClient();
  putList(client, { sections, machines: [{ id: STUDIO, name: 'Studio', state: 'online' }] } as unknown as Parameters<typeof putList>[1]);
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
  expect(sent[0]).toMatchObject({ method: 'GET', path: '/api/inbox/coordinators?machines=1' });
  expect(live.map((c) => [c.id, c.machine])).toEqual([[ID, STUDIO]]);
  expect(main).toEqual(['msg_chat', 'msg_other']);

  // A press goes to Studio through the forward; its answer stays Studio's, so the next press goes there too.
  await act(async () => void (await store.coordinatorWrites.instructions(ID, 'Propose first.')));
  await act(async () => void (await store.coordinatorWrites.end(ID)));
  expect(sent.filter((s) => s.method === 'POST').map((s) => s.path)).toEqual([`/api/inbox/m/${STUDIO}/coordinators/${ID}/instructions`, `/api/inbox/m/${STUDIO}/coordinators/${ID}/end`]);
  expect(live.find((c) => c.id === ID)?.machine).toBe(STUDIO);
});

test.skipIf(!hasDom)("a linked computer's coordinator lists its workers archived or snoozed there, each as that computer's", async () => {
  globalThis.fetch = (async () => Response.json({ serverSession: 's', coordinators: [] })) as unknown as typeof fetch;
  const store = await import('./coordinatorStore');
  const held = (thread_id: string) => ({ thread_id, how: 'adopted' as const, from_message_id: null, added_at: at });
  const coordinator: InboxCoordinator = { ...far, managed: [held('msg_worker'), held('msg_archived'), held('msg_snoozed')] };
  store.setCoordinatorsForTest(true, [coordinator]);
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ thread_id: id, thread_name: id, subject: id, machine: STUDIO, section: 'quiet', last_at: at, created_at: at, resolved_at: null, participants: [], sent: null, waiting_since: null, project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', author: { kind: 'agent', host: 'codex', session: `ses_${id}` }, questions: { open: 0, prompt: null }, ...extra });
  const until = new Date(Date.now() + 86_400_000).toISOString();
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const { useCoordinatorLines } = await import('./useCoordinatorLines');
  const client = new QueryClient();
  // Studio's merged list here: its archived worker only in `coordinator_rows`, its snoozed one only in `snoozed`.
  putList(client, {
    sections: [{ id: 'quiet', threads: [row('msg_chat'), row('msg_worker')] }],
    snoozed: [row('msg_snoozed', { snoozed: { until, at } })],
    coordinator_rows: [row('msg_archived', { resolved_at: at, resolved_by: 'person' })],
    machines: [{ id: STUDIO, name: 'Studio', state: 'online' }],
  } as unknown as Parameters<typeof putList>[1]);
  let lines: ReturnType<typeof useCoordinatorLines> | null = null;
  function Probe() {
    lines = useCoordinatorLines(coordinator);
    return null;
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
  const there = lines!.lines.map((line) => [line.id, line.row.machine]).sort();
  expect(there).toEqual([['msg_archived', STUDIO], ['msg_snoozed', STUDIO], ['msg_worker', STUDIO]]);
  // The archived one is in Done, as a local archived worker's is.
  expect(lines!.groups.find((g) => g.group === 'done')?.lines.map((line) => line.id)).toEqual(['msg_archived']);
});

test.skipIf(!hasDom)("a linked computer's coordinator's Looks after reads that computer's projects and folders, and its ticks go there", async () => {
  const reads: string[] = [];
  const posts: string[] = [];
  const projects = (list: [string, string][]) => list.map(([id, name]) => ({ id, name, root: `/Users/sam/src/${name}`, exists: true }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if ((init?.method ?? 'GET') !== 'GET') {
      posts.push(path);
      return Response.json({ serverSession: 's', ok: true, coordinator: { ...far, machine: undefined, settings: { looks_after: ['prj_harbor', 'prj_docs'] } } });
    }
    reads.push(path);
    if (path.includes('/launch/folders')) return Response.json({ path: '~/', exists: true, folders: ['notes'] });
    // Studio's own sessions read would list this computer's projects instead.
    const mine = path.startsWith(`/api/inbox/m/${STUDIO}/`);
    return Response.json({ serverSession: 's', home: '/Users/sam', projects: [], launch: { agents: [], projects: projects(mine ? [['prj_harbor', 'harbor'], ['prj_docs', 'docs-site']] : [['prj_fern', 'fern-api']]) } });
  }) as typeof fetch;
  const store = await import('./coordinatorStore');
  const coordinator: InboxCoordinator = { ...far, settings: { looks_after: ['prj_harbor'] } as InboxCoordinator['settings'] };
  store.setCoordinatorsForTest(true, [coordinator]);
  const { CoordinatorProjects } = await import('./CoordinatorProjects');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<CoordinatorProjects coordinator={coordinator} names={new Map()} />));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-co-projects]')!.click());
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(reads[0]).toStartWith(`/api/inbox/m/${STUDIO}/sessions`);
  const options = () => [...host.querySelectorAll<HTMLElement>('[data-compose-folder-option]')].map((o) => [o.dataset.composeFolderOption, o.getAttribute('aria-selected')]);
  expect(options()).toEqual([
    ['prj_harbor', 'true'],
    ['prj_docs', 'false'],
  ]);
  await act(async () => host.querySelector<HTMLElement>('[data-compose-folder-option="prj_docs"]')!.click());
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(posts).toEqual([`/api/inbox/m/${STUDIO}/coordinators/${ID}/settings`]);
  // "Add a folder…" browses that computer's folders.
  await act(async () => host.querySelector<HTMLElement>('[data-compose-folder-other]')!.click());
  await act(async () => new Promise((done) => setTimeout(done, 400)));
  expect(reads.filter((p) => p.includes('/launch/folders')).every((p) => p.startsWith(`/api/inbox/m/${STUDIO}/launch/folders`))).toBe(true);
  expect(reads.some((p) => p.includes('/launch/folders'))).toBe(true);
});

test.skipIf(!hasDom)("Looks after lists the linked computers' projects under their names; a tick there is saved as that computer's, and one on a computer that is away can be taken out", async () => {
  const MINI = 'ibx_01JZSTVD10000000000000000M';
  const posts: Record<string, unknown>[] = [];
  const here = { ...far, machine: undefined, settings: { looks_after: ['prj_harbor'], linked: [{ machine: MINI, project: 'prj_quill', name: 'quill-docs', computer: 'Mac mini' }] } } as unknown as InboxCoordinator;
  let kept = here;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if ((init?.method ?? 'GET') !== 'GET') {
      const body = JSON.parse(String(init?.body)) as { settings: object };
      posts.push(body.settings as Record<string, unknown>);
      kept = { ...kept, settings: { ...kept.settings!, ...body.settings } };
      return Response.json({ serverSession: 's', ok: true, coordinator: kept });
    }
    const harbor = { id: 'prj_harbor', name: 'harbor', root: '/Users/sam/src/harbor' };
    if (path.endsWith('/coordinators/projects')) {
      return Response.json({
        computers: [
          { machine: 'ibx_01JZSTVD10000000000000000A', name: 'MacBook', self: true, home: '/Users/sam', projects: [harbor] },
          { machine: STUDIO, name: 'Studio', home: '/Users/sam', projects: [{ id: 'prj_ledger', name: 'ledger', root: '/Users/sam/src/ledger' }] },
          { machine: MINI, name: 'Mac mini', away: true, home: null, projects: [] },
        ],
      });
    }
    return Response.json({ serverSession: 's', home: '/Users/sam', projects: [], launch: { agents: [], projects: [{ ...harbor, exists: true }] } });
  }) as typeof fetch;
  const store = await import('./coordinatorStore');
  store.setCoordinatorsForTest(true, [here]);
  const { CoordinatorProjects } = await import('./CoordinatorProjects');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = () => act(async () => root!.render(<CoordinatorProjects coordinator={kept} names={new Map()} />));
  const press = async (selector: string) => {
    await act(async () => host.querySelector<HTMLElement>(selector)!.click());
    await act(async () => new Promise((done) => setTimeout(done, 20)));
    await draw();
  };
  await draw();
  await press('[data-co-projects]');
  const options = () => [...host.querySelectorAll<HTMLElement>('[data-compose-folder-option]')].map((o) => [o.dataset.composeFolderMachine ?? 'here', o.dataset.composeFolderOption, o.getAttribute('aria-selected')]);
  expect(options()).toEqual([['here', 'prj_harbor', 'true'], [STUDIO, 'prj_ledger', 'false'], [MINI, 'prj_quill', 'true']]);
  // One "All projects", one "Add a folder…": the coordinator's own computer's.
  expect([host.querySelectorAll('[data-compose-folder-all]').length, host.querySelectorAll('[data-compose-folder-other]').length]).toEqual([1, 1]);
  await press('[data-compose-folder-option="prj_ledger"]');
  await press('[data-compose-folder-option="prj_quill"]');
  expect(posts).toEqual([
    { linked: [here.settings!.linked![0], { machine: STUDIO, project: 'prj_ledger', name: 'ledger', computer: 'Studio' }] },
    { linked: [{ machine: STUDIO, project: 'prj_ledger', name: 'ledger', computer: 'Studio' }] },
  ]);
  expect(options().at(-1)).toEqual([STUDIO, 'prj_ledger', 'true']);
});
