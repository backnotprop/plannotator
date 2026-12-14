/**
 * The person's messages that wait on the same agent as the thread's last one (approval "inbox-send-all", 2026-12-14):
 * they go in together, so one line speaks for all of them. Which ones wait, and since when, is the server's word
 * (`connection.waits`); this only picks this thread's own out of it.
 */
import { isInboxNote, type InboxMessageWire } from '@plannotator/core/inbox-types';
import type { DeliveryLine, RecipientConnection } from './deliveryLine';

/** The earlier messages of the thread that wait with `last`, oldest first. A note goes in on its own: nothing waits with it. */
export function waitingWith(messages: readonly InboxMessageWire[], last: InboxMessageWire, connection: RecipientConnection | null | undefined): InboxMessageWire[] {
  const waits = connection?.waits;
  const plain = (message: InboxMessageWire) => message.author.kind === 'person' && !message.delivery && !message.taken_back_at && !message.ack_of && !isInboxNote(message) && !!waits?.[message.id];
  return plain(last) ? messages.filter((message) => message.id !== last.id && plain(message)) : [];
}

/** `line` speaking for `also` too: how many wait, since the oldest, and when they go in by themselves (the oldest's clock). */
export function waitTogether(line: DeliveryLine | null, also: readonly InboxMessageWire[], connection: RecipientConnection | null | undefined): DeliveryLine | null {
  if (!line?.wait || also.length === 0) return line;
  const clocks = also.flatMap((message) => connection?.waits?.[message.id] ?? []);
  const after = connection?.auto_send_after_ms;
  const earliest = (times: string[]) => times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
  const { wait } = line;
  const autoSendAt = wait.autoSendAt && after ? earliest([wait.autoSendAt, ...clocks.flatMap((clock) => (clock.auto_since ? [new Date(Date.parse(clock.auto_since) + after).toISOString()] : []))]) : wait.autoSendAt;
  return { ...line, wait: { ...wait, since: earliest([wait.since, ...clocks.map((clock) => clock.since)]), autoSendAt, count: also.length + 1 } };
}
