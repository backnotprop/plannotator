import { useEffect } from 'react';

const FIRST_MS = 2_000;
const MOST_MS = 60_000;
/** About two minutes in all: a folder whose dialog nobody answers, or a computer that is away, may never say. */
const TRIES = 6;

/**
 * A thread shown before the Inbox knows every repo its links go to (`repos_pending`: a folder that has not answered) is
 * read again until it does, `TRIES` times at most. No record says when, and a linked computer's thread has no other news of it.
 */
export function useReposPending(threadId: string | null, pending: boolean, read: (threadId: string) => unknown): void {
  useEffect(() => {
    if (!threadId || !pending) return;
    let wait = FIRST_MS;
    let left = TRIES;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        void read(threadId);
        wait = Math.min(wait * 2, MOST_MS);
        if (--left > 0) next();
      }, wait);
    };
    next();
    return () => clearTimeout(timer);
  }, [threadId, pending, read]);
}
