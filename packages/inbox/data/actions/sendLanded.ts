import { isPersonAuthor } from '@plannotator/core/inbox-types';
import { InboxApiError, inboxApi } from '../../api';
import { InboxWriteTimeout } from '../../apiWrite';
import { dropKept, forgetWords, keptLateGone } from '../../replyWordsKept';
import type { SentContents } from '../../sendTargets';
import { unconfirmed, type UnconfirmedSend } from './unconfirmedSends';
export { unconfirmed, type UnconfirmedSend };

/** The Send was given up with nothing arriving: it may still land (see `UnconfirmedSend.late`). */
export const gaveUp = (cause: unknown): boolean => cause instanceof InboxWriteTimeout;

/** The record of a Send not confirmed: its words' key and what it carried (the picks a reply carries are the questions it names). */
export function unconfirmedSend(
  key: string,
  words: string,
  uploads: string[],
  requests: readonly { messageId: string; input: { annotation_ids?: string[]; questions?: readonly { key: string }[]; clear_draft?: string } }[],
  late?: UnconfirmedSend['late'],
): UnconfirmedSend {
  const draft = requests.find((r) => r.input.clear_draft)?.input.clear_draft;
  return {
    key,
    words,
    uploads,
    comments: requests.flatMap((r) => r.input.annotation_ids ?? []),
    picks: requests.flatMap((r) => (r.input.questions ?? []).map((q) => `${r.messageId}/${q.key}`)),
    at: Date.now(),
    ...(draft ? { draft } : {}),
    ...(late ? { late } : {}),
  };
}
export const UNCONFIRMED_MS = 10 * 60_000;
/** A Send given up is looked for after a reload for this long: past it, Send again is an ordinary Send. */
export const LATE_KEPT_MS = 24 * 60 * 60_000;

/** A record the browser kept, read back; null when it is not one (another version's, or damaged). */
function sendOf(kept: unknown): UnconfirmedSend | null {
  const k = kept as Partial<Record<keyof UnconfirmedSend, unknown>> & { late?: { keys?: unknown; contents?: unknown } };
  const strings = (list: unknown) => Array.isArray(list) && list.every((item) => typeof item === 'string');
  const pairs = (list: unknown) => list === null || (Array.isArray(list) && list.every((pair) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string'));
  if (typeof k.key !== 'string' || typeof k.words !== 'string' || typeof k.at !== 'number' || !strings(k.uploads) || !strings(k.comments) || !strings(k.picks)) return null;
  if (!k.late || !pairs(k.late.keys) || !pairs(k.late.contents)) return null;
  const keys = k.late.keys as [string, string][] | null;
  const contents = k.late.contents as [string, SentContents][] | null;
  return { ...(k as UnconfirmedSend), late: { keys: keys && new Map(keys), contents: contents && new Map(contents) } };
}

/**
 * The thread opens: `apply` gets the keys of a Send given up there (its `late`), or null. With none in this page, one a
 * page now gone kept (a reload, a tab the browser ended) comes back, under a day old: it is the record again, and
 * `restored()` says so (the thread, drawn before it came back, is looked at for its reply again). `apply` gets its
 * keys while `still()` (the same thread open, no Send started); else the next Send of that thread takes them.
 */
export function lateKeysOf(threadId: string, still: () => boolean, apply: (late: UnconfirmedSend['late'] | null) => void, restored: () => void = () => {}): void {
  const here = unconfirmed.get(threadId);
  apply(here?.late ?? null);
  if (here) return;
  void keptLateGone(threadId).then((found) => {
    const send = found ? sendOf(found.send) : null;
    if (!found) return;
    dropKept(found.key);
    if (!send || Date.now() - send.at > LATE_KEPT_MS || unconfirmed.has(threadId)) return;
    unconfirmed.set(threadId, send);
    if (still()) apply(send.late ?? null);
    restored();
  });
}

/** The thread's record when the thread as drawn holds its reply (it went), else null. */
export function landedRecord(thread: { thread_id: string; messages: readonly { author: { kind: string }; idempotency_key?: string | null }[] }): UnconfirmedSend | null {
  const earlier = unconfirmed.get(thread.thread_id);
  return earlier && thread.messages.some((m) => isPersonAuthor(m.author) && m.idempotency_key === earlier.key) ? earlier : null;
}

/** The thread is left: its record goes, unless it was given up with no answer (`late`: it may still land). */
export function forgetUnlessLate(threadId: string): void {
  if (!unconfirmed.get(threadId)?.late) unconfirmed.delete(threadId);
}

/** The words of a Send given up leave the browser (its draft was discarded); the page's record stays, to say if it went. */
export const forgetLateCopy = (threadId: string): void => forgetWords(threadId, ':late');

export const REPLY_LANDED_MS = 10_000;

export async function replyLanded(threadId: string, key: string, timeoutMs = REPLY_LANDED_MS): Promise<'yes' | 'no' | 'unknown' | 'gone'> {
  try {
    const read = await inboxApi.thread(threadId, timeoutMs);
    return read.thread.messages.some((m) => isPersonAuthor(m.author) && m.idempotency_key === key) ? 'yes' : 'no';
  } catch (cause) {
    return cause instanceof InboxApiError && cause.status === 404 ? 'gone' : 'unknown';
  }
}

export const sendErrors = new Map<string, string>();
