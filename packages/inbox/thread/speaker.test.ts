import { describe, expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { threadSpeaker } from './speaker';

const agent = (extra: Partial<InboxMessageWire> = {}) =>
  ({ id: 'm1', author: { kind: 'agent', host: 'claude-code', session: 's1', name: null }, body: 'x', ...extra }) as unknown as InboxMessageWire;
const person = { id: 'm2', author: { kind: 'person' }, body: 'x' } as unknown as InboxMessageWire;

describe('the name the thread gives a message (heads, bodies and the questions view)', () => {
  test("a named session's own name leads, its tool after it", () => {
    const s = threadSpeaker(agent(), 'Release notes', 'ignored while named');
    expect([s.name, s.kind, s.named, s.label, s.shown]).toEqual(['Release notes', 'Claude Code', 'Release notes', 'Claude Code', 'Release notes · Claude Code']);
    expect(threadSpeaker(agent(), 'Claude Code', 'Fix login redirect').shown).toBe('Fix login redirect · Claude Code');
  });

  test("a name the screen says already is not said again: the thread's title, whole or cut with \"…\", or its project", () => {
    const said = ['Fix the login redirect loop', 'harbor'];
    for (const name of ['Fix the login redirect loop', 'fix the login  redirect…', 'Harbor']) expect([name, threadSpeaker(agent(), null, name, { said }).shown]).toEqual([name, 'Claude Code']);
    expect(threadSpeaker(agent(), null, 'harbor-ops', { said }).shown).toBe('harbor-ops · Claude Code');
    // Where the thread names its agents apart, the name stays.
    expect(threadSpeaker(agent(), 'harbor', null, { said }).shown).toBe('harbor · Claude Code');
  });

  test('a subagent leads with its own name, then the session it works for; a coordinator is its name alone', () => {
    const sub = agent({ author: { kind: 'agent', host: 'claude-code', session: 's1', name: null, subagent: { id: 'a1', name: 'Explore' } } } as Partial<InboxMessageWire>);
    expect(threadSpeaker(sub, null, 'harbor-ops').shown).toBe('Explore · harbor-ops');
    expect(threadSpeaker(sub, null, null).shown).toBe('Explore · Claude Code');
    expect(threadSpeaker(agent(), 'Fleet', null, { alone: true }).shown).toBe('Fleet');
  });

  test('a label that only repeats the agent\'s name is not drawn after it ("boxd · boxd")', () => {
    const cloud = agent({ author: { kind: 'agent', host: 'cloud-other', session: 'cloud.0a1b2c', name: 'boxd' } } as Partial<InboxMessageWire>);
    expect(threadSpeaker(cloud, null, 'boxd')).toMatchObject({ name: 'boxd', label: null, shown: 'boxd' });
  });

  test('an unnamed, unlabelled session is its agent', () => {
    expect(threadSpeaker(agent(), null, null).shown).toBe('Claude Code');
  });

  test('the person is "You", never a label; a coordinator\'s note is its name', () => {
    expect(threadSpeaker(person, 'Release notes', 'a label')).toMatchObject({ name: 'You', kind: null, named: null, label: null });
    const note = { ...person, coordinator_note: { name: 'Fleet' } } as unknown as InboxMessageWire;
    expect(threadSpeaker(note, null, null).name).toBe('Fleet');
  });
});
