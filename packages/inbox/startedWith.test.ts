/** A reply's started agents (`started_with`): Take back goes once one has the words, and one whose reply is gone is never out of sight. */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { takeBackOffered } from './takeBack';
import { threadWithStarts } from './thread/startedWith';

const message = (id: string, over: object = {}) => ({ id, thread_id: 'm1', reply_to: 'm1', author: { kind: 'person' }, body: 'Go.', created_at: '2026-12-28T10:00:00.000Z', ...over }) as unknown as InboxMessageWire;
const child = (over: object = {}) => message('m3', { started_with: { reply: 'm2', label: 'New Codex' }, to: { host: 'codex', session: 's1' }, launch: { id: 'l1', agent: 'codex' }, ...over });
const drawn = (...messages: InboxMessageWire[]) => threadWithStarts({ thread_id: 'm1', messages: [message('m1', { author: { kind: 'agent', host: 'pi' } }), ...messages] } as unknown as InboxThread).thread.messages;
const offered = (over?: object) => takeBackOffered(drawn(message('m2'), child(over)).find((m) => m.id === 'm2')!, false);

test('Take back is offered while no started agent has the words, and not once one has them', () => {
  expect(offered()).toBe(true);
  expect(offered({ delivery: { state: 'delivered', host: 'codex', session: 's1', at: '2026-12-28T10:01:00.000Z' } })).toBe(false);
  expect(offered({ read_by_agent: { session: 's1', at: '2026-12-28T10:01:00.000Z' } })).toBe(false);
  expect(offered({ launch: { id: 'l1', agent: 'codex', t3: {} } })).toBe(false);
});

test('a started agent whose reply is not in the thread is drawn as a message of its own', () => {
  expect(drawn(child()).map((m) => m.id)).toEqual(['m1', 'm3']);
  expect(drawn(message('m2'), child()).map((m) => m.id)).toEqual(['m1', 'm2']);
});
