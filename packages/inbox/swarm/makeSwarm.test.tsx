/**
 * Make this a swarm in the window (swarm/MakeSwarm.tsx), over a mocked fetch. What this catches:
 * - the opened "N sessions" list of a thread with two agents not offering it while Swarm is on, or its press not
 *   posting `threads/:id/swarm/start` and reading the thread again;
 * - the reply box's add line not offering it (or offering it to an Ask, or with one agent in all), its press not
 *   saying that Send makes the swarm too, or Send then not making it (or making it after a Send that only asked);
 * - any of it while Swarm is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView, TagMode } from '../api';
import type { TagOption } from '../tags';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { TagModeNote } = (hasDom ? await import('../components/TagPicker') : {}) as typeof import('../components/TagPicker');
const { useSwarmAddLink, swarmAddOffer } = (hasDom ? await import('./MakeSwarm') : {}) as typeof import('./MakeSwarm');
const { adoptSwarmOn } = (hasDom ? await import('./swarmOn') : {}) as typeof import('./swarmOn');
const { MakeSwarmFoot } = (hasDom ? await import('./MakeSwarm') : {}) as typeof import('./MakeSwarm');
const { swarmApi } = (hasDom ? await import('./swarmApi') : {}) as typeof import('./swarmApi');
const { InboxHeldError, heldWords } = (hasDom ? await import('../api') : {}) as typeof import('../api');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-08T10:00:00.000Z' };
const ROOT_ID = 'msg_01M9MAKESWARM000000000000A';

/** Charlie Dunn's message to Claude Code and Codex, and each one's reply: two agents, not a swarm. */
function twoAgents(): InboxThread {
  const at = (m: number) => `2026-12-08T10:0${m}:00.000Z`;
  const root = { id: ROOT_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: 'Release notes for 2.4', body: 'Write the release notes for 2.4.', created_at: at(1), resolved_at: null, idempotency_key: 'c1', to: { host: 'claude-code', session: 'ses_claude' }, started_by_person: true, tags: [{ host: 'codex', session: 'ses_codex', wakes: true }] } as InboxMessageWire;
  const reply = (id: string, host: string, session: string, body: string, m: number): InboxMessageWire => ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: ROOT_ID, author: { kind: 'agent', host, session, name: null }, subject: null, body, created_at: at(m), resolved_at: null, idempotency_key: null, wakes: true });
  const messages = [root, reply('msg_01M9MAKESWARM000000000000B', 'claude-code', 'ses_claude', 'I have the changelog.', 2), reply('msg_01M9MAKESWARM000000000000C', 'codex', 'ses_codex', 'I take the migration notes.', 3)];
  return { thread_id: ROOT_ID, project: PROJECT, subject: root.subject, thread_name: null, resolved_at: null, messages } as InboxThread;
}

const PI: TagOption = { id: 'ses_pi', label: 'Pi', host: 'pi', agent: 'Pi', detail: 'harbor · idle', group: 'Pi', owner: false, wakes: true, taggable: true, project: PROJECT.id };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posts = [];
  adoptSwarmOn(false);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    // Which thread the window shows, for its work line.
    if (path.endsWith('/machines/steps-watch')) return Response.json({});
    if (init?.method === 'POST') {
      posts.push(path);
      if (path.includes('/swarm/start')) return Response.json({ swarm: null, ghost: [] });
      if (path.endsWith('/draft')) return Response.json({ draft: null });
      return Response.json({ questions: [] });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: null, sessions: [] });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/charlie', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  adoptSwarmOn(false);
});

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function mount(node: ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

async function tap(target: Element | null | undefined) {
  if (!target) throw new Error('nothing to press');
  act(() => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
  await settle();
}

test.skipIf(!hasDom)('the opened "N sessions" list offers Make this a swarm while Swarm is on; its press starts the swarm and reads the thread again', async () => {
  adoptSwarmOn(true);
  let changed = 0;
  mount(<ThreadPane thread={twoAgents()} sent={null} onQuestions={() => {}} onChanged={async () => void (changed += 1)} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  await settle();
  await tap(document.querySelector('.ib-ss-tog'));
  const make = document.querySelector('[data-make-swarm] button');
  expect(make?.textContent).toBe('Make this a swarm');
  const before = changed;
  await tap(make);
  await settle(10);
  expect(posts.filter((p) => p.includes(`/threads/${ROOT_ID}/swarm/start`))).toHaveLength(1);
  expect(changed).toBeGreaterThan(before);
});

test.skipIf(!hasDom)('Swarm off: the opened list has no Make this a swarm', async () => {
  mount(<ThreadPane thread={twoAgents()} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  await settle();
  await tap(document.querySelector('.ib-ss-tog'));
  expect(document.querySelector('.ib-ss-band')).not.toBeNull();
  expect(document.querySelector('[data-make-swarm]')).toBeNull();
  expect(document.body.textContent).not.toMatch(/swarm/i);
});

/** The reply box's add line, as Thread's composer wires it: the hook's link on TagModeNote, and its `sent` after a Send in the mode given. */
function AddLine({ agents, mode, tagged, onReady, changed, thread = ROOT_ID, starts = false }: { thread?: string; starts?: boolean; agents: string[]; mode: TagMode; tagged: TagOption[]; onReady: (sent: (mode: TagMode) => Promise<void>) => void; changed: () => void }) {
  const swarmAdd = useSwarmAddLink({ thread_id: thread }, agents.map((session) => ({ session })), changed, () => {});
  onReady((as) => swarmAdd.sent(!!swarmAddOffer(swarmAdd.link, tagged, as)?.armed, starts));
  return <TagModeNote tagged={tagged} mode={mode} onMode={() => {}} swarm={swarmAdd.link} />;
}

test.skipIf(!hasDom)('the add line offers Make this a swarm; pressed, it says so, and a Send that adds makes the swarm', async () => {
  adoptSwarmOn(true);
  let sent: (mode: TagMode) => Promise<void> = async () => {};
  let changed = 0;
  mount(<AddLine agents={['ses_claude']} mode="add" tagged={[PI]} onReady={(fn) => (sent = fn)} changed={() => void (changed += 1)} />);
  const link = () => document.querySelector('[data-tag-make-swarm]');
  expect(link()?.textContent).toBe('Make this a swarm');
  expect(document.querySelector('[data-tag-mode-words]')?.textContent).toBe('Adds Pi to this thread');
  // Not pressed: a Send that adds makes no swarm.
  await act(async () => sent('add'));
  expect(posts).toEqual([]);
  await tap(link());
  expect(document.querySelector('[data-tag-mode-words]')?.textContent).toBe('Adds Pi to this thread and makes it a swarm');
  expect(link()?.textContent).toBe('Just add');
  // A Send that only asked makes none; the one that adds does, once.
  await act(async () => sent('ask'));
  expect(posts).toEqual([]);
  await act(async () => sent('add'));
  expect(posts.filter((p) => p.includes(`/threads/${ROOT_ID}/swarm/start`))).toHaveLength(1);
  expect(changed).toBe(1);
  expect(link()?.textContent).toBe('Make this a swarm');
});

test.skipIf(!hasDom)('the add line has no Make this a swarm on an Ask, with one agent in all, or while Swarm is off', async () => {
  adoptSwarmOn(true);
  mount(<AddLine agents={['ses_claude']} mode="ask" tagged={[PI]} onReady={() => {}} changed={() => {}} />);
  expect(document.querySelector('[data-tag-mode="ask"]')).not.toBeNull();
  expect(document.querySelector('[data-tag-make-swarm]')).toBeNull();
  act(() => root!.render(<AddLine agents={[]} mode="add" tagged={[PI]} onReady={() => {}} changed={() => {}} />));
  expect(document.querySelector('[data-tag-mode="add"]')).not.toBeNull();
  expect(document.querySelector('[data-tag-make-swarm]')).toBeNull();
  act(() => adoptSwarmOn(false));
  act(() => root!.render(<AddLine agents={['ses_claude']} mode="add" tagged={[PI]} onReady={() => {}} changed={() => {}} />));
  expect(document.querySelector('[data-tag-mode="add"]')).not.toBeNull();
  expect(document.querySelector('[data-tag-make-swarm]')).toBeNull();
  expect(document.body.textContent).not.toMatch(/swarm/i);
});

test.skipIf(!hasDom)('a linked computer that starts agents from a reply but makes no swarm with them: the add line still makes it one after the Send', async () => {
  adoptSwarmOn(true);
  const far = 'msg_01M9MAKESWARM000000000000F';
  rememberMachine([far], 'ibx_01JZ5Q7M9K2N4P6R8T0V1W3X5Y');
  try {
    let sent: (mode: TagMode) => Promise<void> = async () => {};
    const codex = { ...PI, id: 'new:codex:1', label: 'New Codex', host: 'codex', agent: 'Codex', start: {} } as unknown as TagOption;
    mount(<AddLine thread={far} starts agents={['ses_claude']} mode="add" tagged={[PI, codex]} onReady={(fn) => (sent = fn)} changed={() => {}} />);
    await tap(document.querySelector('[data-tag-make-swarm]'));
    await act(async () => sent('add'));
    expect(posts.filter((p) => p.includes(`/threads/${far}/swarm/start`))).toHaveLength(1);
  } finally {
    resetMachineRoutes();
  }
});

/** The thread's linked computer is away: the start is held in the outbox (a 202), on its way, not failed. */
const LAPTOP = { id: 'ibx_laptop', name: 'Laptop', state: 'offline' } as unknown as MachineView;
const heldStart = () => {
  const entry = { key: 'k-start', machine: 'ibx_laptop', route: `threads/${ROOT_ID}/swarm/start`, state: 'queued', queued_at: '2026-12-08T10:05:00Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false } as OutboxView;
  return new InboxHeldError(entry, LAPTOP);
};

test.skipIf(!hasDom)('held for a linked computer that is away: the list foot shows the held status, never an error, and no second start goes', async () => {
  adoptSwarmOn(true);
  const startWas = swarmApi.start;
  let starts = 0;
  swarmApi.start = async () => {
    starts += 1;
    throw heldStart();
  };
  try {
    mount(<MakeSwarmFoot threadId={ROOT_ID} />);
    await tap(document.querySelector('[data-make-swarm] button'));
    await settle(10);
    expect(document.querySelector('[data-make-swarm] [role="alert"]')).toBeNull();
    expect(document.querySelector('[data-make-swarm]')?.textContent).toContain(heldWords(LAPTOP));
    // On its way: pressing again sends nothing more.
    await tap(document.querySelector('[data-make-swarm] button'));
    expect(starts).toBe(1);
  } finally {
    swarmApi.start = startWas;
  }
});

test.skipIf(!hasDom)('held from the add line: no "Not made a swarm", and the thread is read again', async () => {
  adoptSwarmOn(true);
  const startWas = swarmApi.start;
  swarmApi.start = async () => {
    throw heldStart();
  };
  try {
    let sent: (mode: TagMode) => Promise<void> = async () => {};
    let changed = 0;
    const failures: string[] = [];
    function Line() {
      const swarmAdd = useSwarmAddLink({ thread_id: ROOT_ID }, [{ session: 'ses_claude' }], () => void (changed += 1), (message) => failures.push(message));
      sent = (as) => swarmAdd.sent(!!swarmAddOffer(swarmAdd.link, [PI], as)?.armed);
      return <TagModeNote tagged={[PI]} mode="add" onMode={() => {}} swarm={swarmAdd.link} />;
    }
    mount(<Line />);
    await tap(document.querySelector('[data-tag-make-swarm]'));
    await act(async () => sent('add'));
    expect(failures).toEqual([]);
    expect(changed).toBe(1);
  } finally {
    swarmApi.start = startWas;
  }
});
