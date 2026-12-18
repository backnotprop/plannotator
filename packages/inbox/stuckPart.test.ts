/**
 * A part stuck in WebKit after a dropped line reloads the window (stuckPart.ts). What regresses: it reloads over and
 * over for a view that stays stuck after its reload, or a later drop on another view in the same tab gets no recovery.
 */
import { expect, test } from 'bun:test';
import { markReloadFor, mayReloadFor } from './stuckPart';

test('once per view in a tab: the same view never reloads again, another view still does', () => {
  const kept = new Map<string, string>();
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const code = '#thread=t1&file=a1&view=side';
  expect(mayReloadFor(code, store)).toBe(true);
  markReloadFor(code, store);
  expect(mayReloadFor(code, store)).toBe(false);
  expect(mayReloadFor('#thread=t1&file=a2', store)).toBe(true);
  markReloadFor('#thread=t1&file=a2', store);
  expect(mayReloadFor(code, store)).toBe(false);
});
