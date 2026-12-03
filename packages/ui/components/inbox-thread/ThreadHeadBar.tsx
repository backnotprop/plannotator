/**
 * The bar a long comment box's head stays in reach in while the person reads the box (R56, the owner, 2026-11-13):
 * one bar per document, pinned under what its scroller already pins at its top (`--ib-pinned-top`, the screens'
 * actions and toolstrip, the Inbox file's tools), at the boxes' outer width, over the text, with no room of its own.
 * It shows the head of the innermost box whose top went above the bar's line while its end is still below it: that
 * box draws its head there itself (`SentThreads`), its passage, marks and buttons on one line, so they act on its
 * thread. Leaving a sub-thread gives the bar back to its thread's head; the outermost box's end going by empties it.
 *
 * `ThreadHeadScope` holds the bar's state for the boxes drawn under it (ui `Viewer` around its document, the Inbox
 * around the boxes it draws after one); `ThreadHeadLane` is the bar, placed before those boxes in the element they
 * scroll in, its line the lane's sticky top.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

interface ThreadHead {
  /** The comment whose box's head the bar shows, or none. */
  pinned: string | null;
  /** The element that head is drawn into. */
  bar: HTMLElement | null;
  /** Follow a box's head (its comment's id) while it is drawn unfolded; returns what stops it. */
  track: (head: HTMLElement, id: string) => () => void;
  setLane: (lane: HTMLDivElement | null) => void;
  setBar: (bar: HTMLDivElement | null) => void;
}

const ThreadHeadContext = createContext<ThreadHead | null>(null);

/** The bar of the scope a box is drawn in (none outside one). */
export const useThreadHead = () => useContext(ThreadHeadContext);

export function ThreadHeadScope({ children }: { children: ReactNode }) {
  const [lane, setLane] = useState<HTMLDivElement | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [heads] = useState(() => new Map<HTMLElement, string>());
  const changed = useRef(() => {});
  const track = useCallback(
    (head: HTMLElement, id: string) => {
      heads.set(head, id);
      changed.current();
      return () => {
        heads.delete(head);
        changed.current();
      };
    },
    [heads],
  );
  useEffect(() => {
    if (!lane || !bar) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const line = lane.getBoundingClientRect();
      let inner: string | null = null;
      let innerHeight = Infinity;
      let outer: DOMRect | null = null;
      for (const [head, id] of heads) {
        const box = head.parentElement?.getBoundingClientRect();
        // Its top went above the line and its end is still more than its head below it. The boxes that do hold one
        // another: the smallest is the innermost, the largest gives the bar its width.
        if (!box || box.top >= line.top || box.bottom <= line.top + head.offsetHeight) continue;
        if (box.height < innerHeight) {
          inner = id;
          innerHeight = box.height;
        }
        if (!outer || box.height > outer.height) outer = box;
      }
      if (outer) {
        bar.style.left = `${outer.left - line.left}px`;
        bar.style.width = `${outer.width}px`;
      }
      setPinned(inner);
    };
    const update = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const onScroll = () => {
      if (heads.size > 0) update();
    };
    changed.current = update;
    update();
    // Any scroller's scroll (capture: the event does not bubble), a resize, and the boxes' own growing or folding.
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    const observer = typeof ResizeObserver === 'undefined' || !lane.parentElement ? null : new ResizeObserver(onScroll);
    if (lane.parentElement) observer?.observe(lane.parentElement);
    return () => {
      changed.current = () => {};
      cancelAnimationFrame(frame);
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
      observer?.disconnect();
    };
  }, [lane, bar, heads]);
  const value = useMemo(() => ({ pinned, bar, track, setLane, setBar }), [pinned, bar, track]);
  return <ThreadHeadContext.Provider value={value}>{children}</ThreadHeadContext.Provider>;
}

export function ThreadHeadLane() {
  const scope = useThreadHead();
  if (!scope) return null;
  return (
    <div ref={scope.setLane} className="ib-sentb-pin" data-print-hide="">
      <div ref={scope.setBar} className="ib-sentb-pinbar" hidden={scope.pinned === null} />
    </div>
  );
}
