/**
 * "Put new messages straight into the list" (straightIn.ts): how App's list read takes what it brought, and the save.
 * What regresses: news going straight in for someone who never turned it on (or from an Inbox without the setting),
 * news held while it is on, a read the person asked for changed by it, or a save whose answer the window never takes.
 */
import { afterEach, expect, test } from 'bun:test';
import type { SettingsModel } from '../../api';
import { saveStraightIn, setStraightInAdopter, setStraightInShower, straightInOn, straightInRead, type ListReadTake } from './straightIn';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setStraightInAdopter(null);
  setStraightInShower(null);
});

const settings = (straight?: { on: boolean }) => ({ reveal: { next: null }, ...(straight ? { straight_in: straight } : {}) }) as unknown as SettingsModel;
type Refresh = { light?: boolean; keepOpen?: boolean };
const NEWS: ListReadTake<Refresh> = { adopt: false, slide: false, refresh: undefined };

test('off, unset, an older Inbox or no settings yet: an agent\'s news is held as it always was', () => {
  for (const s of [settings({ on: false }), settings(), null]) {
    expect(straightInOn(s)).toBe(false);
    expect(straightInRead(NEWS, s)).toEqual(NEWS);
  }
});

test('on: the news is adopted as Show brings it in (slid into place, lit), the open thread\'s row kept where it is', () => {
  expect(straightInOn(settings({ on: true }))).toBe(true);
  // keepOpen: the row of the thread the person is reading does not move under them (held.ts adoptKeepingOpen).
  expect(straightInRead(NEWS, settings({ on: true }))).toEqual({ adopt: true, slide: true, refresh: { light: true, keepOpen: true } });
  expect(straightInRead<Refresh>({ ...NEWS, refresh: { keepOpen: true } }, settings({ on: true })).refresh).toEqual({ keepOpen: true, light: true });
});

test('on, the list\'s part of Show runs before the rows are drawn; off, or a read the person asked for, it never does', () => {
  let shown = 0;
  setStraightInShower(() => shown++);
  straightInRead(NEWS, settings({ on: false }));
  straightInRead({ ...NEWS, adopt: true }, settings({ on: true }));
  expect(shown).toBe(0);
  straightInRead(NEWS, settings({ on: true }));
  expect(shown).toBe(1);
});

test('a read the person asked for (an action, Show, a refresh) is taken as asked, on or off', () => {
  const asked: ListReadTake<Refresh> = { adopt: true, slide: false, refresh: { keepOpen: true } };
  expect(straightInRead(asked, settings({ on: true }))).toEqual(asked);
  expect(straightInRead(asked, settings({ on: false }))).toEqual(asked);
});

test('the save posts the choice, and the window takes the answer', async () => {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ straight_in: { on: true } });
  }) as unknown as typeof fetch;
  const adopted: boolean[] = [];
  setStraightInAdopter((on) => adopted.push(on));
  expect(await saveStraightIn(true)).toBe(true);
  expect(bodies).toEqual([expect.objectContaining({ straight_in: { on: true } })]);
  expect(adopted).toEqual([true]);
});
