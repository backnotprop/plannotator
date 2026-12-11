import { describe, expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { threadSpeaker } from './speaker';

const agent = (extra: Partial<InboxMessageWire> = {}) =>
  ({ id: 'm1', author: { kind: 'agent', host: 'claude-code', session: 's1', name: null }, body: 'x', ...extra }) as unknown as InboxMessageWire;
const person = { id: 'm2', author: { kind: 'person' }, body: 'x' } as unknown as InboxMessageWire;

describe('the name the thread gives a message (heads, bodies and the questions view)', () => {
  test("a named session's own name leads; its agent stays the kind", () => {
    const s = threadSpeaker(agent(), 'Release notes', 'ignored while named');
    expect([s.name, s.kind, s.named, s.label, s.shown]).toEqual(['Release notes', 'Claude Code', 'Release notes', null, 'Release notes']);
  });

  test("a session named as its agent is the agent's name, with its label after it", () => {
    const s = threadSpeaker(agent(), 'Claude Code', 'Fix login redirect');
    expect([s.name, s.named, s.label, s.shown]).toEqual(['Claude Code', null, 'Fix login redirect', 'Claude Code · Fix login redirect']);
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
