/**
 * Which messages the thread pane draws (drawnMessages.ts). What regresses if this fails: the Inbox's watch note to a
 * coordinator's agent (server inbox-coordinator-watch.ts) drawn in the person's coordinator chat, or the coordinator's
 * own words in a thread it coordinates no longer drawn.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { threadCopyCount, threadMarkdown } from '../copyMarkdown';
import { drawnMessages, withoutUndrawnNotes } from './drawnMessages';

const note = (kind: 'start' | 'tell' | 'watch', id: string) =>
  ({ id, thread_id: 'msg_chat', author: { kind: 'person' }, body: 'Needs the person: …', created_at: '2026-12-04T09:00:00Z', coordinator_note: { coordinator: 'coo_x', name: 'Release desk', host: 'claude-code', kind } }) as unknown as InboxMessageWire;

test("the pane's thread, Copy thread and its count leave the watch's note out, never copied as the person's", () => {
  const thread = { thread_id: 'msg_chat', subject: 'Desk', project: { name: 'ledger' }, messages: [note('tell', 'msg_b'), { ...note('watch', 'msg_c'), body: 'WATCH-NOTE-BODY' }] } as unknown as InboxThread;
  expect(withoutUndrawnNotes(thread).messages.map((m) => m.id)).toEqual(['msg_b']);
  expect(threadCopyCount(thread)).toBe(1);
  expect(threadMarkdown(thread)).not.toContain('WATCH-NOTE-BODY');
  expect(threadMarkdown(thread)).toContain('1 message');
  const plain = { ...thread, messages: [note('tell', 'msg_b')] };
  expect(withoutUndrawnNotes(plain)).toBe(plain);
});

test("the coordinator watch's note is not drawn; a coordinator's start and tell are", () => {
  const messages = [note('start', 'msg_a'), note('tell', 'msg_b'), note('watch', 'msg_c')];
  const drawn = drawnMessages(messages, { launchOn: true, hidden: new Set() });
  expect(messages.filter(drawn).map((m) => m.id)).toEqual(['msg_a', 'msg_b']);
});

test('a page press that answered is drawn as its answer with one quiet line; a miss, a take back or a plain press keeps its own row', async () => {
  const { pressedInPage } = await import('./pagePress');
  const { withPressesOnAnswers } = await import('./drawnMessages');
  const at = '2026-12-14T22:28:00Z';
  const agent = { id: 'msg_a', thread_id: 'msg_a', author: { kind: 'agent', host: 'claude-code', session: 's1' }, body: 'Pick pictures', created_at: at } as unknown as InboxMessageWire;
  const press = (id: string, answered: unknown, extra: Record<string, unknown> = {}) =>
    ({ id, thread_id: 'msg_a', reply_to: 'msg_a', author: { kind: 'person' }, body: '[The person clicked in your page in message msg_a. …]', created_at: at, page_actions: { actions: [{ v: 1, id: `act_${id}`, action: 'send', label: 'Send 4 pictures', gesture: 'click', at, ...(answered ? { answered } : {}) }], settled_at: at }, ...extra }) as unknown as InboxMessageWire;
  // The answer a press wrote carries the store's mark: the control's words and the press's row.
  const reply = (id: string, extra: Record<string, unknown> = {}) => ({ id, thread_id: 'msg_a', reply_to: 'msg_a', author: { kind: 'person' }, body: 'Answered 1 question.', created_at: at, pressed_in_page: { label: 'Send 4 pictures', row: 'msg_p' }, ...extra }) as unknown as InboxMessageWire;
  const answered = (message: string, extra: Record<string, unknown> = {}) => ({ message, type: 'question.answered', asked: 'Which pictures?', chosen: ['Gulls'], ...extra });
  const thread = (messages: InboxMessageWire[]) => ({ thread_id: 'msg_a', messages }) as unknown as InboxThread;

  // One press that answered: one message, the answer, saying it was pressed in the page; the store's records untouched.
  const one = thread([agent, press('msg_p', answered('msg_r')), reply('msg_r')]);
  const drawn = withPressesOnAnswers(one);
  expect(drawn.messages.map((m) => m.id)).toEqual(['msg_a', 'msg_r']);
  expect(pressedInPage(drawn.messages[1]!)).toBe('Sent from the page: Send 4 pictures');
  expect(drawn.messages[1]!.body).toBe('Answered 1 question.');
  expect(one.messages).toHaveLength(3);

  // Each of these keeps the press's own row, and its answer (if any) has no line.
  const kept = [
    [agent, press('msg_p', { missed: 'ambiguous' })],
    [agent, press('msg_p', null)],
    [agent, press('msg_p', answered('msg_r', { taken_back_at: at })), reply('msg_r', { taken_back_at: at })],
    [agent, press('msg_p', answered('msg_r'))],
    // A person's typed reply that no press wrote, beside a press that answered nothing: no line on it.
    [agent, press('msg_p', { missed: 'already_answered' }), reply('msg_r', { pressed_in_page: undefined })],
  ];
  for (const messages of kept) {
    const t = thread(messages);
    const out = withPressesOnAnswers(t);
    expect(out.messages.map((m) => m.id)).toEqual(t.messages.map((m) => m.id));
    expect(out.messages.map(pressedInPage)).toEqual(t.messages.map(() => null));
  }
  // A press that answered nothing tells its page's message which question it named ('' for none it could read), so
  // that question's card opens; a press that answered tells nothing.
  const { pageMissed } = await import('./pagePress');
  const missedRow = press('msg_p', { missed: 'unknown_choice' });
  (missedRow.page_actions!.actions[0] as { answers?: unknown }).answers = { question: ' Which pictures? ', pick: 'Gull' };
  expect([...(pageMissed(withPressesOnAnswers(thread([agent, missedRow])).messages[0]!) ?? [])]).toEqual(['Which pictures?', 'which pictures']);
  expect([...(pageMissed(withPressesOnAnswers(thread([agent, press('msg_p', { missed: 'unreadable' })])).messages[0]!) ?? [])]).toEqual(['']);
  expect(pageMissed(withPressesOnAnswers(thread([agent, press('msg_p', answered('msg_r')), reply('msg_r')])).messages[0]!)).toBeNull();
  // The answer says it was pressed in the page by its own mark: also with its row taken back (drawn on its own), or
  // not in this read.
  for (const messages of [[agent, press('msg_p', answered('msg_r'), { taken_back_at: at }), reply('msg_r')], [agent, reply('msg_r')]]) {
    const out = withPressesOnAnswers(thread(messages));
    expect(out.messages.map((m) => [m.id, pressedInPage(m)])).toEqual(messages.map((m) => [m.id, m.id === 'msg_r' ? 'Sent from the page: Send 4 pictures' : null]));
  }
});
