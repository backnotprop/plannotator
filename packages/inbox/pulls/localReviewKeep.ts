/**
 * The review page's side of the person's kept comments (LocalReview.tsx; the Inbox's list: localReviewComments.ts) for
 * one piece of work. Every change the person makes (a comment written, edited, deleted; the ones that went with a
 * review) is a change to the list, not a whole list: it is made on the Inbox's list as last read, written with that
 * list's revision, one write at a time.
 *
 *  - Another window wrote since (an edit, or a Send that cleared them): the write is refused, the list is read again
 *    and the change made on that, so this window never writes back comments that already went or changed.
 *  - A write that fails (offline, the Inbox restarted under the page, past the caps, the disk): the change stays on
 *    screen, not kept (`pending`); the next change, the page coming back, or the stale page notice's Reload tries it
 *    again. The page says it was not saved.
 *  - The first read failed: nothing is written until a read succeeds, so the kept list is never written over by one
 *    that only holds the new comment.
 */
import type { CodeAnnotation } from '@plannotator/ui/types';
import { InboxApiError } from '../apiError';
import { keepLocalReviewComments, readLocalReviewComments, type LocalReviewKept, type LocalReviewWork } from './localReviewComments';

/** One change to the list. Made again on a newer list, so it must say what it does, not what the list was. */
export type LocalCommentsChange = (list: readonly CodeAnnotation[]) => CodeAnnotation[];

/** A comment written or edited: in its place when the list has it, else at the end. */
export const putComment =
  (comment: CodeAnnotation): LocalCommentsChange =>
  (list) =>
    list.some((c) => c.id === comment.id) ? list.map((c) => (c.id === comment.id ? comment : c)) : [...list, comment];

/** Comments deleted, or gone with a review. */
export const dropComments = (ids: Iterable<string>): LocalCommentsChange => {
  const gone = new Set(ids);
  return (list) => list.filter((c) => !gone.has(c.id));
};

/** The comments the page placed on its diff (marked outdated, re-stamped): only those still in the list. */
export const placedComments = (placed: readonly CodeAnnotation[]): LocalCommentsChange => {
  const byId = new Map(placed.map((c) => [c.id, c]));
  return (list) => list.map((c) => byId.get(c.id) ?? c);
};

export interface LocalReviewIo {
  read: (work: LocalReviewWork, signal?: AbortSignal) => Promise<LocalReviewKept>;
  keep: (work: LocalReviewWork, comments: readonly CodeAnnotation[], rev: number) => Promise<{ rev: number }>;
}

const INBOX_IO: LocalReviewIo = { read: readLocalReviewComments, keep: keepLocalReviewComments };

export function createLocalReviewKeeper(work: LocalReviewWork, io: LocalReviewIo = INBOX_IO) {
  // The Inbox's list as last read or written (null: never read), and the changes made since that it does not hold yet.
  let kept: LocalReviewKept | null = null;
  let pending: LocalCommentsChange[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  const view = () => pending.reduce<CodeAnnotation[]>((list, change) => change(list), kept ? [...kept.comments] : []);
  const one = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };
  const read = async (signal?: AbortSignal) => {
    kept = await io.read(work, signal);
  };
  const flush = async (): Promise<CodeAnnotation[]> => {
    if (pending.length === 0) return view();
    if (!kept) await read();
    for (let tries = 0; ; tries += 1) {
      const made = pending.length;
      const next = view();
      try {
        const { rev } = await io.keep(work, next, kept!.rev);
        kept = { comments: next, rev };
        pending = pending.slice(made);
        return view();
      } catch (cause) {
        if (tries > 0 || !(cause instanceof InboxApiError) || cause.code !== 'local_review_stale') throw cause;
        await read();
      }
    }
  };
  return {
    /** The list as the page shows it: the Inbox's, with the changes not kept yet. */
    view,
    /** Changes the Inbox does not hold yet. */
    pending: () => pending.length > 0,
    /** The first read. Failed: the page starts with nothing, and the first write reads first. */
    read: (signal?: AbortSignal) => one(() => read(signal).then(view)),
    /** A change, shown at once (`view`), then kept; answers the list once kept, or the write's failure (it stays pending). */
    change: (change: LocalCommentsChange) => {
      pending = [...pending, change];
      return one(flush);
    },
    /** The list read again (another window may have changed it) and anything pending tried again; a failed read keeps the list as it was. */
    refresh: () =>
      one(async () => {
        await read().catch(() => {});
        return flush();
      }),
    /** Anything pending tried again (the stale page notice's Reload): true once nothing is pending. */
    flush: () => one(flush).then(() => pending.length === 0, () => false),
  };
}

export type LocalReviewKeeper = ReturnType<typeof createLocalReviewKeeper>;

/** What the page says when a change was not kept: the Inbox's refusal in its words, else the product's own line. */
export function notKeptWords(cause: unknown, removed: boolean): string {
  const fallback = removed ? 'The comment was not removed.' : 'The comment was not saved.';
  return cause instanceof InboxApiError && cause.code !== 'local_review_stale' && cause.message ? cause.message : fallback;
}
