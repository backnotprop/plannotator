/**
 * An agents change heard while nothing draws the Agents section is not read then (no read while nothing draws them),
 * but it is owed: the list is read once when something draws them again. The failure this catches: the sidebar left
 * saying an agent "Ended" after it came back, until some unrelated list read.
 */
import { afterEach, expect, test } from 'bun:test';
import { inboxAgentsWatched, setInboxAgentsRead, subscribeInboxAgents } from './agentsList';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
  setInboxAgentsRead({ agents: null } as Parameters<typeof setInboxAgentsRead>[0]);
});

test('a change heard while nothing draws the agents reads the list once, when something draws them again', () => {
  let reads = 0;
  expect(inboxAgentsWatched(true, () => reads++)).toBe(false);
  expect(reads).toBe(0);
  stops.push(subscribeInboxAgents(() => {}));
  expect(reads).toBe(1);
  stops.push(subscribeInboxAgents(() => {}));
  expect(reads).toBe(1);
});

test('nothing heard, or a list read since: drawing them reads nothing', () => {
  let reads = 0;
  expect(inboxAgentsWatched(false, () => reads++)).toBe(false);
  stops.push(subscribeInboxAgents(() => {}));
  expect(reads).toBe(0);
  stops.pop()!();
  inboxAgentsWatched(true, () => reads++);
  setInboxAgentsRead({ agents: null } as Parameters<typeof setInboxAgentsRead>[0]);
  stops.push(subscribeInboxAgents(() => {}));
  expect(reads).toBe(0);
});

test('while something draws them, the change is read at once (the caller reads), and nothing is owed', () => {
  let reads = 0;
  stops.push(subscribeInboxAgents(() => {}));
  expect(inboxAgentsWatched(true, () => reads++)).toBe(true);
  stops.pop()!();
  stops.push(subscribeInboxAgents(() => {}));
  expect(reads).toBe(0);
});
