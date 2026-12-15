/**
 * After a Send, the thread stays at its end (the owner, 2026-12-14: "After sending a message, I want it to auto-scroll
 * me down. I don't like the whole half-scroll thing it does"). One scroll at the press and one at the landing left
 * below the view whatever was drawn after them: the working line, the box closing, the delivery line, the reply. So a
 * Send starts following the end: every change of the thread's content, of its view or of the foot puts the view back
 * at the end before it is painted, with one short scroll whose target follows the changing end.
 *
 * Only the press starts it: a Send that lands later never moves anyone (the rule, 2026-12-14). Once the person scrolls
 * up, even a little, nothing moves the view, an arrival neither, until they are back at the end or send again. It also
 * stops when the window takes them somewhere else (`stop`: a jump, a file). A press in the thread (a fold, a selection, a tile) leaves the view alone,
 * and following goes on after it only if the view is still at the end.
 *
 * A message taller than the view is never scrolled past its first line: the view stops with it at the top.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { AT_END_PX } from './seenOnSight';
import { landingTop } from './threadPlace';

/** After a press in the thread, how long what it opens may take to draw before the view is looked at again. */
export const PRESS_SETTLE_MS = 400;

/** How long after a wheel, a finger or a scroll key a scroll is still the person's (a flick runs on after the finger). */
const HAND_MS = 1500;
/** Back at the end, after a scroll up: at it, but for a browser's rounding. */
const BACK_PX = 2;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

export interface EndFollow {
  /** The person sent: to the end, and stay there. */
  start(): void;
  /** The window scrolls the thread somewhere else. */
  stop(): void;
  /** A fold or an unfold keeps the message acted on where it was: as a press in the thread. */
  pressed(): void;
  /** An agent's message was drawn. True while following, or while the person reads further up: the view is taken care of. */
  arrived(article: HTMLElement): boolean;
  /** Back to the end, if it is being followed: for a change no size shows in time (the foot's height given to the feed). */
  settle(): void;
  dispose(): void;
}

export function followEnd(body: HTMLElement, phone: () => boolean = () => false): EndFollow {
  let on = false;
  /** A Send started it once: from then on the person's own scroll to the end starts it again. */
  let sent = false;
  /** The person scrolled up, and has not been back at the end since. */
  let away = false;
  /** A press in the thread is under way, or what it opened is still being drawn. */
  let pressing: ReturnType<typeof setTimeout> | true | null = null;
  let arrivedInPress = false;
  /** The first message that arrived and was not seen yet: the view never goes past its top. */
  let first: HTMLElement | null = null;
  /** The view stands at `first`'s top, short of the end. */
  let heldAtFirst = false;
  /** Where the view was last known to be: a scroll event that finds it elsewhere is the person's, or a jump's. */
  let last = body.scrollTop;
  /** The end when the view was last looked at. One that differs means the layout changed, and may have moved the view. */
  let lastEnd = -1;
  /** When the person last scrolled by hand (a wheel, a finger, a scroll key). */
  let handAt = -Infinity;

  const end = () => Math.max(0, body.scrollHeight - body.clientHeight);

  // One clock for the press, including the layout of the cleared composer and new row.
  // Keep the target live. Restarting a native smooth scroll on each resize stalls it.
  let frame: number | null = null;
  let verify: number | null = null;
  const following = (active: boolean) => {
    on = active;
    body.toggleAttribute?.('data-follow-end', active);
  };
  let from = 0;
  let started: number | null = null;
  const cancel = () => {
    if (verify !== null) cancelAnimationFrame(verify);
    verify = null;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  const step = () => {
    frame = null;
    settle(true);
  };
  const settle = (tick: boolean = false) => {
    if (!on || pressing !== null || body.clientHeight === 0) return;
    const to = end();
    const top = first?.isConnected ? Math.max(0, landingTop(first, phone())) : to;
    heldAtFirst = top < to;
    let want = Math.min(to, top);
    if (frame !== null) return;
    if (tick) {
      const now = performance.now();
      started ??= now;
      const t = Math.min(1, (now - started) / 180);
      if (t < 1) {
        want -= (want - from) * (1 - t) ** 3;
        frame = requestAnimationFrame(step);
      }
    }
    if (Math.abs(body.scrollTop - want) > 0.5) {
      body.scrollTop = want;
      // WebKit can apply a pending layout adjustment after this write, even with
      // unchanged scrollHeight. Check the last write before the next paint.
      if (frame === null && verify === null && typeof requestAnimationFrame === 'function') {
        verify = requestAnimationFrame(() => {
          verify = null;
          settle();
        });
      }
    }
    last = body.scrollTop;
    lastEnd = to;
  };

  const start = () => {
    if (pressing !== null && pressing !== true) clearTimeout(pressing);
    pressing = null;
    following(true);
    sent = true;
    away = false;
    first = null;
    // A hand from before the press is not a scroll away from the end.
    handAt = -Infinity;
    cancel();
    if (typeof requestAnimationFrame === 'function' && typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      from = body.scrollTop;
      started = null;
      frame = requestAnimationFrame(step);
    } else settle();
  };

  const stop = () => {
    cancel();
    following(false);
    first = null;
  };

  const onScroll = () => {
    // Wheel and touch cancel the frame themselves. A browser adjustment mid-scroll belongs to this move.
    if ((frame !== null || verify !== null) && pressing === null) return;
    const was = last;
    const now = body.scrollTop;
    // Not a move yet: `last` stays, so a slow scroll of many small steps adds up.
    if (Math.abs(now - was) <= 0.5) return;
    const to = end();
    const changed = to !== lastEnd;
    last = now;
    lastEnd = to;
    // The layout changed with it: the browser moved the view, not the person, unless their hand is on it (traced in
    // WebKit on a phone: the delivery line went, the view came up, and the working line was drawn, all in one frame).
    if (on && changed && pressing === null && performance.now() - handAt > HAND_MS) return settle();
    const short = to - now;
    if (now < was) {
      if (short <= 1) return;
      stop();
      away = true;
      return;
    }
    if (short > BACK_PX) return stop();
    away = false;
    if (!sent) return;
    following(true);
    first = null;
  };

  const released = () => {
    pressing = null;
    if (!on) return;
    const selection = document.getSelection?.();
    const selecting = !!selection && !selection.isCollapsed && body.contains(selection.anchorNode);
    if (selecting || (!arrivedInPress && !heldAtFirst && end() - body.scrollTop > AT_END_PX)) return stop();
    settle();
  };
  const release = () => {
    if (pressing === null) return;
    if (pressing !== true) clearTimeout(pressing);
    pressing = setTimeout(released, PRESS_SETTLE_MS);
  };
  const press = () => {
    if (!on) return;
    if (pressing === null) arrivedInPress = false;
    else if (pressing !== true) clearTimeout(pressing);
    pressing = true;
  };
  const pressed = () => {
    press();
    release();
  };
  const hand = () => {
    cancel();
    handAt = performance.now();
  };
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) hand();
  };
  // Wherever focus is: the page's own scroll keys move the thread too. Not while typing, where they move the caret.
  const onScrollKey = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key) && !(event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]'))) hand();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') pressed();
  };

  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(() => settle()) : null;
  sizes?.observe(body);
  for (const child of body.children) sizes?.observe(child);
  // A part that comes or goes is followed at once, before the frame it is in is painted.
  const parts = typeof MutationObserver === 'function' ? new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.removedNodes) if (node instanceof Element) sizes?.unobserve(node);
      for (const node of change.addedNodes) if (node instanceof Element && node.parentNode === body) sizes?.observe(node);
    }
    settle();
  }) : null;
  parts?.observe(body, { childList: true });
  body.addEventListener('scroll', onScroll, { passive: true });
  body.addEventListener('pointerdown', press, { capture: true, passive: true });
  body.addEventListener('keydown', onKey, true);
  body.addEventListener('wheel', onWheel, { passive: true });
  body.addEventListener('touchmove', hand, { passive: true });
  window.addEventListener('keydown', onScrollKey, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);

  return {
    start,
    stop,
    pressed,
    arrived: (article) => {
      if (!on) return away;
      if (pressing !== null) arrivedInPress = true;
      // One still not seen keeps its place at the top, and so does one the person is reading there.
      if (!first?.isConnected || (!heldAtFirst && first.hasAttribute('data-sighted'))) first = article;
      settle();
      return true;
    },
    settle,
    dispose: () => {
      stop();
      if (pressing !== null && pressing !== true) clearTimeout(pressing);
      sizes?.disconnect();
      parts?.disconnect();
      body.removeEventListener('scroll', onScroll);
      body.removeEventListener('pointerdown', press, true);
      body.removeEventListener('keydown', onKey, true);
      body.removeEventListener('wheel', onWheel);
      body.removeEventListener('touchmove', hand);
      window.removeEventListener('keydown', onScrollKey, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    },
  };
}

/**
 * The open thread's `followEnd` (a new one per thread, so a Send in one never moves another), with the place held after
 * a file (`holdRef`: the stop of threadPlace.ts `holdPlace`), since only one of the two may move the view.
 * `stopHold`: the window scrolls the thread elsewhere, both end. `toEnd`: a Send, which also drops the room a fold step
 * borrowed (`roomRef`), so the end is the thread's and not blank. All of them keep their identity.
 */
export function useFollowEnd(bodyRef: RefObject<HTMLElement | null>, roomRef: RefObject<HTMLElement | null>, threadId: string, phone: boolean) {
  const own = useRef<EndFollow | null>(null);
  const holdRef = useRef<(() => void) | null>(null);
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const follow = followEnd(body, () => phoneRef.current);
    own.current = follow;
    return () => {
      follow.dispose();
      if (own.current === follow) own.current = null;
    };
  }, [bodyRef, threadId]);
  useEffect(() => () => holdRef.current?.(), []);
  return useMemo(() => {
    const endHold = () => {
      holdRef.current?.();
      holdRef.current = null;
    };
    return {
      holdRef,
      stopHold: () => {
        endHold();
        own.current?.stop();
      },
      toEnd: () => {
        endHold();
        if (roomRef.current) roomRef.current.style.height = '0px';
        own.current?.start();
      },
      followEnd: {
        pressed: () => own.current?.pressed(),
        settle: () => own.current?.settle(),
        arrived: (article: HTMLElement) => own.current?.arrived(article) ?? false,
      },
    };
  }, [roomRef]);
}
