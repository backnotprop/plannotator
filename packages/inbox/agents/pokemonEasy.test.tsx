/**
 * Pokémon made easy to give: "A Pokémon" in the face picker (randomSetFace.ts, FaceFan.tsx), for this machine's agents
 * and a linked machine's; Sets listing the site's set from the first moment and saying why when it cannot be reached
 * (SetsStatus.tsx, iconSets.ts). The real AgentsSection and faces store; two Inboxes' routes (this one and the linked
 * machine's), each on its own temp folder behind a fetch stand-in; their set fetchers reach a stand-in of the site and
 * its sources (generated pictures, no network). No Inbox is started.
 *
 * What this catches: a linked machine's agent not offered the fetched set (in Sets or in the picker); a face picked
 * for it that does not draw on that machine (its Inbox not fetching the icon by itself); anything fetched from
 * outside before a press; "A Pokémon" that does not put the icon on the agent at once, or an Undo that does not give
 * back the face it had exactly; the set missing from Sets, or a silent failure, when the site's list cannot be read,
 * and a Try again that does not read it again; a Get that fails with no word.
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
  Element.prototype.animate = function (_frames: unknown, options?: number | KeyframeAnimationOptions) {
    if (!turning) {
      const finished = Promise.resolve();
      return { currentTime: 0, playbackRate: 1, finished, playState: 'running', play() {}, pause() {}, cancel() {}, finish() {} } as unknown as Animation;
    }
    // A real swap takes about 300 ms: this one runs until `endTurns()` (or a cancel, which rejects as the browser does).
    let state = 'running';
    let ok!: () => void;
    let no!: (cause: unknown) => void;
    const finished = new Promise<void>((resolve, reject) => {
      ok = resolve;
      no = reject;
    });
    finished.catch(() => {});
    const an = {
      currentTime: 0,
      playbackRate: 1,
      finished,
      get playState() {
        return state;
      },
      play() {},
      pause() {},
      cancel() {
        if (state !== 'running') return;
        state = 'idle';
        no(new DOMException('cancelled', 'AbortError'));
      },
      finish() {
        if (state !== 'running') return;
        state = 'finished';
        ok();
      },
    };
    if (typeof options !== 'object' || options.iterations !== Infinity) runningTurns.push(an);
    return an as unknown as Animation;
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
const random = (hasDom ? await import('./randomSetFace') : {}) as typeof import('./randomSetFace');
const toasts = (hasDom ? await import('./faceToasts') : {}) as typeof import('./faceToasts');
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
let news: import('./randomSetFace').RandomFaceNews[] = [];
let theirSets: (path: string) => Promise<Response>;
/** While `holding`, each "A Pokémon" request waits in `held` until let go (a slow link); `answered`: each answer's face, in answer order. */
let holding = false;
let held: (() => void)[] = [];
let answered: string[] = [];
/** While `turning`, a face's swap is still under way until `endTurns()`, as in a browser, where it takes about 300 ms. */
let turning = false;
let runningTurns: { finish: () => void }[] = [];
async function endTurns() {
  await act(async () => {
    while (runningTurns.length > 0) for (const an of runningTurns.splice(0)) an.finish();
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
/** What the agent's mark in the sidebar shows: every face drawn on it now, not hidden (the motion module's layers). */
const drawnFaces = (id: string) =>
  [...markOf(id).querySelectorAll<HTMLElement>('.am-face')].filter((f) => !f.hidden).map((f) => f.querySelector<HTMLImageElement>('img[data-set]')?.dataset.set ?? f.className.replace(/^am-face am-f-/, ''));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const scratchDir = () => join(mkdtempSync(join(tmpdir(), 'pn-pokemon-easy-dom-')), 'inbox');

/** The site and its sources: the repo's pointer and manifest, generated pictures and names. */
const site = (async (input: URL | string) => {
  const url = new URL(String(input));
  outside.push(`${url.host}${url.pathname}`);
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
  const otherSets = setsRouteAt(scratchDir());
  theirSets = async (path) => {
    const url = new URL(path, 'http://127.0.0.1:4001');
    return (await otherSets.route(new Request(url), url))!;
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    if (url.pathname === `/api/inbox/m/${MAC}/agent-faces`) {
      const forwardedUrl = new URL('/api/inbox/agent-faces', url);
      return (await theirs(new Request(forwardedUrl, { method, body: init?.body ?? null }), forwardedUrl)) ?? json({ error: 'not here' }, 404);
    }
    if (holding && method === 'POST' && url.pathname === '/api/inbox/icon-sets') await new Promise<void>((go) => held.push(go));
    const req = new Request(url, { method, ...(init?.body ? { body: init.body } : {}) });
    const res = (await own(req, url)) ?? (await ownSets.route(req, url)) ?? json({ error: 'not here' }, 404);
    if (method === 'POST' && url.pathname === '/api/inbox/icon-sets') answered.push(((await res.clone().json()) as { face?: string }).face ?? '');
    return res;
  }) as typeof fetch;
}

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  outside = [];
  offline = false;
  gone = false;
  news = [];
  holding = false;
  held = [];
  answered = [];
  turning = false;
  runningTurns = [];
  window.localStorage.clear();
  motion.agentMotionOptions.simulatedDom = true;
  motion.setAgentFaceArt(ART);
  setSelfMachine(SELF);
  setInboxAgents(null);
  iconSets.resetIconSets();
  faces.resetAgentFaces();
  random.onRandomFaceNews((said) => news.push(said));
  inboxes();
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  random.onRandomFaceNews(null);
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
  await until(() => document.querySelector('[data-face-choice="random-set"]') !== null, '"A Pokémon" in the picker');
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

test.skipIf(!hasDom)("a linked machine's agent is offered Pokémon; one press there draws on both computers, each Inbox fetching only that one picture", async () => {
  listed();
  mount();
  await settle();
  // Nothing from outside before a press: not at start, not as the picker opens.
  await openFan('ses_m');
  expect(outside).toEqual([]);
  const place = document.querySelector<HTMLButtonElement>('[data-face-choice="random-set"]')!;
  expect(place.getAttribute('aria-label')).toBe('A Pokémon');
  await press('[data-face-choice="random-set"]');
  await until(() => news.length > 0, 'the toast news');
  const said = news[0]!;
  if (!said.ok) throw new Error('expected a Pokémon');
  // Kept in that machine's file, not this one's; drawn here from this Inbox, which kept that one picture.
  const face = there.wire().faces.ses_m?.face ?? '';
  expect(face).toMatch(/^set:pokemon\/\d+$/);
  expect(here.wire().faces.ses_m).toBeUndefined();
  const n = face.split('/')[1]!;
  expect(said.name).toBe(`Name ${n}`);
  expect(outside.filter((a) => a.endsWith('.png'))).toEqual([`raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${n}.png`]);
  // The other computer draws it from its own Inbox: fetched there by itself, once.
  const drawnThere = await theirSets(`/api/inbox/icon-sets/pokemon/${n}`);
  expect(drawnThere.status).toBe(200);
  expect(outside.filter((a) => a.endsWith('.png'))).toHaveLength(2);
  expect((await theirSets(`/api/inbox/icon-sets/pokemon/${n}`)).status).toBe(200);
  expect(outside.filter((a) => a.endsWith('.png'))).toHaveLength(2);

  // Sets on that agent lists Pokémon too (no longer the built-in sets alone).
  const dialog = await openSets('ses_m');
  expect([...dialog.querySelectorAll('.am-sets-tab')].map((t) => t.getAttribute('data-set'))).toContain('pokemon');
});

test.skipIf(!hasDom)('one press gives this agent a random Pokémon at once; Another rolls a new one; Undo gives back the face it had, exactly', async () => {
  here.change({ agent: 'ses_a', face: 'glass-blue' });
  await act(async () => faces.readAgentFaces());
  listed();
  mount();
  await settle();
  expect(faces.agentFaceOf('ses_a')).toBe('glass-blue');
  await openFan('ses_a');
  await press('[data-face-choice="random-set"]');
  await until(() => news.length === 1, 'the toast news');
  const first = faces.agentFaceOf('ses_a');
  expect(first).toMatch(/^set:pokemon\/\d+$/);
  const said = news[0]!;
  if (!said.ok) throw new Error('expected a Pokémon');
  expect(said.art).toBe(`/api/inbox/icon-sets/pokemon/${first.split('/')[1]}`);
  await act(async () => said.another());
  await until(() => news.length === 2, 'Another');
  expect(faces.agentFaceOf('ses_a')).toMatch(/^set:pokemon\/\d+$/);
  expect(faces.agentFaceOf('ses_a')).not.toBe(first);
  const rolled = news[1]!;
  if (!rolled.ok) throw new Error('expected a Pokémon');
  await act(async () => rolled.undo());
  await until(() => here.wire().faces.ses_a?.face === 'glass-blue', 'the face before');
  expect(faces.agentFaceOf('ses_a')).toBe('glass-blue');
});

/** A Pokémon on ses_a (it had glass-blue), then the news of that first press. */
async function firstPokemon() {
  here.change({ agent: 'ses_a', face: 'glass-blue' });
  await act(async () => faces.readAgentFaces());
  listed();
  mount();
  await settle();
  await openFan('ses_a');
  await press('[data-face-choice="random-set"]');
  await until(() => news.length === 1, 'the toast news');
  const said = news[0]!;
  if (!said.ok) throw new Error('expected a Pokémon');
  return said;
}

test.skipIf(!hasDom)('Undo pressed while Another is still on its way stays undone: the late answer changes nothing and says nothing', async () => {
  const said = await firstPokemon();
  holding = true;
  turning = true;
  await act(async () => said.another());
  await until(() => held.length === 1, 'Another asked');
  await act(async () => said.undo());
  await until(() => here.wire().faces.ses_a?.face === 'glass-blue', 'the face before');
  // Another answers now, late.
  await act(async () => held.shift()!());
  await until(() => answered.length === 2, 'the late answer');
  await settle();
  await endTurns();
  expect(faces.agentFaceOf('ses_a')).toBe('glass-blue');
  expect(here.wire().faces.ses_a?.face).toBe('glass-blue');
  expect(news).toHaveLength(1);
  // And the sidebar draws it: the face before, alone.
  expect(drawnFaces('ses_a')).toEqual(['glass-blue']);
});

test.skipIf(!hasDom)("Undo pressed while Another's Pokémon is still turning in: the sidebar draws the face before alone, no Pokémon left beside it", async () => {
  const said = await firstPokemon();
  const first = faces.agentFaceOf('ses_a');
  await endTurns();
  expect(drawnFaces('ses_a')).toEqual([first]);
  turning = true;
  await act(async () => said.another());
  await until(() => news.length === 2, "Another's news");
  const rolled = faces.agentFaceOf('ses_a');
  expect(rolled).not.toBe(first);
  // The card is turning from the first Pokémon to Another's (both on show) when Undo comes.
  expect(drawnFaces('ses_a').sort()).toEqual([first, rolled].sort());
  const another = news[1]!;
  if (!another.ok) throw new Error('expected a Pokémon');
  await act(async () => another.undo());
  await until(() => here.wire().faces.ses_a?.face === 'glass-blue', 'the face before');
  await endTurns();
  expect(faces.agentFaceOf('ses_a')).toBe('glass-blue');
  expect(drawnFaces('ses_a')).toEqual(['glass-blue']);
});

test.skipIf(!hasDom)('two quick Anothers: the second press is the face, whichever answer comes last', async () => {
  const said = await firstPokemon();
  holding = true;
  turning = true;
  await act(async () => said.another());
  await act(async () => said.another());
  await until(() => held.length === 2, 'both asked');
  // The second press is answered first, the first press last.
  await act(async () => held[1]!());
  await until(() => news.length === 2, "the second press's news");
  const second = answered[1]! as `set:${string}/${string}`;
  expect(second).toMatch(/^set:pokemon\/\d+$/);
  await act(async () => held[0]!());
  await until(() => answered.length === 3, "the first press's late answer");
  await settle();
  await endTurns();
  expect(faces.agentFaceOf('ses_a')).toBe(second);
  expect(here.wire().faces.ses_a?.face).toBe(second);
  expect(news).toHaveLength(2);
  const shown = news[1]!;
  if (!shown.ok) throw new Error('expected a Pokémon');
  expect(shown.art).toBe(`/api/inbox/icon-sets/pokemon/${second.split('/')[1]}`);
  expect(drawnFaces('ses_a')).toEqual([second]);
  // Another again, answered, and once more while that one is still turning in: the last alone is drawn.
  holding = false;
  await act(async () => shown.another());
  await until(() => news.length === 3, 'a third Pokémon');
  const third = news[2]!;
  if (!third.ok) throw new Error('expected a Pokémon');
  await act(async () => third.another());
  await until(() => news.length === 4, 'a fourth Pokémon');
  await endTurns();
  const last = here.wire().faces.ses_a?.face;
  expect(faces.agentFaceOf('ses_a')).toBe(last as `set:${string}/${string}`);
  expect(drawnFaces('ses_a')).toEqual([last]);
});

test.skipIf(!hasDom)("a linked machine's agent: Another, then Undo while it is still turning in: that machine keeps the face before and the sidebar draws it alone", async () => {
  there.change({ agent: 'ses_m', face: 'glass-blue' });
  listed();
  mount();
  await settle();
  await openFan('ses_m');
  await press('[data-face-choice="random-set"]');
  await until(() => news.length === 1 && /^set:/.test(faces.agentFaceOf('ses_m')), 'the first Pokémon there');
  await endTurns();
  const said = news[0]!;
  if (!said.ok) throw new Error('expected a Pokémon');
  turning = true;
  await act(async () => said.another());
  await until(() => news.length === 2 && faces.agentFaceOf('ses_m') === there.wire().faces.ses_m?.face && there.wire().faces.ses_m?.face !== answered[0], "Another's Pokémon drawn");
  const rolled = news[1]!;
  if (!rolled.ok) throw new Error('expected a Pokémon');
  await act(async () => rolled.undo());
  await until(() => there.wire().faces.ses_m?.face === 'glass-blue' && faces.agentFaceOf('ses_m') === 'glass-blue', 'the face before, there and here');
  await endTurns();
  expect(here.wire().faces.ses_m).toBeUndefined();
  expect(drawnFaces('ses_m')).toEqual(['glass-blue']);
});

test.skipIf(!hasDom)('a set the site no longer offers: "A Pokémon" keeps the face and does not blame the connection', async () => {
  listed();
  mount();
  await settle();
  gone = true;
  await openFan('ses_a');
  await press('[data-face-choice="random-set"]');
  await until(() => news.length === 1, 'the toast news');
  const said = news[0]!;
  if (said.ok) throw new Error('expected a failure');
  expect(faces.agentFaceOf('ses_a')).toBe('agent');
  expect(toasts.randomFaceToast(said, () => {})).toMatchObject({ lead: "Couldn't get a Pokémon" });
  expect(toasts.randomFaceToast(said, () => {}).detail).toBeUndefined();
});

test.skipIf(!hasDom)('offline, "A Pokémon" keeps the face and says so; Try again gives one once the link is back', async () => {
  listed();
  mount();
  await settle();
  offline = true;
  await openFan('ses_a');
  await press('[data-face-choice="random-set"]');
  await until(() => news.length === 1, 'the toast news');
  const said = news[0]!;
  expect(said.ok).toBe(false);
  expect(faces.agentFaceOf('ses_a')).toBe('agent');
  offline = false;
  if (said.ok) throw new Error('expected a failure');
  expect(toasts.randomFaceToast(said, () => {}).detail).toBe('Check the connection.');
  await act(async () => said.again());
  await until(() => news.length === 2, 'Try again');
  expect(news[1]!.ok).toBe(true);
  expect(faces.agentFaceOf('ses_a')).toMatch(/^set:pokemon\/\d+$/);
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
