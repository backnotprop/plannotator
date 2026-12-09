/** The `/` rows a session's own commands add to a reply, and the command a Send posts from them (compose/agentCommands.ts). */
import { expect, test } from 'bun:test';
import { COMMAND_SENDS_ONLY_WORDS, agentCommandRows, commandMarks, commandToSend, machineTakesCommands, restoredCommand, startsWithCommand } from './agentCommands';
import { skillSourcesWith, withAgentSkills } from '../skills';

const frob = { name: 'frobnicate', description: 'Frobs', kind: 'run' as const };
const tidy = { name: 'tidy-up', description: 'Tidies', kind: 'skill' as const };
const session = { host: 'claude-code', commands: [frob, tidy] };
const rows = (over: Partial<Parameters<typeof agentCommandRows>[0]> = {}) => agentCommandRows({ session, capable: true, hasFiles: false, onPick: () => {}, ...over });

test('a run command is a first-word row labelled with its agent, and a skill joins the catalog as a model-invocable entry', () => {
  const { commands, skills } = rows();
  expect(commands.map((c) => ({ name: c.name, kind: c.kind, source: c.source, first: c.firstWordOnly }))).toEqual([{ name: 'frobnicate', kind: 'send', source: 'Claude Code', first: true }]);
  expect(skills).toEqual([{ name: 'tidy-up', root: 'claude', description: 'Tidies', humanOnly: false, source: 'Claude Code' }]);
});

test('an unknown name a session reports is listed, with the agent of its host', () => {
  const made = agentCommandRows({ session: { host: 'opencode', commands: [{ name: 'zz-never-heard-of', description: '', kind: 'run' }] }, capable: true, hasFiles: false, onPick: () => {} });
  expect(made.commands.map((c) => [c.name, c.source])).toEqual([['zz-never-heard-of', 'OpenCode']]);
});

test.each([
  ['a target that is not a live session (a new one)', { session: null }],
  ['a thread whose machine lacks agent-commands', { capable: false }],
  ['a session that listed none', { session: { host: 'claude-code' } }],
])('no rows for %s', (_name, over) => {
  const made = rows(over);
  expect([made.commands, made.skills]).toEqual([[], []]);
});

test('with files attached a run row is disabled with its hint', () => {
  expect(rows({ hasFiles: true }).commands[0]!.disabled).toBe(COMMAND_SENDS_ONLY_WORDS);
  expect(rows().commands[0]!.disabled).toBeUndefined();
});

test('picking a run row marks the reply with its name', () => {
  const picks: string[] = [];
  rows({ onPick: (name) => picks.push(name) }).commands[0]!.run('/frobnicate ');
  expect(picks).toEqual(['frobnicate']);
});

test('only a machine with the agent-commands mark takes commands; this computer always does', () => {
  expect(machineTakesCommands(null)).toBe(true);
  expect(machineTakesCommands({ marks: ['star', 'agent-commands'] })).toBe(true);
  expect(machineTakesCommands({ marks: ['star'] })).toBe(false);
  expect(machineTakesCommands({})).toBe(false);
});

const send = (words: string, over: Partial<Parameters<typeof commandToSend>[0]> = {}) =>
  commandToSend({ mark: { name: 'frobnicate', session: 'ses-a' }, words, recipient: 'ses-a', runNames: new Set(['frobnicate']), onlyWords: true, ...over });

test('a marked reply posts the name and the rest of its words as args', () => {
  expect(send('/frobnicate wide  and deep ')).toEqual({ name: 'frobnicate', args: 'wide  and deep' });
  expect(send('  /frobnicate')).toEqual({ name: 'frobnicate', args: '' });
  expect(send('/frobnicate\nsecond line')).toEqual({ name: 'frobnicate', args: 'second line' });
});

test.each([
  ['no mark', { mark: null }],
  ['a first word edited into another name', { words: '/frobnicated wide' }],
  ['the name moved off the first word', { words: 'please /frobnicate' }],
  ['a reply going to another session', { recipient: 'ses-b' }],
  ['a session that dropped the command', { runNames: new Set<string>() }],
  ['files or comments in the reply', { onlyWords: false }],
])('the words go as words with %s', (_name, over) => {
  const words = 'words' in over ? (over as { words: string }).words : '/frobnicate wide';
  expect(send(words, over as never)).toBeNull();
});

test('a name is the first word only when whole', () => {
  expect([startsWithCommand('/a b', 'a'), startsWithCommand('/ab', 'a'), startsWithCommand('/a', 'a'), startsWithCommand(' /a', 'a')]).toEqual([true, false, true, true]);
});

test("the person's own skill of the same name stays in the Send's catalog", async () => {
  const own = { name: 'tidy-up', root: 'claude' as const, description: 'mine', humanOnly: false };
  const theirs = rows().skills;
  expect(withAgentSkills([own], theirs)).toEqual([own]);
  expect(withAgentSkills([], theirs).map((e) => e.name)).toEqual(['tidy-up']);
  expect(typeof skillSourcesWith(theirs).catalog).toBe('function');
});

test('the mark is kept per thread and cleared', () => {
  commandMarks.set('thr-1', { name: 'frobnicate', session: 'ses-a' });
  expect(commandMarks.get('thr-1')).toEqual({ name: 'frobnicate', session: 'ses-a' });
  expect(commandMarks.get('thr-2')).toBeNull();
  commandMarks.set('thr-1', null);
  expect(commandMarks.get('thr-1')).toBeNull();
});

test.each<{ name: string; words: string; recipient: string | null; want: { name: string; session: string } | null }>([
  { name: 'a draft opening with a run command', words: '/frobnicate wide', recipient: 'ses-a', want: { name: 'frobnicate', session: 'ses-a' } },
  { name: 'a draft opening with another word', words: 'see /frobnicate', recipient: 'ses-a', want: null },
  { name: 'a draft with no live recipient', words: '/frobnicate', recipient: null, want: null },
  { name: 'a name the session does not list', words: '/defrob', recipient: 'ses-a', want: null },
])('a restored draft is marked again from its words: $name', ({ words, recipient, want }) => {
  expect(restoredCommand(words, recipient, new Set(['frobnicate']))).toEqual(want);
});

test('a restored draft drops an older mark until Send reads its words', () => {
  commandMarks.set('thr-r', { name: 'frobnicate', session: 'ses-a' });
  commandMarks.restored('thr-r', true);
  expect([commandMarks.get('thr-r'), commandMarks.wasRestored('thr-r')]).toEqual([null, true]);
  commandMarks.set('thr-r', null);
  expect(commandMarks.wasRestored('thr-r')).toBe(false);
});
