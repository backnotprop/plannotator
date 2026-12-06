/**
 * A row a Merge from the picks just took turns into a merged row (mergedHere.ts): the merged PR icon comes in where its
 * box was, from 90% as it fades in, and its "Merged 4:17 PM" fades in with it (only transform and opacity, ease-out,
 * the Inbox's `--ib-ease-enter`). Rows answered together turn one after another (the mark's `delay`). The pill's hint
 * of the merged ink is reviewPicks.css's (only a colour fades). Reduced motion: nothing moves; icon and words fade in.
 * A row drawn already merged does not turn again.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { MergedHere } from './mergedHere';

export const MERGED_TURN_MS = 200;
/** inbox.css `--ib-ease-enter` (an animation from script takes no variable). */
const EASE_ENTER = 'cubic-bezier(0.22, 1, 0.36, 1)';
const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useMergedTurn(row: RefObject<HTMLElement | null>, merged: MergedHere | null): void {
  const at = merged?.at ?? null;
  const was = useRef(at);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = at;
    const el = row.current;
    if (!at || before || !el) return;
    const still = reducedMotion();
    const timing: KeyframeAnimationOptions = { duration: still ? 120 : MERGED_TURN_MS, delay: merged?.delay ?? 0, easing: still ? 'linear' : EASE_ENTER, fill: 'backwards' };
    const fade: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
    // Each runs out by itself in a fraction of a second; a row drawn again meanwhile has new elements.
    const mark = el.querySelector<HTMLElement>('.ib-rvr-mark > *');
    const words = el.querySelector<HTMLElement>('.ib-rvr-end > [data-ship-words]');
    if (mark && typeof mark.animate === 'function') mark.animate(still ? fade : [{ opacity: 0, transform: 'scale(0.9)' }, { opacity: 1, transform: 'scale(1)' }], timing);
    if (words && typeof words.animate === 'function') words.animate(fade, timing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);
}
