/**
 * The messages that carry a reply's words to the new agents it started (`started_with`): the thread is drawn without
 * them, each a line under its reply (components/StartedLines.tsx), and an agent's answer to one answers the reply.
 */
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';

export interface ThreadWithStarts {
  thread: InboxThread;
  starts: ReadonlyMap<string, readonly InboxMessageWire[]>;
}

const NONE: ReadonlyMap<string, readonly InboxMessageWire[]> = new Map();
const split = new WeakMap<InboxThread, ThreadWithStarts>();

export function threadWithStarts(thread: InboxThread): ThreadWithStarts {
  if (!thread.messages.some((m) => m.started_with)) return { thread, starts: NONE };
  const known = split.get(thread);
  if (known) return known;
  const starts = new Map<string, InboxMessageWire[]>();
  const replyOf = new Map<string, string>();
  for (const message of thread.messages) {
    if (!message.started_with) continue;
    if (message.started_with.own) {
      starts.set(message.id, [message]);
      continue;
    }
    replyOf.set(message.id, message.started_with.reply);
    starts.set(message.started_with.reply, [...(starts.get(message.started_with.reply) ?? []), message]);
  }
  const messages = thread.messages
    .filter((m) => !m.started_with || m.started_with.own)
    .map((m) => (m.reply_to && replyOf.has(m.reply_to) ? { ...m, reply_to: replyOf.get(m.reply_to)! } : m))
    .map((m) => (starts.has(m.id) && !m.started_with ? { ...m, started: starts.get(m.id)!.map((s) => ({ label: s.started_with!.label, host: s.to?.host ?? null, session: s.to?.session ?? '' })) } : m));
  const next = { thread: { ...thread, messages }, starts };
  split.set(thread, next);
  return next;
}
