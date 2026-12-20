/**
 * A Send draws its answers as sent as its request leaves (pendingReply.ts). A card the person was writing in keeps its fields until
 * the reply lands, whatever the Inbox has saved of it so far: the words they type or dictate next are saved as before.
 */
import { expect, test } from 'bun:test';
import type { InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { pendingReply, previewPicks } from './pendingReply';

const M = 'msg_1';
const agent = { kind: 'agent' as const, host: 'claude-code', session: 'ses_a', name: null };
const answer = (key: string, rest: Partial<QuestionAnswer>): QuestionAnswer => ({ v: 1, key, kind: 'single', prompt: key, selected: [], ...rest }) as QuestionAnswer;

/** The state each question's card is drawn in: once Send is pressed, and once the request leaves. */
function statesAfterPress(saved: Record<string, QuestionAnswer | null>, unsaved: Record<string, QuestionAnswer>, noteOpen: string[] = []) {
  const questions = Object.entries(saved).map(([key, a], position) => ({ key, position, kind: 'single', prompt: key, state: a ? 'picked' : 'open', answer: a, message_id: M, revision: 1, sent_reply_id: null }) as unknown as InboxQuestion);
  const thread = {
    thread_id: M, project: { id: 'prj' }, subject: null,
    messages: [{ id: M, thread_id: M, project_id: 'prj', reply_to: null, author: agent, subject: null, body: '', created_at: '2026-12-15T06:00:00.000Z', resolved_at: null, idempotency_key: null, questions }],
  } as unknown as InboxThread;
  const picks = new Map(Object.entries(unsaved).map(([key, a]) => [`${M}/${key}`, a]));
  const send = pendingReply(thread, '', picks, [], () => 'Claude Code', undefined, (at) => noteOpen.includes(at));
  const states = (leaving: boolean) => Object.fromEntries(previewPicks(thread.messages[0]!, [{ ...send, leaving }]).questions!.map((q) => [q.key, q.state]));
  return { pressed: states(false), left: states(true) };
}

test('every card stays open until the request leaves; then a plain pick shows as sent, and one with words in it stays open', () => {
  expect(
    statesAfterPress(
      { pick: answer('pick', { selected: ['A'] }), free: answer('free', { text: 'one' }), note: answer('note', { selected: ['A'], note: 'why' }), other: null, opened: answer('opened', { selected: ['A'] }), asked: null },
      { other: answer('other', { other: 'one' }) },
      [`${M}/opened`],
    ),
  ).toEqual({
    pressed: { pick: 'picked', free: 'picked', note: 'picked', other: 'open', opened: 'picked', asked: 'open' },
    left: { pick: 'sent', free: 'picked', note: 'picked', other: 'open', opened: 'picked', asked: 'open' },
  });
});

test('the pending row names the chosen agent even when someone else wrote last or the recipient has not spoken', () => {
  const message = { id: M, thread_id: M, project_id: 'prj', reply_to: null, author: agent, subject: null, body: '', created_at: '2026-12-15T06:00:00.000Z', resolved_at: null, idempotency_key: null };
  const thread = {
    thread_id: M, project: { id: 'prj' }, subject: null,
    messages: [message, { ...message, id: 'msg_2' }, { ...message, id: 'msg_3', author: { ...agent, session: 'ses_b' } }],
  } as unknown as InboxThread;
  const preview = (session?: string) => pendingReply(thread, 'Got it.', new Map(), [], () => 'Claude Code', undefined, undefined,
    session ? { host: agent.host, session } : undefined).message;
  expect(preview().reply_to).toBe('msg_3');
  expect(preview('ses_a').reply_to).toBe('msg_2');
  expect(preview('ses_c').to).toEqual({ host: agent.host, session: 'ses_c' });
});
