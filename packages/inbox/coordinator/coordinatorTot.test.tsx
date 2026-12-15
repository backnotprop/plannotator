/**
 * A coordinator's Tot in the window (TotPicker.tsx, coordinatorStore.ts `tot`, TotMark.tsx), no server: the record and
 * the agents set as reads would leave them, the saves answered by a stand-in fetch. What this catches: the automatic Tot
 * chosen over a face picked for the agent closing the picker and changing nothing; a pick missing from the coordinator's
 * messages in its workers' threads or from its lines in a peek, a linked computer's too; refused picks leaving a face
 * nobody kept; Change Tot pressed with a key in a narrow window leaving the keys nothing to move; and each face walking
 * every coordinator to find its own.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxListRow, InboxMessageWire } from '@plannotator/core/inbox-types';
import { automaticTot, COORDINATOR_TOTS, type CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
/** A window 700 px wide on a computer: the phone's layout, no touch. */
let narrow = false;
const realMatchMedia = hasDom ? window.matchMedia : undefined;
const { setInboxAgents } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');
const faces = (hasDom ? await import('../agents/agentFaces') : {}) as typeof import('../agents/agentFaces');
const store = (hasDom ? await import('./coordinatorStore') : {}) as typeof import('./coordinatorStore');
const totPick = (hasDom ? await import('./totPick') : {}) as typeof import('./totPick');
const { TOT_ART } = (hasDom ? await import('./totman') : {}) as typeof import('./totman');

const at = new Date().toISOString();
const CHAT = 'msg_chat';
const ID = 'coo_01KBZ7Q4M2X8N3P5R6S7T8V9W0';
const record = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({ id: ID, thread_id: CHAT, name: 'Release desk', created_at: at, managed: [], ...over });
const chatAgent = { id: 'lch_chat', session: 'ses_chat', host: 'claude-code', state: 'idle', launch: { id: 'lch_chat', thread_id: CHAT } } as unknown as InboxAgent;

let root: Root | null = null;
const realFetch = globalThis.fetch;
beforeEach(() => {
  if (!hasDom) return;
  narrow = false;
  const query = (media: string) => ({ media, matches: narrow && media.startsWith('(max-width: 767px)'), addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  setInboxAgents([{ agents: [chatAgent], total: 1, ended_today: 0 }]);
  faces.resetAgentFaces();
});
afterEach(() => {
  if (!hasDom) return;
  act(() => totPick.closeTotPicker());
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  (window as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia;
  store.resetCoordinatorsForTest();
});

async function render(node: ReactNode): Promise<HTMLElement> {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return host;
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const until = async (ok: () => unknown) => {
  for (let i = 0; i < 60 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};
/** The owner's answers: every save kept as sent, or whatever `answer` says. */
function owner(kept: InboxCoordinator, answer?: (tot: CoordinatorTot | null) => Promise<Response>) {
  const asked: { path: string; tot: CoordinatorTot | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method !== 'POST' || !path.endsWith('/tot')) return new Response('{}', { status: 404 });
    const { tot } = JSON.parse(String(init.body)) as { tot: CoordinatorTot | null };
    asked.push({ path, tot });
    return answer ? answer(tot) : Response.json({ serverSession: 's', ok: true, coordinator: { ...kept, tot: tot ?? undefined } });
  }) as unknown as typeof fetch;
  return asked;
}
const radios = () => [...document.querySelectorAll<HTMLButtonElement>('[data-tot-picker] [role="radio"]')];
const src = (el: Element | null | undefined) => el?.querySelector('img')?.getAttribute('src');

test.skipIf(!hasDom)("the automatic Tot chosen over a face picked for its agent shows, and is kept on the record", async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const asked = owner(record());
  store.setCoordinatorsForTest(true, [record()]);
  const host = await render(<CoordinatorFace chat={CHAT} host="claude-code" name="Release desk" size={30} place="head" />);
  await act(async () => faces.hearAgentFacesEvent({ faces: { lch_chat: { face: 'glass-teal', sessions: ['ses_chat'] } }, rev: 1 }));
  expect(host.querySelector('[data-agent-face]')?.getAttribute('data-agent-face')).toBe('glass-teal');

  await act(async () => totPick.openTotPicker(CHAT, 'head', null, false));
  await until(() => radios().length);
  // The agent's face shows, so no Tot is said to be the one shown; the keys still have a way in.
  expect(radios().filter((r) => r.getAttribute('aria-checked') === 'true')).toEqual([]);
  expect(radios().filter((r) => r.tabIndex === 0)).toHaveLength(1);

  const automatic = automaticTot(CHAT);
  await act(async () => radios().find((r) => r.dataset.tot === automatic)!.click());
  await settle();
  expect(asked.map((a) => a.tot)).toEqual([automatic]);
  expect(host.querySelector('.ib-co-face')?.getAttribute('data-co-tot')).toBe(automatic);
  expect(host.querySelector('[data-agent-face]')).toBeNull();
});

test.skipIf(!hasDom)("a pick shows on the coordinator's messages in other threads, a linked computer's too; without one its agent's face stays", async () => {
  const { HeadMark } = await import('../parts/MessageHead');
  const message = { id: 'msg_w', thread_id: 'msg_w', author: { kind: 'user' }, body: 'Start on the changelog.', created_at: at, coordinator_note: { coordinator: ID, name: 'Release desk', host: 'claude-code', kind: 'start' } } as unknown as InboxMessageWire;
  store.setCoordinatorsForTest(true, [record()]);
  const host = await render(<HeadMark message={message} />);
  await settle();
  expect(host.querySelector('[data-co-tot]')).toBeNull();
  expect(host.querySelector('.ib-mk.ib-big')).not.toBeNull();

  await act(async () => store.setCoordinatorsForTest(true, [record({ tot: 'artist', machine: 'ibx_01JZSTVD10000000000000000S' })]));
  await until(() => host.querySelector('[data-co-tot]'));
  expect(host.querySelectorAll('.ib-mk')).toHaveLength(1);
  expect(src(host.querySelector('.ib-mk.ib-big[data-co-tot="artist"]'))).toBe(TOT_ART.artist);
});

test.skipIf(!hasDom)("a pick shows on the coordinator's own lines in a thread's peek", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { coordinatorPlaceOf } = await import('../../shared/inbox/coordinator-groups');
  const entry = { thread_id: 'msg_w', how: 'started' as const, from_message_id: null, added_at: at };
  const thread = {
    id: 'msg_w', name: 'Changelog', machine: null, agent: { key: 'a', name: 'Codex', host: 'codex' }, agentState: 'working', agentHere: true, agentEndedAt: null, terminal: null, running: true, created_at: at,
    last_agent_at: null, section: 'quiet', waiting_since: null, prompt: null, open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false,
  } as unknown as Parameters<typeof coordinatorPlaceOf>[0];
  const row = { thread_id: 'msg_w', thread_name: 'Changelog', subject: 'Changelog', last_at: at, project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', questions: { open: 0 } } as unknown as InboxListRow;
  const line = { id: 'msg_w', row, thread, machine: null, place: coordinatorPlaceOf(thread, Date.now()), entry };
  const lines = { lines: [line], byId: new Map([[line.id, line]]), groups: [{ group: 'working' as const, lines: [line] }] };
  const draw = (over: Partial<InboxCoordinator>) => <CoordinatorList coordinator={record({ managed: [entry], ...over })} lines={lines} onOpen={() => {}} face={{ host: 'claude-code', session: 'ses_chat' }} />;
  const host = await render(draw({ tot: 'artist' }));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-co-row="msg_w"]')!.click());
  expect(src(host.querySelector('[data-co-who="coordinator"] [data-co-tot="artist"]'))).toBe(TOT_ART.artist);
});

test.skipIf(!hasDom)('two picks refused in turn put back the Tot its owner kept; a slow first answer never shows over the newer pick', async () => {
  const kept = record({ tot: 'artist', machine: 'ibx_01JZSTVD10000000000000000S' });
  const answers: ((res: Response) => void)[] = [];
  const asked = owner(kept, () => new Promise<Response>((resolve) => answers.push(resolve)));
  store.setCoordinatorsForTest(true, [kept]);
  const drawn: (string | undefined)[] = [];
  function Probe() {
    const tot = store.coordinatorOfChat(store.useCoordinators(), CHAT)?.tot;
    if (drawn.at(-1) !== tot) drawn.push(tot);
    return null;
  }
  await render(<Probe />);
  const pick = (tot: CoordinatorTot) => act(async () => void store.coordinatorWrites.tot(ID, tot).catch(() => {}));
  const answer = async (n: number, res: Response) => {
    await until(() => answers.length > n);
    await act(async () => answers[n]!(res));
    await settle();
  };
  const refused = () => Response.json({ error: 'not_found' }, { status: 404 });

  await pick('detective');
  await pick('night-owl');
  await settle();
  // The second waits for the first, so the owner keeps the newest.
  expect(asked.map((a) => a.tot)).toEqual(['detective']);
  await answer(0, refused());
  await answer(1, refused());
  expect(asked.map((a) => a.tot)).toEqual(['detective', 'night-owl']);
  expect(drawn).toEqual(['artist', 'detective', 'night-owl', 'artist']);

  // The first kept, the second refused: the first, as its owner has it.
  await pick('librarian');
  await pick('photographer');
  const { machine: _machine, ...there } = kept;
  await answer(2, Response.json({ serverSession: 's', ok: true, coordinator: { ...there, tot: 'librarian' } }));
  await answer(3, refused());
  expect(drawn.slice(4)).toEqual(['librarian', 'photographer', 'librarian']);
});

test.skipIf(!hasDom)('Change Tot pressed with a key in a narrow window: the keys move and choose at once; a finger gets no focus ring', async () => {
  narrow = true;
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  const { CoordinatorNavMore } = await import('./CoordinatorNavMore');
  const asked = owner(record());
  store.setCoordinatorsForTest(true, [record({ tot: 'classic-totman' })]);
  await render(
    <>
      <CoordinatorFace chat={CHAT} host="claude-code" name="Release desk" size={20} place="nav" />
      <CoordinatorNavMore coordinator={record({ tot: 'classic-totman' })} name="Release desk" open onOpenChange={() => {}} />
    </>,
  );
  const item = () => document.querySelector<HTMLElement>('[data-coordinator-tot]')!;
  await until(item);
  const key = (el: Element, name: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  await act(async () => item().focus());
  await key(item(), 'Enter');
  await until(() => radios().includes(document.activeElement as HTMLButtonElement));
  expectFocusOn(radios()[0]!);
  await key(document.activeElement!, 'ArrowRight');
  expectFocusOn(radios()[1]!);
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await settle();
  expect(asked.map((a) => a.tot)).toEqual([COORDINATOR_TOTS[1]]);

  // A finger's tap on the same item.
  await act(async () => void item().dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, detail: 1, pointerType: 'touch' })));
  await until(() => radios().length);
  await settle();
  expect(radios()).toHaveLength(12);
  expect(radios().includes(document.activeElement as HTMLButtonElement)).toBe(false);
});

test.skipIf(!hasDom)("a face finds its coordinator without walking the others'", async () => {
  let reads = 0;
  const many = Array.from({ length: 300 }, (_, i) => {
    const c = record({ id: `coo_${i}`, name: `Desk ${i}` });
    return Object.defineProperty(c, 'thread_id', { enumerable: true, get: () => (reads++, `msg_${i}`) });
  });
  store.setCoordinatorsForTest(true, many);
  const { useChatAgent } = await import('./CoordinatorStillFace');
  let found: string | undefined;
  function Probe() {
    const list = store.useCoordinators();
    reads = 0;
    found = store.coordinatorOfChat(list, 'msg_299')?.name ?? undefined;
    useChatAgent('msg_299');
    return <i data-reads={reads} />;
  }
  const host = await render(<Probe />);
  expect(found).toBe('Desk 299');
  expect(host.querySelector('i')!.dataset.reads).toBe('0');
});

test.skipIf(!hasDom)("a delayed Tot acknowledgement cannot undo a later pick read from another window", async () => {
  const { CoordinatorFace } = await import('./CoordinatorPresence');
  store.setCoordinatorsForTest(true, [record()]);
  const host = await render(<CoordinatorFace chat={CHAT} host={null} name="Release desk" size={30} />);
  const pending = Promise.withResolvers<Response>();
  const first = record({ tot: 'artist' });
  let latest = first;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'POST' ? pending.promise : Response.json({ serverSession: 's', coordinators: [latest] })) as unknown as typeof fetch;
  let save!: Promise<InboxCoordinator>;
  await act(async () => { save = store.coordinatorWrites.tot(ID, 'artist'); });
  // The owner's two change events and their reads arrive before the first POST response.
  await act(async () => { await store.readCoordinators(); });
  latest = record({ tot: 'detective' });
  await act(async () => { await store.readCoordinators(); });
  await act(async () => {
    pending.resolve(Response.json({ serverSession: 's', ok: true, coordinator: first }));
    await save;
  });
  await settle();
  expect(src(host.querySelector('.ib-co-face'))).toBe(TOT_ART.detective);
});

test.skipIf(!hasDom)("leaving a chat while its picker is open does not consume the next sidebar click", async () => {
  const { CoordinatorTitle } = await import('./CoordinatorPresence');
  const { CoordinatorNavEntries } = await import('./CoordinatorParts');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  store.setCoordinatorsForTest(true, [record()]);
  const thread = { thread_id: CHAT, messages: [] } as unknown as Parameters<typeof CoordinatorTitle>[0]['thread'];
  const host = await render(<CoordinatorTitle coordinator={record()} thread={thread} />);
  await act(async () => totPick.openTotPicker(CHAT, 'head', null, false));
  await until(() => radios().length);
  expect(radios()).toHaveLength(12);
  let opened = false;
  await act(async () => root!.render(
    <QueryClientProvider client={client}>
      <CoordinatorNavEntries live={[record()]} current={null} wrap={() => () => { opened = true; }} />
    </QueryClientProvider>
  ));
  expect(radios()).toHaveLength(0);
  const entry = host.querySelector<HTMLButtonElement>('[data-coordinator-nav]')!;
  await act(async () => entry.click());
  const firstClick = opened;
  if (!opened) await act(async () => entry.click());
  expect(opened).toBe(true);
  expect(firstClick).toBe(true);
});

test.skipIf(!hasDom)("a cancelled long press on a tablet header does not swallow the next tap on a Tot", async () => {
  const { CoordinatorTitle } = await import('./CoordinatorPresence');
  const { HOLD_MS } = await import('../holdPress');
  const kept = record({ tot: 'artist' });
  const asked = owner(kept);
  store.setCoordinatorsForTest(true, [kept]);
  const thread = { thread_id: CHAT, messages: [] } as unknown as Parameters<typeof CoordinatorTitle>[0]['thread'];
  const host = await render(<CoordinatorTitle coordinator={kept} thread={thread} />);
  const header = host.querySelector('[data-co-head]')!;
  const touch = (target: Element, type: string) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', button: 0 }));
  });
  await touch(header, 'pointerdown');
  await act(() => new Promise((resolve) => setTimeout(resolve, HOLD_MS + 50)));
  await until(() => radios().length);
  await touch(header, 'pointercancel');
  const choice = radios().find((el) => el.dataset.tot === 'detective')!;
  const tap = async () => {
    await touch(choice, 'pointerdown');
    await touch(choice, 'pointerup');
    await touch(choice, 'click');
    await settle();
  };
  await tap();
  const firstTap = asked.length;
  if (!firstTap) await tap();
  expect(asked.map((a) => a.tot)).toEqual(['detective']);
  expect(firstTap).toBe(1);
});

test.skipIf(!hasDom)("a Tot saved, and the read its change brings, work out no coordinator's thread lines again", async () => {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const { useCoordinatorLines } = await import('./useCoordinatorLines');
  let reads = 0;
  const row = (id: string) =>
    Object.defineProperty(
      { thread_name: id, subject: id, section: 'quiet', created_at: at, last_at: at, resolved_at: null, participants: [], sent: null, waiting_since: null, project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', author: { kind: 'agent', host: 'codex', session: 'ses_w' }, questions: { open: 0, prompt: null } },
      'thread_id',
      { enumerable: true, get: () => (reads++, id) },
    );
  const desks = (tot?: CoordinatorTot) =>
    Array.from({ length: 5 }, (_, i) => record({ id: `coo_${i}`, thread_id: `msg_chat_${i}`, name: `Desk ${i}`, managed: [{ thread_id: `msg_w${i}`, how: 'started', from_message_id: null, added_at: at }], ...(i === 0 && tot ? { tot } : {}) }));
  const client = new QueryClient();
  putList(client, { sections: [{ id: 'quiet', threads: Array.from({ length: 20 }, (_, i) => row(`msg_w${i}`)) }], machines: [] } as unknown as Parameters<typeof putList>[1]);
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    Response.json({ serverSession: 's', ...(init?.method === 'POST' ? { ok: true, coordinator: desks('artist')[0] } : { coordinators: desks('artist') }) })) as unknown as typeof fetch;
  store.setCoordinatorsForTest(true, desks());
  const Desk = ({ chat }: { chat: string }) => {
    const c = store.coordinatorOfChat(store.useCoordinators(), chat)!;
    return <i data-tot={c.tot ?? ''} data-lines={useCoordinatorLines(c).lines.length} />;
  };
  const host = await render(<QueryClientProvider client={client}>{desks().map((c) => <Desk key={c.id} chat={c.thread_id} />)}</QueryClientProvider>);
  expect([...host.querySelectorAll('i')].map((el) => (el as HTMLElement).dataset.lines)).toEqual(['1', '1', '1', '1', '1']);
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  await act(async () => void (await store.coordinatorWrites.tot('coo_0', 'artist')));
  await act(async () => store.readCoordinators());
  expect(host.querySelector<HTMLElement>('i')!.dataset.tot).toBe('artist');
  expect(reads).toBe(0);
});
