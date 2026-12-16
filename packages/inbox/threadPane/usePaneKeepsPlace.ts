/**
 * The thread keeps its reading place as the thread pane opens, closes or moves over it (threadPane/): beside it the
 * thread is 400 px narrower and its messages reflow, so a scrollTop number is not a place. As Thread does around a
 * file (threadPlace.ts), the place on screen is read in render, while the old layout is still committed, and put back
 * once the new one is laid out, then held while the layout settles. A file opening or closing is Thread's own.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { capturePlace, holdPlace, restorePlace, type ThreadPlace } from '../threadPlace';

export type PaneLayout = 'none' | 'side' | 'covers';

export function usePaneKeepsPlace(layout: PaneLayout, body: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>, off: boolean): void {
  const kept = useRef<{ committed: PaneLayout; read: PaneLayout | null; saved: ThreadPlace | null; stop: (() => void) | null }>({ committed: layout, read: null, saved: null, stop: null });
  // Read in render, not in an effect: by the time an effect runs the thread has already narrowed or widened.
  if (kept.current.committed !== layout && kept.current.read !== layout) {
    kept.current.read = layout;
    const el = body.current;
    kept.current.saved = !off && el ? capturePlace(el, null) : null;
  }
  useLayoutEffect(() => {
    const was = kept.current.committed;
    kept.current.committed = layout;
    kept.current.read = null;
    const el = body.current;
    const saved = kept.current.saved;
    if (was === layout || off || !el || !saved) return;
    kept.current.stop?.();
    kept.current.stop = restorePlace(el, saved) ? holdPlace(el, saved, undefined, undefined, root.current ?? el) : null;
  }, [layout, off, body, root]);
  useEffect(() => () => kept.current.stop?.(), []);
}
