/**
 * Replies pressed while an earlier one of the thread is still on its way: they go in the order written, one at a time,
 * each with its own words, quote and files. Around Send, never inside it: the next one starts only once the one before
 * has gone, through the whole of Send (who gets it, an agent that ended, a question replaced). One that does not go, or
 * waits for the person's choice, holds every later one: none passes it, and none goes to another agent for it.
 *
 * One page's, by thread, so it outlives the thread's pane. A reply is in exactly one place: waiting here, or handed to
 * Send (`start`), which from then on keeps it (its draft, its idempotency key).
 */
import type { InboxUpload } from '@plannotator/core/inbox-types';

export interface QueuedReply {
  /** Its row in the thread and its idempotency key: the same from the press until it has landed. */
  key: string;
  words: string;
  quote: { of: string; words?: string } | null;
  uploads: readonly InboxUpload[];
}
export interface ReplyQueue {
  /** Not handed to Send yet, oldest first. */
  waiting: readonly QueuedReply[];
  /** Handed to Send, not ended. */
  going: QueuedReply | null;
  /** The one before did not go: nothing starts until the person has sent it or thrown it away. */
  held: boolean;
}

const EMPTY: ReplyQueue = Object.freeze({ waiting: [], going: null, held: false });
const queues = new Map<string, ReplyQueue>();
const listeners = new Set<() => void>();

function put(threadId: string, next: ReplyQueue): void {
  // Never kept empty: a window can visit a thousand threads.
  if (next.waiting.length === 0 && !next.going) queues.delete(threadId);
  else queues.set(threadId, next);
  for (const notify of [...listeners]) notify();
}

export const replyQueueOf = (threadId: string): ReplyQueue => queues.get(threadId) ?? EMPTY;
export function onReplyQueueChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Send pressed while another is out: at the end of the line. A second press of the same reply adds nothing. */
export function queueReply(threadId: string, reply: QueuedReply): void {
  const queue = replyQueueOf(threadId);
  if (queue.going?.key === reply.key || queue.waiting.some((waiting) => waiting.key === reply.key)) return;
  put(threadId, { ...queue, waiting: [...queue.waiting, reply] });
}

/** The next reply to hand to Send; null while one is going, the line is held, or none waits. */
export function startNextReply(threadId: string): QueuedReply | null {
  const queue = replyQueueOf(threadId);
  const next = queue.waiting[0];
  if (!next || queue.going || queue.held) return null;
  put(threadId, { ...queue, going: next, waiting: queue.waiting.slice(1) });
  return next;
}

/** A Send of the thread ended, the queue's or one pressed in the box: it went (the line moves on), or not (it holds). */
export function replySendEnded(threadId: string, went: boolean): void {
  const queue = replyQueueOf(threadId);
  if (queue === EMPTY) return;
  put(threadId, { ...queue, going: null, held: !went });
}

/** The person takes a waiting reply out of the line (to edit it, or to throw it away): the others keep their order. */
export function takeOutReply(threadId: string, key: string): QueuedReply | null {
  const queue = replyQueueOf(threadId);
  const reply = queue.waiting.find((waiting) => waiting.key === key) ?? null;
  if (reply) put(threadId, { ...queue, waiting: queue.waiting.filter((waiting) => waiting !== reply) });
  return reply;
}

/** The reply that held the line was thrown away: the next may go. */
export function releaseReplyQueue(threadId: string): void {
  const queue = replyQueueOf(threadId);
  if (queue.held) put(threadId, { ...queue, held: false });
}

/** Tests: the next case starts with none. */
export const clearReplyQueuesForTests = (): void => queues.clear();
