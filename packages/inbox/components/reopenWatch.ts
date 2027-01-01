/** Drafts put back in their boxes, watched until each box shows (AttachmentPane.tsx `putBack`). */
import { useEffect, useRef, type MutableRefObject } from 'react';
import type { FileCommentDraft } from '../fileCommentDrafts';

/**
 * The drafts being put back. `look`: run each frame before they are checked, so a box opened for one is taken as the
 * pane's as it shows, focused or not (heldFileComment.ts: a touch screen opens it without focus).
 */
export type Reopening = MutableRefObject<{ draft: FileCommentDraft; seen: () => boolean }[]> & { look?: () => void };

/**
 * Drafts put back whose box has not been seen open yet (a comment the page or the code view is still placing, an
 * edit whose card has not drawn its box): a close or Back before then keeps them as they were. Looked at each frame for
 * a few seconds, and before each key, press or edit: a box cleared within a frame, or that came later, has shown too.
 */
export function useReopenWatch() {
  const reopening: Reopening = useRef<{ draft: FileCommentDraft; seen: () => boolean }[]>([]);
  const reopeningWatch = useRef<number | null>(null);
  const check = () => {
    if (reopening.current.length === 0) return;
    reopening.look?.();
    reopening.current = reopening.current.filter((entry) => !entry.seen());
  };
  useEffect(() => {
    const acts = ['keydown', 'pointerdown', 'click', 'beforeinput'] as const;
    for (const act of acts) window.addEventListener(act, check, true);
    return () => {
      for (const act of acts) window.removeEventListener(act, check, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** Track a draft put back until its box shows (or the pane forgets it), checking once a frame for a few seconds. */
  const trackReopen = (draft: FileCommentDraft, seen: () => boolean) => {
    reopening.current = [...reopening.current, { draft, seen }];
    if (reopeningWatch.current !== null) return;
    let frames = 0;
    const tick = () => {
      check();
      if (reopening.current.length === 0 || ++frames > 300) {
        reopeningWatch.current = null;
        return;
      }
      reopeningWatch.current = requestAnimationFrame(tick);
    };
    reopeningWatch.current = requestAnimationFrame(tick);
  };
  const stopReopenWatch = () => {
    if (reopeningWatch.current !== null) cancelAnimationFrame(reopeningWatch.current);
    reopeningWatch.current = null;
  };
  return { reopening, trackReopen, stopReopenWatch };
}
