import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import type { SendDrawn } from '../data/actions/sendDraw';

/** The first Send owns the server draft until its finally block. Subsequent presses
 * own independent snapshots. Their jobs outlive the pane, one line per thread. */
const tails = new Map<string, Promise<void>>();

export function queueReply(thread: string, post: () => Promise<void>) {
  const tail = (tails.get(thread) ?? Promise.resolve()).then(post, post);
  tails.set(thread, tail);
  const clear = () => { if (tails.get(thread) === tail) tails.delete(thread); };
  void tail.then(clear, clear);
  return tail;
}

/** What else goes with each Send that leaves a thread's own box (the coordinator's chat: its cards' picks, CoordinatorScreen.tsx). */
const alsoSends = new Map<string, () => void>();
export function sendAlongWith(thread: string, run: () => void): () => void {
  alsoSends.set(thread, run);
  return () => { if (alsoSends.get(thread) === run) alsoSends.delete(thread); };
}

export function beginReply(thread: string, finish: () => void) {
  alsoSends.get(thread)?.();
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  void queueReply(thread, () => first);
  // A linked computer has accepted this write (or our outbox has it in order).
  // The next write need not wait for a round trip to read the thread and files.
  return { written: release, finish: () => { try { finish(); } finally { release(); } } };
}

/** Only picks made for this press. A card can still be saving behind its predecessor.
 * The server checks its revision and only accepts an unchanged answer. */
export function withPicks(thread: InboxThread, picks: ReadonlyMap<string, QuestionAnswer | null>, ids: Set<string>): InboxThread {
  return { ...thread, messages: thread.messages.map(m => {
    if (!m.questions?.length && !m.actions?.length) return m;
    return { ...m, actions: [], questions: m.questions?.flatMap(q => {
      const id = m.id + '/' + q.key;
      if (!ids.has(id)) return [];
      return [{ ...q, state: 'picked' as const, answer: picks.get(id) ?? q.answer }];
    }) };
  }) };
}

export function carriedBy(sends: readonly SendDrawn[]) {
  const files = new Set<string>();
  const picks = new Set<string>();
  for (const send of sends) {
    for (const file of send.message.attachments ?? []) files.add(file.id);
    for (const group of send.answers) for (const answer of group.answers) picks.add(group.messageId + '/' + answer.key);
  }
  return { files, picks };
}

/** Keep a failed reply in its place when later replies reach the saved thread. */
export function replyFeed(messages: InboxMessageWire[], sends: SendDrawn[]) {
  const feed = messages.slice();
  for (const send of sends) {
    const before = send.before && feed.findIndex(m => m.id === send.before);
    if (typeof before === 'number' && before >= 0) feed.splice(before, 0, send.message);
    else feed.push(send.message);
  }
  return feed;
}

/**
 * The send at the feed's end: whether it is queued, and whether it is on its way (not failed). The reply above one on
 * its way takes its "Delivered to" line from the press: coming as the send lands, that line would push it down.
 */
export function tailSend(feed: readonly InboxMessageWire[], sends: readonly SendDrawn[]): { queuedTail: boolean; sendTail: boolean } {
  const send = sends.find((one) => !one.failed && one.message === feed.at(-1));
  return { queuedTail: !!send?.queued, sendTail: !!send };
}
