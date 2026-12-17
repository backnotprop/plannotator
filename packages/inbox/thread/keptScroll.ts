import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * The thread's scroll, kept while something takes the messages' place (the Artifacts view, the thread's board, the
 * questions view): the body is `display:none` meanwhile, and WebKit forgets a hidden scroller's `scrollTop`. It goes
 * back as the messages come back, before the paint, so the thread is where it was left. Going from one view to the
 * other keeps it too. Kept for one thread (`threadId`): the pane is not remounted per thread, and a scroll kept in
 * one thread is never put on another (a view left on in thread A, then thread B, opens B where B opens).
 */
export function useKeptScroll(bodyRef: RefObject<HTMLElement | null>, away: boolean, threadId = '') {
  const kept = useRef({ threadId, top: 0 });
  const was = useRef(away);
  // Going away: the scroll as it stands, read before this render's commit hides the body. Its scroll events alone
  // can be a frame late: a scroll set just before the switch (the end followed, a jump) would come back as the one
  // before it, the end say. Read only from a body that shows.
  if (away && !was.current && bodyRef.current && bodyRef.current.clientHeight > 0 && kept.current.threadId === threadId) kept.current.top = bodyRef.current.scrollTop;
  useLayoutEffect(() => {
    if (was.current === away) return;
    was.current = away;
    if (!away && bodyRef.current && kept.current.threadId === threadId) bodyRef.current.scrollTop = kept.current.top;
  }, [bodyRef, away, threadId]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || away) return;
    // What the body shows now is this thread's: kept for it from the start, scrolled or not.
    kept.current = { threadId, top: body.scrollTop };
    // A hidden body reads 0: never kept.
    const keep = () => {
      if (body.clientHeight > 0) kept.current = { threadId, top: body.scrollTop };
    };
    body.addEventListener('scroll', keep, { passive: true });
    return () => body.removeEventListener('scroll', keep);
  }, [bodyRef, away, threadId]);
}
