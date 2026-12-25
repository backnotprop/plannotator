import { inboxSearchMatchesAll, inboxSearchPhrasesHold, parseInboxSearchQuery, type InboxSearchAnswer } from '@plannotator/core/inbox-search';
import { inboxUrl, isContested, machineOf } from '../inboxUrl';

export interface Found {
  q: string;
  /** What to mark, a phrase as one entry. */
  terms: readonly string[];
  /** The messages that match, oldest first. */
  ids: readonly string[];
}

type Said = { id: string; body: string };

const INDEXING_MS = 250;
const SLICE_MS = 6;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The messages already in the window, in slices so a key pressed meanwhile is never held up. */
export async function findLoaded(q: string, messages: readonly Said[], signal: AbortSignal): Promise<Found> {
  const { terms, marks, exact } = parseInboxSearchQuery(q);
  const ids: string[] = [];
  let until = performance.now() + SLICE_MS;
  for (const { id, body } of messages) {
    if (inboxSearchMatchesAll(body, terms) && inboxSearchPhrasesHold([body], exact)) ids.push(id);
    if (performance.now() < until) continue;
    await pause(0);
    signal.throwIfAborted();
    until = performance.now() + SLICE_MS;
  }
  return { q, terms: marks, ids };
}

/**
 * The whole thread, asked of the Inbox that owns it. An older one ignores `thread` and answers for everything it has, and
 * a computer that is away answers nothing: then what is loaded is searched here.
 */
export async function findInThread(threadId: string, q: string, loaded: () => readonly Said[], signal: AbortSignal): Promise<Found> {
  const url = inboxUrl('/search', new URLSearchParams({ thread: threadId, q, limit: '1' }).toString(), machineOf(threadId));
  while (!isContested(threadId)) {
    const answer = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal })
      .then((reply) => (reply.ok ? (reply.json() as Promise<InboxSearchAnswer>) : null))
      .catch(() => null);
    signal.throwIfAborted();
    if (answer?.thread !== threadId) break;
    if (answer.hits) return { q, terms: answer.terms, ids: answer.hits };
    if (!answer.indexing) break;
    await pause(INDEXING_MS);
    signal.throwIfAborted();
  }
  return findLoaded(q, loaded(), signal);
}
