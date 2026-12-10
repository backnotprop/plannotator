/**
 * The window's held thread carries `ghost` (the Ghost button) only from a read. A record that changes who the thread's
 * agents are is read again, so the button comes with a second agent and goes when the person removes one; any other
 * message is applied where it stands, with no read.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { InboxEvent } from '../../api';
import { applyRecord, type HeldThread } from './record';

const T = 'msg_ROOT';
const at = '2026-11-10T10:00:00.000Z';
const agentA = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null } as const;
const agentB = { kind: 'agent', host: 'codex', session: 'ses_b', name: null } as const;
const person = { kind: 'person' } as const;
const msg = (id: string, extra: Partial<InboxMessageWire> = {}): InboxMessageWire =>
  ({ id, thread_id: T, project_id: 'prj', author: agentA, body: id, subject: id === T ? 'Release' : null, created_at: at, resolved_at: null, reply_to: id === T ? null : T, ...extra }) as unknown as InboxMessageWire;
const tag = (session: string, extra: Record<string, unknown> = {}) => ({ session, host: 'codex', name: null, ...extra });
const model = (messages: InboxMessageWire[]): HeldThread => ({
  serverSession: 's',
  cursor: 10,
  thread: { thread_id: T, project: { id: 'prj', name: 'billing', root: '/r' } as never, subject: 'Release', thread_name: null, resolved_at: null, archive_seq: null, messages },
});
const event = (seq: number, m: InboxMessageWire, first = true): InboxEvent => ({ seq, kind: 'message', id: m.id, first, message: m as never });
const one = model([msg(T, { seq: 1 }), msg('msg_P', { author: person, seq: 5, to: { session: 'ses_a', host: 'claude-code' } } as never)]);
const two = model([msg(T, { seq: 1 }), msg('msg_B', { author: agentB, seq: 5 })]);
const kind = (held: HeldThread, e: InboxEvent) => applyRecord(held, e).kind;

test("a second agent's first message is read again: the read brings the Ghost button", () => {
  expect(kind(one, event(11, msg('msg_N', { author: agentB })))).toBe('reread');
});

test('the person tagging an agent the thread has not had is read again', () => {
  expect(kind(one, event(11, msg('msg_N', { author: person, tags: [tag('ses_b')] } as never)))).toBe('reread');
});

test('the person removing an agent (the root\'s Remove list) is read again: the Ghost button goes', () => {
  expect(kind(two, event(12, msg(T, { removed: [{ session: 'ses_b', at }] } as never), false))).toBe('reread');
});

test('an agent handed away, or written to again after it was, is read again', () => {
  expect(kind(two, event(11, msg('msg_N', { author: person, tags: [tag('ses_b', { handed_away: true })] } as never)))).toBe('reread');
  const handed = model([...two.thread.messages, msg('msg_H', { author: person, seq: 6, tags: [tag('ses_b', { handed_away: true })] } as never)]);
  expect(kind(handed, event(11, msg('msg_N', { author: agentB })))).toBe('reread');
});

test('messages from and to the agents already there are applied with no read', () => {
  expect(kind(one, event(11, msg('msg_N')))).toBe('applied');
  expect(kind(two, event(11, msg('msg_N', { author: agentB })))).toBe('applied');
  expect(kind(two, event(11, msg('msg_N', { author: person, tags: [tag('ses_a'), tag('ses_b')] } as never)))).toBe('applied');
});

test("a thread's first agent, written or addressed, is applied with no read: one agent has no ghost thread", () => {
  const started = model([msg(T, { author: person, seq: 1 } as never)]);
  expect(kind(started, event(11, msg('msg_N')))).toBe('applied');
  expect(kind(started, event(11, msg('msg_N', { author: person, to: { session: 'ses_a', host: 'claude-code' } } as never)))).toBe('applied');
  // A permission prompt's author is not an agent of the thread.
  expect(kind(one, event(11, msg('msg_N', { author: { ...agentB, session: 'perm:ses_x' } })))).toBe('applied');
});
