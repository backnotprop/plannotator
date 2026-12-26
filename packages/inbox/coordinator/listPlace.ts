/**
 * The reader's place in a list that scrolls (`.ib-co-scroll`), in Safari's engine: rows that come, leave or grow above
 * the view move nothing in it. Safari says its own scroll anchoring does this, but lets the rows jump by a row
 * (2026-12-15, and 27.2 on 2026-12-26), so there the panel holds the place for as long as it is mounted, with Safari's
 * off: the two would move the view twice. Everywhere else the browser does it, and this does nothing.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Safari's engine, which every browser on an iPhone has too; or no scroll anchoring at all. */
const holdsItself = () => navigator.vendor?.startsWith('Apple') || (typeof CSS !== 'undefined' && !CSS.supports?.('overflow-anchor', 'auto'));
/** Scroll events closer together than this are one scroll, still going; a jump is a single one, and over. */
const SCROLLING_MS = 100;
const MARKS = 'h2, h3, li, .ib-co-btn';

interface Keeper { hold(): void; stop(): void }
const keepers = new WeakMap<Element, Keeper>();

function keep(scroller: HTMLElement): Keeper {
  /** The rows and headings, top to bottom: read again when they may have changed, never for a scroll. */
  let marks: HTMLElement[] = [];
  /** Those at the view's top, and where each sat in the scrolled content. */
  let top: { el: Element; at: number }[] = [];
  /** The last scroll that was not `hold`'s own, whether it went on from one before it, and where `hold`'s own went. */
  let scrolled = -Infinity, going = false, held = -1;
  const settle = () => {
    // Hidden (another tab of the panel shows): nothing to measure.
    if (!scroller.clientHeight) return;
    const viewTop = scroller.getBoundingClientRect().top;
    // Three vote, so a row that left or changed its place in the list does not take the view along. The first where it
    // was: nothing above it changed, and what grew under it (its own drop-down) is not followed.
    const moves = top.filter(({ el }) => el.isConnected).map(({ el, at }) => el.getBoundingClientRect().top - viewTop + scroller.scrollTop - at);
    const still = top[0]?.el.isConnected && Math.abs(moves[0]!) < 1;
    moves.sort((a, b) => a - b);
    const moved = still ? 0 : moves.length === 2 ? moves.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : (moves[moves.length >> 1] ?? 0);
    // Never during a scroll: setting `scrollTop` stops a smooth one where it is.
    if (Math.abs(moved) >= 1 && !(going && performance.now() - scrolled < SCROLLING_MS)) {
      scroller.scrollTop += moved;
      held = scroller.scrollTop;
    }
    top = [];
    if (scroller.scrollTop <= 0) return;
    let low = 0, high = marks.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (marks[mid]!.getBoundingClientRect().bottom <= viewTop) low = mid + 1;
      else high = mid;
    }
    top = marks.slice(low, low + 3).map((el) => ({ el, at: el.getBoundingClientRect().top - viewTop + scroller.scrollTop }));
  };
  const hold = () => {
    marks = [...scroller.querySelectorAll<HTMLElement>(MARKS)].filter((el) => el.getBoundingClientRect().height > 0 && !el.classList.contains('ib-co-gap') && !el.parentElement!.closest('li'));
    settle();
  };
  const onScroll = () => {
    if (scroller.scrollTop !== held) {
      const now = performance.now();
      going = now - scrolled < SCROLLING_MS;
      scrolled = now;
    }
    held = -1;
    settle();
  };
  // Capture: before a long list's own listener, which draws rows and holds again.
  scroller.addEventListener('scroll', onScroll, { capture: true, passive: true });
  scroller.style.setProperty('overflow-anchor', 'none');
  hold();
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(hold) : null;
  observer?.observe(scroller);
  if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
  const keeper = { hold, stop: () => {
    scroller.removeEventListener('scroll', onScroll, { capture: true });
    scroller.style.removeProperty('overflow-anchor');
    observer?.disconnect();
    keepers.delete(scroller);
  } };
  keepers.set(scroller, keeper);
  return keeper;
}

/** For a list that draws again by itself (VisibleRows.tsx): in its commit, before the frame is drawn. Not for a scroll, which the keeper hears itself. */
export const holdListPlace = (scroller: Element) => keepers.get(scroller)?.hold();

/** For the panel whose `.ib-co-scroll` this is. */
export function useListPlace(scroller: RefObject<HTMLElement | null>) {
  const keeper = useRef<Keeper | null>(null);
  useLayoutEffect(() => {
    if (!scroller.current || !holdsItself()) return;
    keeper.current = keep(scroller.current);
    return () => { keeper.current?.stop(); keeper.current = null; };
  }, [scroller]);
  useLayoutEffect(() => keeper.current?.hold());
}
