import { describe, expect, test } from 'bun:test';
import type { InboxLaunchRecord, InboxThread } from '@plannotator/core/inbox-types';
import { threadFacts, type FactWords } from './threadFacts';

const said = (facts: FactWords[]) => facts.map((fact) => fact.map((part) => (typeof part === 'string' ? part : part.name)).join(''));

function thread(over: { started_by_person?: boolean; author?: 'agent' | 'person'; days?: number } = {}): InboxThread {
  const at = (d: number, h: number) => new Date(2026, 11, 14 + d, h, 0).toISOString();
  const root = {
    id: 'm1', thread_id: 'm1', created_at: at(0, 9), body: 'Fix the leap day import.',
    author: over.author === 'agent' ? { kind: 'agent', host: 'claude-code', session: 'ses-1' } : { kind: 'person' },
    started_by_person: over.started_by_person, to: over.started_by_person ? { host: 'claude-code', session: 'ses-1' } : null,
  };
  const last = { ...root, id: 'm2', created_at: at(over.days ?? 0, 17), author: { kind: 'agent', host: 'claude-code', session: 'ses-1' } };
  return { thread_id: 'm1', subject: 'Leap day', project: { name: 'harbor', root: '/home/charlie/src/harbor' }, messages: [root, last] } as unknown as InboxThread;
}

const launch = (over: Partial<InboxLaunchRecord> = {}) => ({ id: 'l1', agent: 'claude-code', folder: '/home/charlie/src/harbor', started_at: '', session_ref: null, scratch: false, ...over }) as InboxLaunchRecord;

describe('thread Details facts', () => {
  test('a launched session lists how it started, where, its permissions and model, then the count and span', () => {
    const facts = said(threadFacts({ thread: thread({ started_by_person: true, days: 2 }), launched: launch({ full_permissions: true, model: 'fable', effort: 'high', from: { machine: 'laptop-id', name: 'Laptop' } }), withName: 'Claude Code', coordinatorChat: false, home: '/home/charlie' }));
    expect(facts[0]).toBe('You started Claude Code in harbor from Laptop');
    expect(facts[1]).toBe('~/src/harbor');
    expect(facts[2]).toBe('Full permissions');
    expect(facts[3]).toContain('high effort');
    expect(facts[4]).toMatch(/^2 messages, .+ to .+/);
    expect(facts).toHaveLength(5);
  });

  test('a Claude Code launch without full permissions says its mode', () => {
    expect(said(threadFacts({ thread: thread({ started_by_person: true }), launched: launch(), withName: null, coordinatorChat: false, home: null }))).toContain('Auto mode');
    expect(said(threadFacts({ thread: thread({ started_by_person: true }), launched: launch({ own_mode: true }), withName: null, coordinatorChat: false, home: null }))).toContain('Your default mode');
  });

  test('a thread a linked computer sent without its launch shows what is known and never an empty line', () => {
    const facts = said(threadFacts({ thread: thread({ author: 'agent' }), launched: null, withName: 'Claude Code', coordinatorChat: false, home: null }));
    expect(facts[0]).toBe('Claude Code started this thread in harbor');
    expect(facts).toHaveLength(3);
    for (const fact of facts) expect(fact.trim()).not.toBe('');
    const nameless = said(threadFacts({ thread: thread({ author: 'agent' }), launched: null, withName: null, coordinatorChat: false, home: null }));
    expect(nameless).toHaveLength(2);
  });

  test('the person started it: to whom, where', () => {
    expect(said(threadFacts({ thread: thread({ started_by_person: true }), launched: null, withName: 'Bob Tully', coordinatorChat: false, home: null }))[0]).toBe('You started this thread, to Bob Tully in harbor');
  });
});
