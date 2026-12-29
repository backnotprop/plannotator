import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { DraftTransport } from '../hooks/useAnnotationDraft';
import { documentWithUnsaved, keepingUnsaved } from './unsavedDraft';

const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
beforeEach(() => {
  const held = new Map<string, string>();
  const store = new Proxy({} as Record<string, unknown>, {
    get: (_, name) => ({ getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value), removeItem: (key: string) => void held.delete(key) })[name as 'getItem'],
    ownKeys: () => [...held.keys()],
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store });
});
afterEach(() => {
  if (real) Object.defineProperty(globalThis, 'localStorage', real);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

/** A server with one draft: `away` answers nothing, `key` is the draft it holds. */
function world() {
  const server = { away: false, key: 'plan-a/p1', draft: null as Record<string, unknown> | null, tombstone: null as number | null };
  const reach = () => {
    if (server.away) throw new TypeError('Failed to fetch');
  };
  const page = (): DraftTransport =>
    keepingUnsaved({
      async load() {
        reach();
        return { data: server.draft, generation: server.draft ? null : server.tombstone, key: server.key };
      },
      async save(body) {
        reach();
        server.draft = body as Record<string, unknown>;
      },
      async remove(generation) {
        reach();
        server.draft = null;
        server.tombstone = generation;
      },
    });
  return { server, page };
}
const words = (draftGeneration: number, text: string) => ({ annotations: [text], draftGeneration });
const now = { keepalive: false };

test('a draft that could not be saved is back after a reload, and the server has it then', async () => {
  const { server, page } = world();
  const first = page();
  await first.load();
  await first.save(words(1, 'before'), now);
  server.away = true;
  await expect(first.save(words(2, 'while away'), now)).rejects.toThrow();
  server.away = false;
  expect((await page().load()).data).toEqual(words(2, 'while away'));
  expect(server.draft).toEqual(words(2, 'while away'));
});

test('a draft that was sent or dismissed since is not brought back', async () => {
  const { server, page } = world();
  const first = page();
  await first.load();
  server.away = true;
  await expect(first.save(words(2, 'sent from here'), now)).rejects.toThrow();
  server.away = false;
  server.tombstone = 3;
  expect(await page().load()).toMatchObject({ data: null, generation: 3 });
  expect(server.draft).toBeNull();
});

test('a draft removed while the server was away is not offered again', async () => {
  const { server, page } = world();
  const first = page();
  await first.load();
  await first.save(words(1, 'thrown away'), now);
  server.away = true;
  await expect(first.remove(2, now)).rejects.toThrow();
  server.away = false;
  expect((await page().load()).data).toBeNull();
  expect(server.draft).toBeNull();
});

test('another review on the same address is never given it, and its own review still has it', async () => {
  const { server, page } = world();
  const first = page();
  await first.load();
  server.away = true;
  await expect(first.save(words(1, 'about plan a'), now)).rejects.toThrow();
  Object.assign(server, { away: false, key: 'plan-b/p2' });
  expect((await page().load()).data).toBeNull();
  expect(server.draft).toBeNull();
  server.key = 'plan-a/p1';
  expect((await page().load()).data).toEqual(words(1, 'about plan a'));
});

test('a linked document: what was added while away is added, what was sent or removed since stays gone', () => {
  const note = (id: string) => ({ id }) as never;
  const unsaved = { annotations: [note('sent'), note('kept'), note('new')], globalAttachments: [], had: ['sent', 'kept', 'removed-here'] };
  const { annotations } = documentWithUnsaved({ annotations: [note('kept'), note('removed-here'), note('theirs')], globalAttachments: [] }, unsaved);
  expect(annotations.map((a) => a.id)).toEqual(['kept', 'new', 'theirs']);
});
