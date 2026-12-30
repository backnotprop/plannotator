/**
 * The thread pane reads a question's replacement, the questions it replaces and a reask's pick count from lookups built
 * once per message list (messageWalks.ts, `replacementIndex`), not from a walk per question. A lookup that answered
 * differently from the walk would draw a replaced card as standing, or the wrong "Replaces" line.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { replacedBy, replacementIndex, replacementOf } from '../components/ReplacedQuestion';
import { picksByReply } from './messageWalks';

const agent = { kind: 'agent' as const, host: 'claude-code', session: 'ses_a', name: null };
const q = (message_id: string, key: string, rest: Partial<InboxQuestion> = {}) => ({ key, message_id, prompt: key, state: 'open', superseded_by: null, sent_reply_id: null, ...rest }) as unknown as InboxQuestion;
const msg = (id: string, questions: InboxQuestion[] = []) => ({ id, thread_id: 't', author: agent, body: '', created_at: '2026-12-15T06:00:00.000Z', questions }) as unknown as InboxMessageWire;

// m1's questions are replaced by m2's `x` (twice), by m3 with nothing in their place, and by a message not in the
// thread; m2's own `y` is replaced again by m3's `z`; two replies hold picks.
const messages = [
  msg('m1', [
    q('m1', 'a', { superseded_by: { message_id: 'm2', key: 'x' }, state: 'superseded' }),
    q('m1', 'b', { superseded_by: { message_id: 'm2', key: 'x' }, state: 'superseded' }),
    q('m1', 'c', { superseded_by: { message_id: 'm3', key: null }, state: 'superseded' }),
    q('m1', 'd', { superseded_by: { message_id: 'gone', key: 'x' }, state: 'superseded' }),
    q('m1', 'e', { superseded_by: { message_id: 'm2', key: 'nope' }, sent_reply_id: 'r1', state: 'sent' }),
  ]),
  msg('m2', [q('m2', 'x'), q('m2', 'y', { superseded_by: { message_id: 'm3', key: 'z' }, sent_reply_id: 'r1' })]),
  msg('r1'),
  msg('m3', [q('m3', 'z', { sent_reply_id: 'r2' }), q('m3', 'null')]),
  msg('r2'),
];

test('the one-walk lookups give what the per-question walks gave, for every question of the thread', () => {
  const index = replacementIndex(messages);
  const questions = messages.flatMap((m) => m.questions ?? []);
  for (const question of questions) {
    expect(index.replacementOf(question)).toEqual(replacementOf(messages, question));
    expect(index.replacedBy(question)).toEqual(replacedBy(messages, question));
  }
  expect(index.replacedBy(questions.find((x) => x.key === 'x')!).map((x) => x.key)).toEqual(['a', 'b']);
  const picks = picksByReply(messages);
  for (const m of messages) expect(picks.get(m.id) ?? 0).toBe(messages.reduce((n, x) => n + (x.questions ?? []).filter((y) => y.sent_reply_id === m.id).length, 0));
});
