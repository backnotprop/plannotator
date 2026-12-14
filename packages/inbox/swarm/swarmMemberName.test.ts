/**
 * How the status view names a swarm member (swarmModel.ts `swarmMemberName`). What this catches: a member that joined
 * with no host and no name stored as "An agent" and drawn as that, which says nothing about which session it is.
 */
import { expect, test } from 'bun:test';
import { swarmMemberName } from './swarmModel';

const member = (over: Partial<{ session: string; host: string | null; name: string }> = {}) => ({ session: 'ses_d8d4ee6edffek4K2eSG0tpvTLL', host: 'opencode', name: 'OpenCode', ...over });

test('a member with its own name or host keeps it', () => {
  expect(swarmMemberName(member({ name: 'fat-tester' }))).toBe('fat-tester');
  expect(swarmMemberName(member({ name: 'OpenCode' }))).toBe('OpenCode');
  // An `--as` on an unknown host still stands: the person or agent chose it.
  expect(swarmMemberName(member({ host: null, name: 'fat-tester' }))).toBe('fat-tester');
});

test('the fallback reads as the session the Inbox knows: its title, else its app, else its id', () => {
  const fallback = { session: 'ses_d8d4ee6edffek4K2eSG0tpvTLL', host: null, name: 'An agent' };
  expect(swarmMemberName(fallback, [{ session: fallback.session, host: 'opencode', label: 'Fat tester' }])).toBe('Fat tester');
  expect(swarmMemberName(fallback, [{ session: fallback.session, host: 'opencode' }])).toBe('OpenCode');
  expect(swarmMemberName(fallback)).toBe('Unnamed session d8d4ee6e');
});
