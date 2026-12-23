/** Frames the content height must stay the same before a held length is trimmed to what it needs. */
const SETTLE_FRAMES = 10;

/** Releases a held length; with `keep`, leaves the padding for the next hold to carry on from. */
export type LengthHold = (keep?: boolean) => { px: number; height: number; root: HTMLElement } | null;

/**
 * Keeps the person's place while a file is redrawn shorter (a moved block folded, or the plain
 * diff swapped for the semantic one) near the end of the page: without it the scroll clamps to
 * the new end and the page jumps. Pads `root` at the bottom by up to `most` px, trims the padding
 * to what keeps the current position reachable once the height settles, and lets it go when the
 * person scrolls up past it or starts a gesture after the padding is no longer needed. A hold
 * still in place (`store.current`) is carried on, so flipping twice never loses the place.
 * Shared by All changes (`toggleInPlace`) and a file's own tab.
 */
export function holdScrollLength(
  store: { current: LengthHold | null },
  root: HTMLElement | null,
  page: HTMLElement | null,
  most: number,
): void {
  const held = store.current?.(true) ?? null;
  // Padding is only ever left on the element that carries the hold on: never on one it no longer pads.
  if (held && (held.root !== root || !page)) held.root.style.paddingBottom = '';
  if (!root || !page) return;
  const padded = root;
  if (!held &&!(page.scrollTop > 0 && page.scrollHeight - page.scrollTop - page.clientHeight < most)) return;
  const height = held?.height ?? page.scrollHeight;
  let px = (held?.px ?? 0) + most;
  root.style.paddingBottom = `${px}px`;
  let settled = false;
  let calm = 0;
  let last = -1;
  let frame = 0;
  const settle = () => {
    const natural = page.scrollHeight - px;
    calm = natural === last ? calm + 1 : 0;
    last = natural;
    if (calm < SETTLE_FRAMES) {
      frame = requestAnimationFrame(settle);
      return;
    }
    px = Math.min(px, Math.max(0, Math.max(height, page.scrollTop + page.clientHeight) - natural));
    root.style.paddingBottom = px > 0 ? `${px}px` : '';
    settled = true;
  };
  frame = requestAnimationFrame(settle);
  const moves = page === document.documentElement ? window : page;
  const check = () => {
    if (settled && px > 0 && page.scrollTop + page.clientHeight <= page.scrollHeight - px) store.current?.();
  };
  const gesture = () => {
    if (settled && px === 0) store.current?.();
  };
  const gestures = ['wheel', 'touchstart', 'keydown'] as const;
  moves.addEventListener('scroll', check, { passive: true });
  for (const type of gestures) document.addEventListener(type, gesture, { capture: true, passive: true });
  store.current = (keep = false) => {
    cancelAnimationFrame(frame);
    moves.removeEventListener('scroll', check);
    for (const type of gestures) document.removeEventListener(type, gesture, { capture: true });
    if (!keep) root.style.paddingBottom = '';
    store.current = null;
    return settled && px === 0 ? null : { px, height, root: padded };
  };
}
