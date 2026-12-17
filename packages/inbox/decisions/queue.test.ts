import { expect, test } from 'bun:test';
import type { InboxDecision, InboxThread } from '@plannotator/core/inbox-types';
import { emptyQueue, freshPicks, groupKeys, groupSendTargets, headLine, leftCount, mergeDecisions, nextId, putOff, sentAndNext } from './model';

const session = 's:claude-code\u0000ses_api';
function draft(message: string, key: string, machine?: string): InboxDecision {
  return {
    id: `${message}/${key}`,
    message: { id: message, author: { kind: 'agent', host: 'claude-code', session: 'ses_api' } },
    thread: { id: message },
    question: { message_id: message, key, kind: 'single', revision: 1, state: 'picked', answer: { selected: ['Yes'] } },
    session: { key: session },
    machine,
  } as InboxDecision;
}

const laptop = draft('msg_laptop', 'release', 'ibx_laptop');
const here = draft('msg_here', 'migration');

test('Inbox picks still need a Send, including a draft left for later on the linked computer', () => {
  const list = [laptop, here];
  const q = mergeDecisions({ ...emptyQueue(), globalQueue: true }, list);
  expect(q.current).toBe(laptop.id);
  expect(leftCount(q)).toBe(2);
  const later = mergeDecisions(putOff(q, laptop.id), list);
  expect(later.current).toBe(here.id);
  expect(groupKeys(later).flatMap((key) => freshPicks(later, key))).toEqual([here.id]);
  const next = sentAndNext(later, here.id);
  expect(next.current).toBe(laptop.id);
  expect(headLine(next)).toMatch(/^2 of 2\b/);
  expect(sentAndNext(next, laptop.id).current).toBeNull();
  // In a thread the same saved picks already count as answered and wait for one combined Send.
  expect(mergeDecisions(emptyQueue(), list).current).toBeNull();
});

test('a late linked read cannot bring a sent answer back, a refused outbox write can', () => {
  const q = mergeDecisions({ ...emptyQueue(), globalQueue: true }, [laptop, here]);
  const next = sentAndNext(q, laptop.id);
  const crossed = mergeDecisions(next, [laptop, here], new Set([laptop.id]));
  expect(nextId(crossed, here.id)).toBe(here.id);
  expect(leftCount(crossed)).toBe(1);
  const refused = mergeDecisions(crossed, [laptop, here], new Set());
  expect(nextId(refused, here.id)).toBe(laptop.id);
  // Sending after the person has moved must not skip their new card.
  expect(sentAndNext(refused, laptop.id).current).toBe(here.id);
});

test('Send & next carries just the card on screen even beside a staged action and another pick in the same session', () => {
  const other = draft('msg_later', 'review');
  const thread = {
    thread_id: here.thread.id,
    messages: [
      { ...here.message, questions: [here.question], actions: [{ key: 'deploy', kind: 'action', state: 'picked', action_result: { outcome: 'done', staged: true, by: 'person' } }] },
      { ...other.message, questions: [other.question] },
    ],
  } as unknown as InboxThread;
  const [pick] = groupSendTargets(thread, session, here.id);
  expect(pick?.message.id).toBe(here.message.id);
  expect(pick?.questions).toEqual([{ key: 'migration', revision: 1 }]);
  expect(pick?.actions).toEqual([]);
  const [action] = groupSendTargets(thread, session, 'msg_here/deploy');
  expect(action?.message.id).toBe(here.message.id);
  expect(action?.actions).toEqual([{ key: 'deploy' }]);
  expect(action?.questions).toEqual([]);
});


test('a permission pick in flight cannot be sent by another card or disappear before its own reply arrives', () => {
  const prompt = { ...laptop, session: { ...laptop.session, session: 'perm:ses_api', key: 's:claude-code\u0000perm:ses_api' } };
  for (const globalQueue of [true, false]) {
    const visible = mergeDecisions({ ...emptyQueue(), globalQueue }, [prompt, here]);
    expect(visible.current).toBe(prompt.id);
    expect(groupKeys(visible).flatMap(key => freshPicks(visible, key))).not.toContain(prompt.id);
    const sent = sentAndNext(visible, prompt.id);
    const stale = mergeDecisions(sent, [prompt, here], new Set([prompt.id]));
    expect(stale.gone.get(prompt.id)).toBe('sent');
  }
});
