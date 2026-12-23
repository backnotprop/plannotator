import { afterEach, expect, test } from 'bun:test';
import { findInThread } from './findInThread';
import { nearestHit } from './ThreadFind';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const answers = (body: unknown) => {
  globalThis.fetch = (async () => Response.json(body)) as unknown as typeof fetch;
};
const loaded = () => [{ id: 'a', body: 'The rollout starts' }, { id: 'b', body: 'Nothing' }, { id: 'c', body: 'rollouts, again' }];
const signal = () => new AbortController().signal;

test('the owner’s hits are taken as they are; an older Inbox’s answer for everything is not', async () => {
  answers({ thread: 't', terms: ['rollout'], indexing: false, hits: ['x', 'a'] });
  expect((await findInThread('t', 'rollout', loaded, signal())).ids).toEqual(['x', 'a']);
  answers({ terms: ['rollout'], indexing: false, groups: { messages: [{ id: 'elsewhere' }] } });
  expect((await findInThread('t', 'rollout', loaded, signal())).ids).toEqual(['a', 'c']);
  answers({ terms: [], indexing: false });
  expect((await findInThread('t', '"rollout starts"', loaded, signal())).ids).toEqual(['a']);
});

test('a search starts at a hit in the view, else the first below it, else the last above', () => {
  const order = new Map(['a', 'b', 'c', 'd', 'e'].map((id, i) => [id, i]));
  expect(nearestHit(['b', 'e'], order, ['a', 'd', 'e'])).toBe('e');
  expect(nearestHit(['a', 'd'], order, ['b', 'c'])).toBe('d');
  expect(nearestHit(['a', 'b'], order, ['c', 'd'])).toBe('b');
  expect(nearestHit(['unread', 'b'], order, ['a'])).toBe('b');
  expect(nearestHit([], order, ['a'])).toBeNull();
});
