/**
 * The thread's tick rail without the DOM (thread/tickEntries.ts): which messages get a tick, what each one's card
 * says, and how a thread too long for the rail merges neighbours. The DOM half is packages/inbox/threadTickRail.test.tsx.
 */
import { expect, test } from 'bun:test';
import type { InboxAuthor, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { mergeTicks, railLayout, threadTickEntries, tickLength, TICK_PITCH_MIN, type TickEntry } from './tickEntries';

const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const PERSON: InboxAuthor = { kind: 'person' };

function msg(id: string, author: InboxAuthor, body: string, extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return { id, project_id: 'prj', thread_id: 'msg_1', reply_to: null, author, subject: null, body, created_at: '2026-11-29T09:00:00.000Z', resolved_at: null, idempotency_key: null, seq: 1, ...extra } as InboxMessageWire;
}
function ask(messageId: string, prompt: string, extra: Partial<InboxQuestion> = {}): InboxQuestion {
  return { key: `q-${messageId}`, position: 0, kind: 'single', prompt, context: null, choices: [], recommendation: null, suggested_text: null, stopped: null, holds_up: [], asked_by_agent_id: null, orphaned: false, state: 'open', answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: messageId, superseded_by: null, ...extra } as InboxQuestion;
}
const picked = (q: InboxQuestion, choice: string, replyId: string): InboxQuestion => ({ ...q, state: 'sent', sent_reply_id: replyId, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [choice] } as never });

const caQ = ask('msg_a2', 'Which CA should issue the new edge cert?');
const keepQ = ask('msg_a4', 'Keep the old key on disk for 24 hours?');
const action = ask('msg_a5', 'Approve the production cert push on the harbor deploy page', { kind: 'action' as never });
const THREAD = [
  msg('msg_a1', AGENT, 'I am starting on the edge TLS cert for harbor.'),
  msg('msg_p1', PERSON, 'Go ahead.\nIt has to be live by Saturday noon.'),
  msg('msg_a2', AGENT, 'Before I issue it, one call.\n\n:::question\nWhich CA should issue the new edge cert?\n\n- [ ] Let’s Encrypt\n- [ ] The internal CA\n:::', { questions: [picked(caQ, 'Let’s Encrypt', 'msg_p2')] }),
  msg('msg_p2', PERSON, 'Answered 1 question.\n\n## Answers to your questions\n\n1. **Which CA?** Let’s Encrypt'),
  msg('msg_a3', AGENT, '**Issued** a staging cert for [edge.harbor.example](https://edge.harbor.example). The handshake picture is attached.', { attachments: [{ name: 'handshake-steps.png' }] as never }),
  msg('msg_a4', AGENT, 'One more call.\n\n:::question\nKeep the old key on disk for 24 hours?\n\n- [ ] Yes\n- [ ] No\n:::', { questions: [keepQ] }),
  msg('msg_a5', AGENT, 'One thing is left for you.\n\n:::action\nApprove the production cert push on the harbor deploy page\n:::', { actions: [action] }),
];

test('a tick for each message the person sent and each agent message with a question or an action item, nothing else', () => {
  expect(threadTickEntries(THREAD).map((e) => e.id)).toEqual(['msg_p1', 'msg_a2', 'msg_p2', 'msg_a4', 'msg_a5']);
  // One of the Inbox's notes is the person's in the record, but not a message they sent.
  const note = msg('msg_n1', PERSON, 'Set aside when you marked the thread read.', { set_aside: ['q-msg_a4'] });
  expect(threadTickEntries([...THREAD, note]).map((e) => e.id)).not.toContain('msg_n1');
});

test("each card's lines: the person's first line and how the agent's reply starts, a question open or picked, a pick and its question, an action item's state", () => {
  const byId = Object.fromEntries(threadTickEntries(THREAD).map((e) => [e.id, e])) as Record<string, TickEntry>;
  // The person's message: their first line; under it how the agent's next reply starts (no Markdown), and what it carried.
  expect(byId.msg_p1).toEqual({ id: 'msg_p1', title: 'Go ahead.', sub: 'Before I issue it, one call.', carried: null });
  // A question, answered: the prompt and the pick.
  expect(byId.msg_a2).toEqual({ id: 'msg_a2', title: 'Which CA should issue the new edge cert?', sub: 'You picked: Let’s Encrypt', carried: null });
  // The reply that sent it: the pick and which question, never the store's "Answered 1 question.".
  expect(byId.msg_p2).toEqual({ id: 'msg_p2', title: 'Let’s Encrypt', sub: 'Your pick for “Which CA should issue the new edge cert?”', carried: null });
  expect(byId.msg_a4!.sub).toBe('Open');
  // An action item's own card does not count itself; a question's card says the action items its message carried.
  expect(byId.msg_a5).toEqual({ id: 'msg_a5', title: 'Approve the production cert push on the harbor deploy page', sub: 'Open', carried: null });
  const both = { ...THREAD[5]!, actions: [action] };
  expect(threadTickEntries([both])[0]!.carried).toBe('1 action item');
  // A reply whose answer has files: their names on the last line; links keep their words, bold goes.
  const thread = [msg('msg_p0', PERSON, 'Ship it to staging first.'), THREAD[4]!];
  expect(threadTickEntries(thread)[0]).toEqual({ id: 'msg_p0', title: 'Ship it to staging first.', sub: 'Issued a staging cert for edge.harbor.example. The handshake picture is attached.', carried: 'handshake-steps.png' });
  // An action item marked done says so.
  const done = { ...action, state: 'sent', action_result: { outcome: 'done', note: null, at: '2026-11-29T10:00:00.000Z', by: 'person' } } as InboxQuestion;
  expect(threadTickEntries([{ ...THREAD[6]!, actions: [done] }])[0]!.sub).toBe('Done');
});

test('a reply with typed words after the store line keeps the words, not "Answered 1 question."', () => {
  const thread = [msg('msg_p9', PERSON, 'Answered 1 question. The plan is close. Two notes on the file.')];
  expect(threadTickEntries(thread)[0]!.title).toBe('The plan is close. Two notes on the file.');
});

test('long threads: one tick each while they fit 8 px apart, then even merges; a tick grows to 16, 12, 9, 7 and never past the room', () => {
  // 720 px of rail: 60 entries keep a tick each (12 px apart), 90 move closer, 200 merge into 90 ticks.
  expect(railLayout(60, 720)).toEqual({ pitch: 12, slots: 60 });
  expect(railLayout(90, 720)).toEqual({ pitch: 8, slots: 90 });
  expect(railLayout(200, 720)).toEqual({ pitch: TICK_PITCH_MIN, slots: 90 });
  const entries = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, title: `t${i}`, sub: null, carried: null }));
  const ticks = mergeTicks(entries, 90);
  expect(ticks).toHaveLength(90);
  // Every entry once, in order; each tick stands for two or three neighbours.
  expect(ticks.flatMap((t) => t.entries.map((e) => e.id))).toEqual(entries.map((e) => e.id));
  expect(new Set(ticks.map((t) => t.entries.length))).toEqual(new Set([2, 3]));
  expect(mergeTicks(entries.slice(0, 5), 90).map((t) => t.entries.length)).toEqual([1, 1, 1, 1, 1]);
  expect([null, 0, 1, 2, 3, 4].map((d) => tickLength(d, 16))).toEqual([6, 16, 12, 9, 7, 6]);
  // A narrower band (a smaller padding) caps the longest tick so it stays clear of the text.
  expect(tickLength(0, 11)).toBe(11);
});
