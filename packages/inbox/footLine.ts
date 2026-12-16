/**
 * The thread's bottom bar draws its line only while thread text scrolls under it (approval
 * "inbox-reaction-tray", addendum 2026-11-07 "bottom bar B1"). With nothing under it (the thread all
 * fits, or it is scrolled to its end, or only the blank space after the last words is below the view)
 * the bar sits on the page with no line. The foot carries `data-under` while some of the thread's text
 * is below the view; inbox.css draws the line and its faint shadow from that.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

/** Under a pixel left below the view counts as the end (a zoomed page scrolls by fractions). */
export const UNDER_FOOT_PX = 1;

/**
 * Some of the thread's text is below the view, so it runs under the bottom bar. `blank` is the empty end
 * below the last words (blankBelowText): scrolled up by no more than that, only empty space is under the
 * bar (the owner, 2026-11-30: "it shouldn't be showing because it's not overlapping any text").
 */
export function textUnderFoot(body: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>, blank = 0): boolean {
  return body.scrollHeight - body.scrollTop - body.clientHeight > blank + UNDER_FOOT_PX;
}

/** A part of the thread that holds something to read: not a pinned or floating layer, not an empty box. */
const drawn = (el: Element, r: DOMRect) => r.width > 1 && r.height > 1 && !/^(absolute|fixed|sticky)$/.test(getComputedStyle(el).position);

/**
 * How far the thread's scrollable end lies below its last words: the body's bottom padding, the last
 * message's own space under its last line, and any empty room a fold step borrowed. It does not change
 * with a scroll, so it is read only when the layout changes. 0 with no layout (a hidden body).
 */
export function blankBelowText(body: HTMLElement): number {
  const view = body.getBoundingClientRect();
  if (view.height === 0) return 0;
  // The last block with something in it (an empty box, the fold's borrowed room, is blank), then the
  // bottom of its own parts, so its padding under them counts as blank too.
  let last: Element | null = body.lastElementChild;
  while (last && !(last.hasChildNodes() && drawn(last, last.getBoundingClientRect()))) last = last.previousElementSibling;
  if (!last) return 0;
  let bottom = -Infinity;
  for (const part of last.children) {
    const r = part.getBoundingClientRect();
    if (drawn(part, r)) bottom = Math.max(bottom, r.bottom);
  }
  if (bottom === -Infinity) bottom = last.getBoundingClientRect().bottom;
  const belowView = bottom - (view.top + body.clientTop + body.clientHeight);
  return Math.max(0, body.scrollHeight - body.scrollTop - body.clientHeight - belowView);
}

/**
 * Whether the thread's text runs under the bar now. Read again on a scroll, when the thread's box
 * changes (the reply box opens, a file opens beside it, the window resizes) and when what is in it
 * changes size (a message arrives, a fold opens, an image loads). `key` starts over for another thread.
 */
export function useTextUnderFoot(bodyRef: RefObject<HTMLElement | null>, key: unknown): boolean {
  const [under, setUnder] = useState(false);
  // Before paint: the pane is not keyed per thread, so another thread never shows the last one's line for a frame.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    // The blank end is measured when the layout changes; a scroll reads only the scroll sizes, as before.
    let blank = 0;
    const check = () => setUnder(textUnderFoot(body, blank));
    const measure = () => {
      blank = blankBelowText(body);
      check();
    };
    measure();
    body.addEventListener('scroll', check, { passive: true });
    // The body and each of its children: a child growing (a message, a fold, an image) changes what is
    // below the view with no scroll. A child that comes or goes is observed (or dropped) as it does.
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    const watched = new Set<Element>();
    const watchChildren = () => {
      if (!sized) return;
      const now = new Set(body.children);
      for (const el of watched) {
        if (now.has(el)) continue;
        sized.unobserve(el);
        watched.delete(el);
      }
      for (const el of now) {
        if (watched.has(el)) continue;
        sized.observe(el);
        watched.add(el);
      }
    };
    sized?.observe(body);
    watchChildren();
    const added =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            watchChildren();
            measure();
          })
        : null;
    added?.observe(body, { childList: true });
    return () => {
      body.removeEventListener('scroll', check);
      sized?.disconnect();
      added?.disconnect();
    };
  }, [bodyRef, key]);
  return under;
}
