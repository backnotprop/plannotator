/** Which messages the waiting line speaks for, and whose clock it shows (approval "inbox-send-all"). */
import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { DeliveryLine, RecipientConnection } from './deliveryLine';
import { waitTogether, waitingWith } from './waitingTogether';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 14, 12, minute)).toISOString();
const said = (id: string, extra: Record<string, unknown> = {}) => ({ id, author: { kind: 'person' }, body: id, ...extra }) as unknown as InboxMessageWire;
const connection = (waits: Record<string, number>) => ({ busy: true, send_now: true, auto_send_after_ms: 5 * 60_000, waits: Object.fromEntries(Object.entries(waits).map(([id, m]) => [id, { since: at(m), auto_since: at(m) }])) }) as unknown as RecipientConnection;

test('only what waits on the same session counts: not a delivered one, a 👍, or one the server holds no clock for', () => {
  const messages = [said('a'), said('done', { delivery: { state: 'delivered' } }), said('ack', { ack_of: 'x' }), said('elsewhere'), said('b')];
  expect(waitingWith(messages, messages[4]!, connection({ a: 0, done: 0, ack: 1, b: 2 })).map((m) => m.id)).toEqual(['a']);
});

test('the line counts from the oldest, and promises the oldest message\'s time', () => {
  const line = { state: 'queued', text: '', wait: { since: at(4), steerable: true, autoSendAt: at(9) } } as DeliveryLine;
  expect(waitTogether(line, [said('a')], connection({ a: 0, b: 4 }))?.wait).toMatchObject({ since: at(0), autoSendAt: at(5), count: 2 });
});
