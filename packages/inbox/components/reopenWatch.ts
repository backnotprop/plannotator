/** Drafts put back in their boxes, watched until each box shows (AttachmentPane.tsx `putBack`). */
import { useRef } from 'react';
import type { FileCommentDraft } from '../fileCommentDrafts';

/**
 * Drafts put back whose box has not been seen open yet (a comment the page or the code view is still placing, an
 * edit whose card has not drawn its box): a close or Back before then keeps them as they were.
 */
export function useReopenWatch() {
  const reopening = useRef<{ draft: FileCommentDraft; seen: () => boolean }[]>([]);
  const reopeningWatch = useRef<number | null>(null);
  /** Track a draft put back until its box shows (or the pane forgets it), checking once a frame for a few seconds. */
  const trackReopen = (draft: FileCommentDraft, seen: () => boolean) => {
    reopening.current = [...reopening.current, { draft, seen }];
    if (reopeningWatch.current !== null) return;
    let frames = 0;
    const tick = () => {
      reopening.current = reopening.current.filter((entry) => !entry.seen());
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
