/**
 * The thread just closed may settle before its look has landed (held.ts `settleLateLook`): Back within moments of
 * opening it, or a linked machine's thread whose seen row comes in a later frame. Then the settle placed it from its
 * unseen row (New), and the list holds it there, drawn read. This keeps that one close until a read brings its row
 * seen, and then moves it, with the settle's slide. Another settle replaces it; while a thread is open nothing moves.
 */
import { useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { settleLateLook, type OpenThread } from './held';

export function useLateLook(shown: () => InboxListSection[] | null, setShown: Dispatch<SetStateAction<InboxListSection[] | null>>, armSlide: () => void, threadOpen: () => boolean) {
  const closed = useRef<OpenThread | null>(null);
  const read = useCallback(
    (groups: InboxListSection[]) => {
      const pending = closed.current;
      const drawn = shown();
      if (!pending || !drawn || threadOpen()) return;
      const next = settleLateLook(drawn, groups, pending);
      if (next === undefined) return;
      closed.current = null;
      if (next === drawn) return;
      armSlide();
      setShown((current) => (current ? (settleLateLook(current, groups, pending) ?? current) : current));
    },
    [shown, setShown, armSlide, threadOpen],
  );
  /** A settle ran from `groups`; `thread`: the thread it closed, kept while its row there is still unseen. */
  const settled = useCallback((thread: OpenThread | null, groups: InboxListSection[]) => {
    closed.current = thread && settleLateLook([], groups, thread) === undefined ? thread : null;
  }, []);
  return useMemo(() => ({ settled, read }), [settled, read]);
}
