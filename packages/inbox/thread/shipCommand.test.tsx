/**
 * The reply box's `/ship` (thread/shipCommand.ts). What regresses: `/ship` not shipping, or not on the computer that
 * holds the thread; its words lost (an older linked Inbox that ships without them leaves them in the box); a reply
 * that only says "ship it" shipping; `/side` no longer reached once `/ship` sits in front of it; a skill of the
 * person's own named `ship` losing to the command.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { useShipCommand, shipCommandWords } = (hasDom ? await import('./shipCommand') : {}) as typeof import('./shipCommand');
const { rememberMachine } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { resetSkillCatalogCache, setSkillCatalogTransport, resetSkillCatalogTransport, fetchSkillCatalog } = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const HERE = 'msg_01K7SHIPCMDSHIPCMDSHIPCM01';
const FAR = 'msg_01K7SHIPCMDSHIPCMDSHIPCM02';
const STUDIO = 'ibx_01K7S7AD10S7AD10S7AD10S7AD';

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let answer: Record<string, unknown> = { ship_it: { at: 'x' }, words: true };
const seen: { change: string[]; clear: number; error: (string | null)[]; side: string[] } = { change: [], clear: 0, error: [], side: [] };

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  answer = { ship_it: { at: 'x' }, words: true };
  Object.assign(seen, { change: [], clear: 0, error: [], side: [] });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    posted.push({ path: String(input), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = savedFetch;
  resetSkillCatalogTransport();
  resetSkillCatalogCache();
});

function mount(threadId: string, archived = false) {
  let box!: ReturnType<typeof useShipCommand>;
  const side = { commands: [{ name: 'side', description: 'Side', run: () => {} }], wants: (r: string) => r.startsWith('/side'), take: async (r: string) => r.startsWith('/side') && (seen.side.push(r), true) };
  function Probe() {
    box = useShipCommand(side, { threadId, archived, filter: () => true, change: (w) => seen.change.push(w), clear: () => void seen.clear++, focusEnd: () => {}, setError: (l) => seen.error.push(l), onChanged: () => {} });
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Probe />));
  return () => box;
}

test.skipIf(!hasDom)('/ship is listed first, before /side; archived, only /side', () => {
  expect(mount(HERE)().commands?.map((c) => c.name)).toEqual(['ship', 'side']);
  act(() => root?.unmount());
  expect(mount(HERE, true)().commands?.map((c) => c.name)).toEqual(['side']);
});

test.skipIf(!hasDom)('/ship alone ships through the thread route and empties the box; with words, the words go with it', async () => {
  const box = mount(HERE);
  expect(box().wants('/ship')).toBe(true);
  expect(await box().take('/ship')).toBe(true);
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toBe(`/api/inbox/threads/${HERE}/ship-it`);
  expect(posted[0]!.body).toMatchObject({ on: true });
  expect(posted[0]!.body.words).toBeUndefined();
  expect(typeof posted[0]!.body.idempotency_key).toBe('string');
  expect(seen.clear).toBe(1);
  expect(await box().take('/SHIP  Squash it first.')).toBe(true);
  expect(posted[1]!.body).toMatchObject({ on: true, words: 'Squash it first.' });
  expect(seen.clear).toBe(2);
});

test.skipIf(!hasDom)('a reply that says ship it, or names /shipping, is a reply: nothing ships; /side still reaches the side chat', async () => {
  const box = mount(HERE);
  for (const reply of ['ship it', 'Ship it!', 'please /ship', '/shipping now']) {
    expect(box().wants(reply)).toBe(false);
    expect(await box().take(reply)).toBe(false);
  }
  expect(await box().take('/side why?')).toBe(true);
  expect(seen.side).toEqual(['/side why?']);
  expect(posted).toHaveLength(0);
});

test.skipIf(!hasDom)("a linked computer's thread ships on that computer; an older one that ships without the words leaves them in the box", async () => {
  rememberMachine([FAR], STUDIO);
  answer = { ship_it: { at: 'x' } };
  const box = mount(FAR);
  await box().take('/ship Use the release branch.');
  expect(posted[0]!.path).toBe(`/api/inbox/m/${STUDIO}/threads/${FAR}/ship-it`);
  expect(seen.change).toEqual(['Use the release branch.']);
  expect(seen.clear).toBe(0);
});

test.skipIf(!hasDom)('a failed ship says so on the box’s line and keeps the words', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'The Inbox on Studio is not reachable.' }), { status: 503, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  const box = mount(HERE);
  await box().take('/ship');
  expect(seen.error.at(-1)).toContain("Didn't go through");
  expect(seen.clear).toBe(0);
});

test.skipIf(!hasDom)("a skill of the person's own named ship wins over the command", async () => {
  setSkillCatalogTransport(async () => [{ name: 'ship', root: 'claude', description: 'Release it.', humanOnly: false }]);
  await fetchSkillCatalog();
  expect(shipCommandWords('/ship now', () => true)).toBeNull();
  expect(shipCommandWords('/ship now', () => false)).toBe('now');
});
