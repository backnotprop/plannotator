/**
 * One agent has one name in a thread. The names its machine keeps (shared/inbox/agent-names.ts) are drawn as they are,
 * a thread on an older Inbox is numbered as before, and a draft's older words still tag the agent they tagged.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxSwarmMemberWire } from '@plannotator/core/inbox-swarm-types';
import type { TagOption } from './tags';
import { swarmPlanRows } from './swarm/swarmPlanModel';
import { threadAuthorNames } from './thread/authorNames';
import { replySendTags } from './thread/sendTags';
import { survivingMentions } from '@plannotator/ui/utils/mentions';
import { newAgents } from './thread/newAgents';
import { startedNow, threadWithStarts } from './thread/startedWith';
import { asDraftSays } from './thread/useNewAgents';
import { threadParticipants } from './tags';
import { namedTagOptions } from './thread/useThreadSessions';

let n = 0;
const claude = (session: string, more: object = {}) => ({ id: `m${(n += 1)}`, author: { kind: 'agent', host: 'claude-code', session, name: null }, ...more });
const reply = (id: string) => ({ id, author: { kind: 'person' } });
const child = (of: string, session: string, label: string) => ({ id: `m${(n += 1)}`, author: { kind: 'person' }, reply_to: of, to: { host: 'claude-code', session }, launch: { id: session }, started_with: { reply: of, label } });
const kept = (names: Record<string, string>, was: Record<string, string[]> = {}) => ({ agent_names: Object.entries(names).map(([session, name]) => ({ session, name, ...(was[session] ? { was: was[session] } : {}) })) });

function read(messages: object[], labels: Record<string, string> = {}, given: Record<string, string> = {}) {
  const { thread } = threadWithStarts({ thread_id: 't', project: { id: 'p', name: 'harbor', root: '/h' }, messages: messages as InboxMessageWire[] } as unknown as InboxThread);
  const participants = threadParticipants(thread);
  const sessions = participants.map((p) => ({ session: p.session, sessions: [p.session], own: null })) as never;
  return threadAuthorNames({ participants, thread, live: null, taggable: null, labels, sessions, givenNameOf: (session) => given[session] ?? null });
}
const heads = (...args: Parameters<typeof read>) => Object.fromEntries([...(read(...args).names ?? [])].map(([session, one]) => [session, one.name]));
const listed = (...args: Parameters<typeof read>) => Object.fromEntries([...read(...args).kept].map(([session, one]) => [session, one.name]));

test('the kept names are drawn whoever writes first, over messages, in the @ list and in the panel', () => {
  const names = kept({ own: 'Claude Code', a: 'Claude Code 2', b: 'Claude Code 3' });
  const thread = [claude('own', names), reply('r'), child('r', 'a', 'New Claude Code 2'), child('r', 'b', 'New Claude Code 2')];
  expect(heads(thread)).toEqual({ a: 'Claude Code 2', b: 'Claude Code 3' });
  const wrote = [...thread, claude('b'), claude('a')];
  const want = { own: 'Claude Code', a: 'Claude Code 2', b: 'Claude Code 3' };
  expect(heads(wrote)).toEqual(want);
  expect(listed(wrote)).toEqual(want);
  // A rename (the labels carry it) and a title come before the kept name.
  expect(heads(wrote, { own: 'Harbor main agent', a: 'Scribe' }, { a: 'Scribe' })).toEqual({ own: 'Harbor main agent', a: 'Scribe', b: 'Claude Code 3' });
});

test("an older Inbox's thread is numbered as before, and its @ list and panel take only the names the person gave", () => {
  const thread = [claude('own'), claude('b'), claude('a')];
  expect(heads(thread)).toEqual({ own: 'Claude Code', b: 'Claude Code 2', a: 'Claude Code 3' });
  expect(listed(thread, {}, { a: 'Scribe' })).toEqual({ a: 'Scribe' });
});

test('a new agent is offered under a name none of the thread has or had', () => {
  const block = { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: 'p', name: 'harbor', root: '/h', exists: true }] } as never;
  const offered = (picked: string[], had: ReadonlySet<string>) => newAgents(block, { id: 'p', root: '/h' }, null, picked, false, had).map((one) => one.label);
  expect(offered([], read([claude('own')]).had)).toEqual(['New Claude Code 2']);
  const thread = [claude('own', kept({ own: 'Claude Code', a: 'Reviewer' }, { a: ['Claude Code 2'] })), claude('a')];
  expect(offered([], read(thread, { own: 'Harbor main agent' }).had)).toEqual(['New Claude Code 3']);
  // A draft keeps the pick it has, though the name was taken since.
  expect(offered(['new:claude-code:1'], new Set(['Claude Code']))).toEqual(['New Claude Code', 'New Claude Code 2']);
});

test("an older draft's words tag the agent they tagged, whose row shows its name now", () => {
  const row = (id: string, label: string) => ({ id, host: 'claude-code', label, agent: 'Claude Code', detail: '', group: '', owner: false, wakes: true, taggable: true, project: 'harbor' }) as TagOption;
  const options = namedTagOptions([row('a', 'Claude Code 2'), row('b', 'Claude Code 3')], new Map(), null, new Map([['a', { name: 'Claude Code 2', label: 'Claude Code 2' }]]));
  // One with a title of its own keeps the row it had: the title, cut to fit.
  const cut = { ...row('c', 'Migrate auth … to JWTs'), full: 'Migrate auth tokens from the legacy cookie store to JWTs' };
  expect(namedTagOptions([cut], new Map(), null, new Map([['c', { name: cut.full, label: cut.full }]]))).toEqual([cut]);
  const said = 'Claude Code (another session)';
  const restored = asDraftSays(options, new Map([['a', said]]));
  expect(restored.map((one) => [one.id, one.name, one.label])).toEqual([['a', 'Claude Code 2', said], ['b', undefined, 'Claude Code 3']]);
  const words = `@${said} fix it`;
  const draft = [{ session: 'a', label: said }];
  const standing = (list: readonly TagOption[]) => survivingMentions(words, list.filter((one) => one.id === 'a').map((one) => ({ id: one.id, label: one.label, kind: 'agent' as const, detail: null, canOpen: true }))).map((one) => one.id);
  expect(standing(options)).toEqual([]);
  expect(standing(restored)).toEqual(['a']);
  const part = { key: 'k', target: { message: claude('own') as unknown as InboxMessageWire }, own: [] };
  const { sendTags } = replySendTags([part], standing(restored), { typed: standing(restored), draft, words, seen: new Map(restored.map((one) => [one.id, one])) }, options, 'ask', new Set());
  expect([...sendTags.values()].flat().map((tag) => tag.session)).toEqual(['a']);
});

test('a plan line under a name an agent had is that agent, named as the thread names it', () => {
  const members = [{ session: 'a', name: 'Reviewer', was: ['Claude Code 2'], joined: true, host: 'claude-code' }, { session: 'b', name: 'Claude Code 3', joined: true, host: 'claude-code' }] as InboxSwarmMemberWire[];
  const rows = swarmPlanRows({ parts: [{ who: 'Claude Code 2', what: 'the page', by: 'Claude Code 3' }] } as never, members, new Map([['a', { name: 'Reviewer', label: 'Reviewer' }]]));
  expect(rows.map((one) => [one.member?.session, one.name, one.by])).toEqual([['a', 'Reviewer', 'Claude Code 3']]);
});

test("a closed box's draft whose words say another agent of the thread tags nobody", () => {
  const thread = [claude('own', kept({ own: 'Claude Code', b: 'Claude Code 2' })), claude('b')];
  const row = { id: 'own', host: 'claude-code', label: 'Claude Code', agent: 'Claude Code', detail: '', group: '', owner: false, wakes: true, taggable: true, project: 'harbor' } as TagOption;
  const part = { key: 'k', target: { message: thread[0] as unknown as InboxMessageWire }, own: [] };
  const tagged = (words: string) => replySendTags([part], [], { typed: [], draft: [{ session: 'own', label: 'Claude Code' }], words, seen: new Map([['own', row]]), fullNames: read(thread).had }, [row], 'ask', new Set()).ownTag.recipient_tag?.session;
  expect(tagged('@Claude Code 2 stop')).toBeUndefined();
  expect(tagged('@Claude Code stop')).toBe('own');
});

test("an older computer's thread: a started line keeps what its reply said, whoever writes first", () => {
  const nameOf = ({ author }: InboxMessageWire) => (author.kind === 'agent' && author.session === 'a' ? 'Claude Code 3' : null);
  const line = (first: object) => {
    const { thread } = threadWithStarts({ thread_id: 't', messages: [claude('own', first), reply('r'), child('r', 'a', 'New Claude Code 2'), claude('b'), claude('a')] } as unknown as InboxThread);
    const [started] = thread.messages.find((m) => m.id === 'r')!.started!;
    return startedNow(nameOf, !!started!.kept, started!.host, started!.session, started!.label);
  };
  expect(line({})).toBe('Claude Code 2');
  expect(line(kept({ own: 'Claude Code', a: 'Claude Code 3' }))).toBe('Claude Code 3');
});
