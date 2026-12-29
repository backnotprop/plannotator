import { expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { AgentFace } from '../agents/faceChoices';
import { sessionLabelsNow, setSessionLabels } from '../sessionLabels';
import { setSessionTitles } from '../sessionTitles';
import { rowTools } from './rowLogos';
import { rowWriters } from './rowWriters';

const row = (more: Partial<InboxListRow>) => ({ thread_id: 't', subject: 'Raise the rate limit', thread_name: 'Rate limits', author: { kind: 'agent', host: 'claude-code', session: 'a', name: null }, ...more }) as InboxListRow;
const two = [{ host: 'claude-code', session: 'a' }, { host: 'codex', session: 'b' }];

test("a row says only names its agents have of their own, the last to write first", () => {
  expect(rowWriters(row({}), 'harbor', {})).toBeNull();
  for (const said of ['Rate limits', 'harbor', 'Claude Code', 'Raise the rate…']) expect(rowWriters(row({}), 'harbor', { a: said })).toBeNull();
  expect(rowWriters(row({}), 'harbor', { a: 'harbor-ops' })).toBe('harbor-ops');
  expect(rowWriters(row({ participants: two }), 'harbor', {})).toBeNull();
  expect(rowWriters(row({ participants: two, last_agent: { host: 'codex', session: 'b' } }), 'harbor', { a: 'harbor-ops' })).toBe('harbor-ops');
  expect(rowWriters(row({ participants: two, last_agent: { host: 'codex', session: 'b' } }), 'harbor', { a: 'harbor-ops', b: 'tides' })).toBe('tides, harbor-ops');
  // An older linked Inbox sends no session for the last writer.
  expect(rowWriters(row({ participants: two, last_agent: { host: 'codex' } }), 'harbor', { a: 'harbor-ops', b: 'tides' })).toBe('tides, harbor-ops');
  const four = ['a', 'b', 'c', 'd'].map((session) => ({ host: 'claude-code', session }));
  expect(rowWriters(row({ participants: four }), 'harbor', { a: 'one', b: 'two', c: 'three', d: 'four' })).toBe('one, two +2');
});

test("a title the agent's host made up is not its name; the name it takes later is", () => {
  try {
    setSessionTitles({ a: 'Design a search database', b: 'Fix the build' });
    expect(sessionLabelsNow().a).toBe('Design a search database');
    expect(rowWriters(row({ participants: two }), 'harbor', sessionLabelsNow())).toBeNull();
    setSessionLabels({ a: 'harbor-ops' });
    expect(rowWriters(row({}), 'harbor', sessionLabelsNow())).toBe('harbor-ops');
  } finally {
    setSessionTitles({});
    setSessionLabels({});
  }
});

test('each kind of agent has one logo, the last to write first, three at most', () => {
  const hosts = (more: Partial<InboxListRow>, ohMyPi?: ReadonlySet<string>) => rowTools(row(more), ohMyPi, () => 'agent').map((tool) => tool.host);
  const swarm = [{ host: 'claude-code', session: 'a' }, { host: 'antigravity', session: 'b' }, { host: 'claude', session: 'c' }, { host: 'cloud-claude', session: 'd' }, { host: 'cloud-claude-session', session: 'g' }, { host: 'codex', session: 'e' }, { host: 'pi', session: 'f' }];
  expect(hosts({})).toEqual(['claude-code']);
  expect(hosts({ participants: swarm })).toEqual(['claude-code', 'antigravity', 'codex']);
  expect(hosts({ participants: swarm, last_agent: { host: 'pi', session: 'f' } })).toEqual(['pi', 'claude-code', 'antigravity']);
  // An older Inbox names the last writer's host alone, here one of three sessions of it.
  expect(hosts({ participants: [swarm[5]!, ...swarm.slice(0, 5)], last_agent: { host: 'claude-code' } })).toEqual(['claude-code', 'codex', 'antigravity']);
  // The last writer's conversation went on under an id the row does not list.
  expect(hosts({ participants: swarm, last_agent: { host: 'codex', session: 'new' } })).toEqual(['codex', 'claude-code', 'antigravity']);
  expect(hosts({ participants: [swarm[6]!] }, new Set(['f']))).toEqual(['oh-my-pi']);
  expect(hosts({ author: { kind: 'agent', host: 'pi', session: 'f', name: 'Oh My Pi' } })).toEqual(['oh-my-pi']);
  // A thread the person started: the agent's name comes with its last message alone.
  expect(hosts({ author: { kind: 'agent', host: 'pi', session: 'f', name: null }, last_agent: { host: 'pi', name: 'Oh My Pi', session: 'f' } })).toEqual(['oh-my-pi']);
});

test('a script or a tool with no logo draws none; a face the person gave an agent stands for it', () => {
  const agent = (host: string | null, session: string | null = 'a', name: string | null = null) => row({ author: { kind: 'agent', host, session, name } });
  const none = (): AgentFace => 'agent';
  for (const one of [agent(null, null), agent('some-new-tool'), agent(null, 'a', 'My bot'), agent('constructor')]) expect(rowTools(one, undefined, none)).toEqual([]);
  const faces = (session: string): AgentFace => (session === 'b' ? 'party' : session === 'a' ? 'mark' : 'agent') as AgentFace;
  expect(rowTools(row({ participants: two }), undefined, faces)).toEqual([
    { host: 'claude-code', agent: null, face: 'agent' },
    { host: 'codex', agent: 'b', face: 'party' as AgentFace },
  ]);
});
