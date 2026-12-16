/**
 * The questions view's cards (thread/questionsOnlyModel.ts): what waits on the person first, in thread order, from the
 * foot's own lists, then everything else that was asked; one group per message; nothing for a message with no question.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { threadOpenActions, threadOpenQuestions } from '../openQuestions';
import { questionsOnlyModel, threadHasQuestions } from './questionsOnlyModel';

const AGENT = { kind: 'agent' as const, host: 'claude-code', session: 'ses_a', name: null };
const PERSON = { kind: 'person' as const };

function q(key: string, state: InboxQuestion['state'], kind: string = 'single'): InboxQuestion {
  return { key, kind, prompt: key, state, answer: state === 'picked' && kind !== 'action' ? { v: 1, key, kind, prompt: key, selected: ['Yes'] } : null } as unknown as InboxQuestion;
}
function message(id: string, questions: InboxQuestion[] = [], actions: InboxQuestion[] = [], author: InboxMessageWire['author'] = AGENT): InboxMessageWire {
  return { id, thread_id: 'msg_1', author, body: 'Long words the view leaves out.', created_at: '2026-12-08T10:00:00.000Z', questions, actions } as unknown as InboxMessageWire;
}

const messages = [
  message('msg_1', [q('a', 'sent'), q('b', 'open')]),
  message('msg_2', [], [], PERSON),
  message('msg_3'),
  message('msg_4', [q('c', 'superseded'), q('d', 'picked')]),
  message('msg_5', [q('e', 'open')], [q('act1', 'open', 'action'), q('act2', 'picked', 'action')]),
];
const open = (list: readonly InboxMessageWire[], live = (_m: InboxMessageWire) => true) => ({ questions: threadOpenQuestions(list, live).questions, actions: threadOpenActions(list, live) });

describe('questionsOnlyModel', () => {
  test('what waits comes first, in thread order, one group per message; a picked question (the draft) stays with it', () => {
    const model = questionsOnlyModel(messages, open(messages));
    expect(model.open.map((g) => [g.messageId, g.questions, g.actions])).toEqual([
      ['msg_1', ['b'], []],
      ['msg_4', ['d'], []],
      // An action item marked in the draft waits for the Send: it stays here, beside the one still open.
      ['msg_5', ['e'], ['act1', 'act2']],
    ]);
    expect(model.openCount).toBe(5);
  });

  test('the rest (sent, replaced) follows in thread order; messages with nothing asked draw nothing', () => {
    const model = questionsOnlyModel(messages, open(messages));
    expect(model.done.map((g) => [g.messageId, g.questions])).toEqual([
      ['msg_1', ['a']],
      ['msg_4', ['c']],
    ]);
    expect(model.doneCount).toBe(2);
    const ids = [...model.open, ...model.done].map((g) => g.messageId);
    expect(ids).not.toContain('msg_2');
    expect(ids).not.toContain('msg_3');
  });

  test('a message that no longer takes answers (archived) puts its questions with the rest, never with what waits', () => {
    const live = (m: InboxMessageWire) => m.id !== 'msg_5';
    const model = questionsOnlyModel(messages, open(messages, live), live);
    expect(model.open.map((g) => g.messageId)).toEqual(['msg_1', 'msg_4']);
    expect(model.done.find((g) => g.messageId === 'msg_5')).toEqual({ messageId: 'msg_5', questions: ['e'], actions: ['act1', 'act2'] });
  });

  test('nothing waits: an empty open part, the rest still there', () => {
    const answered = [message('msg_1', [q('a', 'sent')])];
    const model = questionsOnlyModel(answered, open(answered));
    expect(model.open).toEqual([]);
    expect(model.openCount).toBe(0);
    expect(model.doneCount).toBe(1);
  });

  test('the switch is offered only on a thread where an agent asked something', () => {
    expect(threadHasQuestions(messages)).toBe(true);
    expect(threadHasQuestions([message('msg_1'), message('msg_2', [], [], PERSON)])).toBe(false);
  });
});
