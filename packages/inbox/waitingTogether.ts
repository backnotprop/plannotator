/**
 * The person's messages that wait on the same agent as the thread's last one (approval "inbox-send-all", 2026-12-14):
 * they go in together, so one line speaks for all of them. Which ones wait, and since when, is the server's word
 * (`connection.waits`); this only picks this thread's own out of it.
 */
import { useLayoutEffect, useRef } from 'react';
import { isInboxNote, type InboxMessageWire, type InboxThread, isPersonAuthor } from '@plannotator/core/inbox-types';
import type { DeliveryLine, RecipientConnection } from './deliveryLine';
import { lastNonNote } from './folding';

/**
 * The earlier messages of the thread that wait with `last`, oldest first. One that goes in on its own (a note, a 👍, a
 * Re-ask, a hand-off, a `/` command) waits with nothing, and what was written before it goes in before it, as another turn.
 */
export function waitingWith(messages: readonly InboxMessageWire[], last: InboxMessageWire, connection: RecipientConnection | null | undefined): InboxMessageWire[] {
  const waits = connection?.waits;
  const waiting = messages.filter((message) => isPersonAuthor(message.author) && !message.delivery && !message.taken_back_at && !!waits?.[message.id]);
  const alone = (message: InboxMessageWire) => isInboxNote(message) || !!message.reask?.length || !!message.command || (!!message.handoff && !message.handoff.undone_at);
  const at = waiting.findIndex((message) => message.id === last.id);
  if (at < 0 || alone(last)) return [];
  return waiting.slice(waiting.slice(0, at).map(alone).lastIndexOf(true) + 1, at);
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

/**
 * The newest message was taken back: the one before it is the last now, and the last carries the delivery line with
 * what waits and its buttons (approval "inbox-send-all"), so it opens.
 */
export function useOpenNewLast(thread: InboxThread, open: (id: string) => void): void {
  const shown = useRef<{ threadId: string; id: string } | null>(null);
  useLayoutEffect(() => {
    const id = (lastNonNote(thread.messages) ?? thread.messages[0]!).id;
    const before = shown.current;
    shown.current = { threadId: thread.thread_id, id };
    if (before && before.threadId === thread.thread_id && before.id !== id && !thread.messages.some((m) => m.id === before.id)) open(id);
  }, [thread, open]);
}
