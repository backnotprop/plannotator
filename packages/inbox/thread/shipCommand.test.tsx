/**
 * The reply box's `/ship` (thread/shipCommand.ts). What regresses: `/ship` missing from the list, or listed on an
 * archived thread; a skill of the person's own named `ship` taking `/ship` from the Inbox (Claude Code users have one);
 * `/ship` alone on a thread shipping already sending something, or doing nothing while it is stuck; the reply's shown
 * words without the instruction; an older linked Inbox that took the reply without shipping left not shipping.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SHIP_IT_INSTRUCTION } from '@plannotator/core/inbox-pull-handoff';

const hasDom = typeof document !== 'undefined';
const { useShipCommand, shipCommandWords, shipOnOlder, withoutShipSkill } = (hasDom ? await import('./shipCommand') : {}) as typeof import('./shipCommand');
const { rememberMachine } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { resetSkillCatalogCache, setSkillCatalogTransport, resetSkillCatalogTransport, fetchSkillCatalog } = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const HERE = 'msg_01K7SHIPCMDSHIPCMDSHIPCM01';
const FAR = 'msg_01K7SHIPCMDSHIPCMDSHIPCM02';
const STUDIO = 'ibx_01K7S7AD10S7AD10S7AD10S7AD';
const SHIPPING = { at: '2026-12-16T09:00:00Z', agent: { host: 'claude-code', session: 'ses_a' }, instruction_id: 'msg_x' };
const STUCK = { ...SHIPPING, stuck: { at: '2026-12-16T09:05:00Z', text: 'Needs the key.' } };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    posted.push({ path: String(input), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return new Response(JSON.stringify({ ship_it: SHIPPING }), { status: 200, headers: { 'Content-Type': 'application/json' } });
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

function mount(archived = false) {
  let box!: ReturnType<typeof useShipCommand>;
  const side = { commands: [{ name: 'side', description: 'Side', run: () => {} }] };
  function Probe() {
    box = useShipCommand(side, { archived, change: () => {}, focusEnd: () => {} });
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Probe />));
  return () => box;
}

test.skipIf(!hasDom)('/ship is listed first, before /side; archived, only /side, and a reply saying /ship is a reply', () => {
  expect(mount()().commands?.map((c) => c.name)).toEqual(['ship', 'side']);
  act(() => root?.unmount());
  const archived = mount(true)();
  expect(archived.commands?.map((c) => c.name)).toEqual(['side']);
  expect(archived.shipIdle('/ship', SHIPPING, false)).toBe(false);
  expect(archived.shipDrawn('/ship now', null)).toBe('/ship now');
});

test.skipIf(!hasDom)('/ship alone does nothing only while it ships and nothing else goes; stuck, it sends the instruction again', () => {
  const box = mount()();
  expect(box.shipIdle('/ship', SHIPPING, false)).toBe(true);
  expect(box.shipIdle('/SHIP ', SHIPPING, false)).toBe(true);
  expect(box.shipIdle('/ship', SHIPPING, true)).toBe(false); // a file, a pick or a comment goes
  expect(box.shipIdle('/ship Use the release branch.', SHIPPING, false)).toBe(false);
  expect(box.shipIdle('/ship', STUCK, false)).toBe(false);
  expect(box.shipIdle('/ship', null, false)).toBe(false);
  expect(box.shipDrawn('/ship', STUCK)).toBe(SHIP_IT_INSTRUCTION);
  expect(box.shipDrawn('/ship Squash it first.', null)).toBe(`Squash it first.\n\n${SHIP_IT_INSTRUCTION}`);
  expect(box.shipDrawn('/ship Squash it first.', SHIPPING)).toBe('Squash it first.');
  for (const reply of ['ship it', 'please /ship', '/shipping now']) expect(box.shipDrawn(reply, null)).toBe(reply);
});

test.skipIf(!hasDom)("a skill of the person's own named ship stays behind the Inbox's /ship", async () => {
  setSkillCatalogTransport(async () => [{ name: 'ship', root: 'claude', description: 'Release it.', humanOnly: false }, { name: 'ship-fix', root: 'claude', humanOnly: false }]);
  await fetchSkillCatalog();
  expect(shipCommandWords('/ship now')).toBe('now');
  const all = () => true;
  const catalog = [{ name: 'ship', root: 'claude' as const, humanOnly: false }, { name: 'ship-fix', root: 'claude' as const, humanOnly: false }];
  expect(catalog.filter(withoutShipSkill(all, true)).map((s) => s.name)).toEqual(['ship-fix']);
  expect(catalog.filter(withoutShipSkill(all, false)).map((s) => s.name)).toEqual(['ship', 'ship-fix']);
});

test.skipIf(!hasDom)("an older linked Inbox that took the reply without shipping ships by its own route, on that computer; a new one or a held reply, nothing more", async () => {
  rememberMachine([FAR], STUDIO);
  await shipOnOlder({}, FAR);
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toBe(`/api/inbox/m/${STUDIO}/threads/${FAR}/ship-it`);
  expect(posted[0]!.body).toMatchObject({ on: true });
  await shipOnOlder({ ship_it: SHIPPING }, HERE);
  await shipOnOlder({ held: { key: 'k' } }, HERE);
  expect(posted).toHaveLength(1);
});
