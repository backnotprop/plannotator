/**
 * The Pokémon tab is always in Sets (SetsBody.tsx, SetsStatus.tsx, iconSets.ts): for this machine's agents and a
 * linked machine's, before the site's list of sets is read, and when it cannot be read (with the reason and Try
 * again). The real AgentsSection and faces store; this Inbox's routes and the linked machine's faces route, each on
 * its own temp folder behind a fetch stand-in; the set fetcher reaches a stand-in of the site and its sources
 * (generated pictures, no network). No Inbox is started.
 *
 * What this catches: a linked machine's agent not offered the fetchable set; anything fetched from outside before
 * Sets asks; the set missing from Sets while the site's list is unread or cannot be read, or a silent failure, and a
 * Try again that does not read it again; a Get undone by an older list answer; a Get that fails with no word.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { createInboxAgentFacesFile } from '../../shared/inbox/agent-faces';
import { createInboxAgentFaces } from '../../server/inbox-agent-faces';
import { createBuiltInIconSets, createInboxIconSets } from '../../server/inbox-icon-sets';
import { createIconSetFetcher, INBOX_ICON_SETS_POINTER_DEFAULT } from '../../server/inbox-icon-set-fetch';
import { creature } from '../../../tests/helpers/fake-icon-set';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
  const query = (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
  Element.prototype.animate = function () {
    const finished = Promise.resolve();
    return { currentTime: 0, playbackRate: 1, finished, playState: 'running', play() {}, pause() {}, cancel() {}, finish() {} } as unknown as Animation;
  } as typeof Element.prototype.animate;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const { AgentsSection } = (hasDom ? await import('./AgentsSection') : {}) as typeof import('./AgentsSection');
const faces = (hasDom ? await import('./agentFaces') : {}) as typeof import('./agentFaces');
const motion = (hasDom ? await import('./motion') : {}) as typeof import('./motion');
const iconSets = (hasDom ? await import('./iconSets') : {}) as typeof import('./iconSets');
const { setInboxAgents } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');
const { setSelfMachine } = await import('../inboxUrl');
const { machinesModel } = await import('../machines');

const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MAC = `ibx_01K${'0'.repeat(22)}M`;
const SITE = join(import.meta.dir, '../../../apps/marketing/public');
const ART = Object.fromEntries((motion.AGENT_FACES ?? []).filter((face) => face !== 'agent').map((face) => [face, `<i data-art="${face}"></i>`])) as Parameters<typeof motion.setAgentFaceArt>[0];

let root: Root | null = null;
let realFetch: typeof fetch;
let here: ReturnType<typeof createInboxAgentFacesFile>;
let there: ReturnType<typeof createInboxAgentFacesFile>;
/** Every request the two Inboxes made outside, and whether the outside is reachable. */
let outside: string[] = [];
let offline = false;
/** The site no longer offers the set: its list names none, its manifest is a 404. */
let gone = false;
/** While set, the site's list of sets answers only once it resolves (a slow link). */
let pointerHeld: Promise<void> | null = null;
let letPointerGo = () => {};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const scratchDir = () => join(mkdtempSync(join(tmpdir(), 'pn-pokemon-easy-dom-')), 'inbox');

/** The site and its sources: the repo's pointer and manifest, generated pictures and names. */
const site = (async (input: URL | string) => {
  const url = new URL(String(input));
  outside.push(`${url.host}${url.pathname}`);
  if (pointerHeld && url.pathname.endsWith('/index.json')) await pointerHeld;
  if (offline) throw new TypeError('fetch failed');
  if (gone && url.pathname.endsWith('/index.json')) return Response.json({ v: 1, sets: [] });
  if (gone && url.pathname.endsWith('/pokemon.json')) return new Response('gone', { status: 404 });
  if (url.host === 'plannotator.ai' && url.pathname.startsWith('/assets/')) return new Response(readFileSync(join(SITE, url.pathname)));
  const at = /\/(\d+)\.png$/.exec(url.pathname);
  if (at) return new Response(creature(Number(at[1])) as Uint8Array<ArrayBuffer>);
  if (url.search.includes('limit=')) return Response.json({ results: Array.from({ length: 1025 }, (_, i) => ({ name: `name-${i + 1}` })) });
  return new Response('no', { status: 404 });
}) as unknown as typeof fetch;

function setsRouteAt(dir: string) {
  const builtIn = createBuiltInIconSets();
  const fetcher = createIconSetFetcher({ dir: join(dir, 'icon-sets'), pointer: INBOX_ICON_SETS_POINTER_DEFAULT, builtIn: builtIn.ids, fetch: site, classify: async () => 'public' });
  return { fetcher, route: createInboxIconSets({ builtIn, fetcher, serverSession: 'srv', readBody, json }).route };
}

function inboxes() {
  here = createInboxAgentFacesFile(scratchDir(), () => {});
  there = createInboxAgentFacesFile(scratchDir(), () => {});
  const own = createInboxAgentFaces({ file: here, serverSession: 'srv', readBody, json }).route;
  const theirs = createInboxAgentFaces({ file: there, serverSession: 'srv', readBody, json }).route;
  const ownSets = setsRouteAt(scratchDir());
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    if (url.pathname === `/api/inbox/m/${MAC}/agent-faces`) {
      const forwardedUrl = new URL('/api/inbox/agent-faces', url);
      return (await theirs(new Request(forwardedUrl, { method, body: init?.body ?? null }), forwardedUrl)) ?? json({ error: 'not here' }, 404);
    }
    const req = new Request(url, { method, ...(init?.body ? { body: init.body } : {}) });
    return (await own(req, url)) ?? (await ownSets.route(req, url)) ?? json({ error: 'not here' }, 404);
  }) as typeof fetch;
}

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  outside = [];
  offline = false;
  gone = false;
  pointerHeld = null;
  window.localStorage.clear();
  motion.agentMotionOptions.simulatedDom = true;
  motion.setAgentFaceArt(ART);
  setSelfMachine(SELF);
  setInboxAgents(null);
  iconSets.resetIconSets();
  faces.resetAgentFaces();
  inboxes();
});

afterEach(() => {
  if (!hasDom) return;
  letPointerGo();
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  setInboxAgents(null);
  faces.resetAgentFaces();
});

const agent = (id: string, over: Partial<InboxAgent> = {}): InboxAgent => ({ id, session: id, host: 'claude-code', project: null, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, ...over });
const view = (id: string, name: string, marks?: string[]): MachineView =>
  ({ id, name, self: id === SELF, state: 'online', since: '2026-11-09T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...(marks ? { marks } : {}) }) as MachineView;

function listed() {
  const wire = there.wire();
  const mac: InboxAgentsGroup = { machine: MAC, agents: [agent('ses_m', { host: 'pi' })], total: 1, ended_today: 0, faces: wire.faces, faces_rev: wire.rev };
  setInboxAgents([{ machine: SELF, agents: [agent('ses_a')], total: 1, ended_today: 0 }, mac]);
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

function mount() {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <AgentsSection
        machines={machinesModel([view(SELF, 'Laptop'), view(MAC, 'Desktop', ['star', 'agent-face', 'agent-name'])])}
        rows={[]}
        machineId={null}
        agentId={null}
        page="inbox"
        closed={false}
        onToggle={() => {}}
        labelId="l"
        bodyId="b"
        header={() => null}
        onAgentFilter={() => {}}
        onMessageAgent={() => {}}
        onAddAgent={() => {}}
        pick={(go) => go}
        onRename={async () => true}
      />,
    ),
  );
}

const markOf = (id: string) => document.querySelector<HTMLElement>(`[data-sidebar-agent="${id}"] [data-agent-icon="${id}"]`)!;
async function openFan(id: string) {
  markOf(id).getBoundingClientRect = () => ({ left: 15, top: 370, width: 28, height: 28, right: 43, bottom: 398, x: 15, y: 370, toJSON: () => ({}) }) as DOMRect;
  await act(async () => markOf(id).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
  await until(() => document.querySelector('[data-face-choice="sets"]') !== null, 'Sets in the picker');
}
const press = async (selector: string) => {
  await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  await settle();
};
async function openSets(id: string) {
  await openFan(id);
  await press('[data-face-choice="sets"]');
  const dialog = document.querySelector<HTMLElement>('dialog[data-dialog="agent-icon"][open]')!;
  await until(() => dialog.querySelector('.am-sets-tab[data-set="pokemon"]') !== null, 'the Pokémon tab');
  return dialog;
}

const tabs = (dialog: HTMLElement) => [...dialog.querySelectorAll('.am-sets-tab')].map((t) => t.getAttribute('data-set'));

test.skipIf(!hasDom)("a linked machine's agent is offered the Pokémon tab in Sets, after the built-in sets; nothing is asked of the site before Sets opens", async () => {
  listed();
  mount();
  await settle();
  // Nothing from outside before Sets asks: not at start, not as the picker opens.
  await openFan('ses_m');
  expect(outside).toEqual([]);
  const dialog = await openSets('ses_m');
  const built = (await (await fetch('/api/inbox/icon-sets')).json()) as { sets: { id: string; kind: string }[] };
  const builtIn = built.sets.filter((s) => s.kind === 'built-in').map((s) => s.id);
  expect(builtIn.length).toBeGreaterThan(0);
  expect(tabs(dialog)).toEqual([...builtIn, 'pokemon']);
});

test.skipIf(!hasDom)("Sets lists Pokémon before the site's list is read: the dialog does not wait on the site", async () => {
  pointerHeld = new Promise<void>((go) => {
    letPointerGo = go;
  });
  listed();
  mount();
  await settle();
  const dialog = await openSets('ses_a');
  // The site's list was asked for and has not answered, and the tab is there with its Get.
  expect(outside).toEqual(['plannotator.ai/assets/icon-sets/v1/index.json']);
  await press('.am-sets-tab[data-set="pokemon"]');
  expect(dialog.querySelector('.am-sets-get [role="status"]')!.textContent).toBe('1,025 icons');
  expect(dialog.querySelector('[data-get="pokemon"]')).not.toBeNull();
  // The answer comes: still listed, once.
  letPointerGo();
  await settle();
  expect(tabs(dialog).filter((id) => id === 'pokemon')).toHaveLength(1);
});

test.skipIf(!hasDom)("Sets lists Pokémon at once; when the site's list cannot be read it says so, and Try again reads it again", async () => {
  offline = true;
  listed();
  mount();
  await settle();
  const dialog = await openSets('ses_a');
  await press('.am-sets-tab[data-set="pokemon"]');
  await until(() => dialog.querySelector('.am-sets-get[data-state="unreachable"]') !== null, 'the reason');
  expect(dialog.querySelector('.am-sets-get [role="status"]')!.textContent).toBe("Can't reach plannotator.ai.");
  const asked = outside.length;
  offline = false;
  await press('[data-get-again="pokemon"]');
  await until(() => dialog.querySelector('[data-get="pokemon"]') !== null, 'Get after Try again');
  expect(outside.length).toBe(asked + 1);
  expect(dialog.querySelector('.am-sets-get [role="status"]')!.textContent).toBe('1,025 icons');
});

test.skipIf(!hasDom)("a Get pressed while the site's list is read is not undone by that list's later answer", async () => {
  pointerHeld = new Promise<void>((go) => {
    letPointerGo = go;
  });
  // The window gets the site's list only after it gets the Get's answer (the order a slow window sees).
  let letListGo = () => {};
  const listHeld = new Promise<void>((go) => {
    letListGo = go;
  });
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    if (String(input).includes('remote=1')) await listHeld;
    return res;
  }) as typeof fetch;
  listed();
  mount();
  await settle();
  const dialog = await openSets('ses_a');
  await press('.am-sets-tab[data-set="pokemon"]');
  await press('[data-get="pokemon"]');
  letPointerGo();
  await until(() => dialog.querySelector('.am-sets-get[data-state="getting"]') !== null, 'the download under way');
  letListGo();
  await settle();
  expect(dialog.querySelector('[data-get="pokemon"]')).toBeNull();
  expect(dialog.querySelector('.am-sets-get[data-state="getting"]')).not.toBeNull();
});

test.skipIf(!hasDom)('a Get that cannot reach the pictures says so, with Try again, never a silent "Get" and "0 of 1,025"', async () => {
  listed();
  mount();
  await settle();
  const dialog = await openSets('ses_a');
  await press('.am-sets-tab[data-set="pokemon"]');
  await until(() => dialog.querySelector('[data-get="pokemon"]') !== null, 'Get');
  // The pointer is read; then the link drops before Get.
  offline = true;
  await press('[data-get="pokemon"]');
  await until(() => dialog.querySelector('.am-sets-get[data-state="failed"]') !== null, 'the failure');
  expect(dialog.querySelector('.am-sets-get [role="status"]')!.textContent).toBe("Couldn't download. Check the connection.");
  expect(dialog.querySelector('[data-get-again="pokemon"]')!.textContent).toBe('Try again');
});

test.skipIf(!hasDom)('a Get of a set the site no longer has says it could not download, without blaming the connection', async () => {
  listed();
  mount();
  await settle();
  const dialog = await openSets('ses_a');
  await press('.am-sets-tab[data-set="pokemon"]');
  await until(() => dialog.querySelector('[data-get="pokemon"]') !== null, 'Get');
  // The pointer is read; then the site drops the set's manifest before Get.
  gone = true;
  await press('[data-get="pokemon"]');
  await until(() => dialog.querySelector('.am-sets-get[data-state="failed"]') !== null, 'the failure');
  expect(dialog.querySelector('.am-sets-get [role="status"]')!.textContent).toBe("Couldn't download.");
});
