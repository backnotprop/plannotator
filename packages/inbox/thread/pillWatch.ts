/**
 * What the thread pane's "↓ N new" pill reads on each scroll (thread/helpers.ts `newBelow`), kept out of the pane.
 *
 * `usePassedNew`: the new messages the person has had on screen this visit (the pill never counts them again), kept
 * per thread. `useWatchNew`: which messages can count at all, as the pane last drew them (set once each commit, so a
 * scroll between two draws reads what is on the page), and each one's article: a scroll with none left reads nothing,
 * and otherwise only those articles, never the whole thread. `useReturnPlace`: the place before a link within the
 * thread, which turns the pill into "Back" while nothing after the link is news.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { capturePlace, placeTop, type ThreadPlace } from '../threadPlace';
import { reducedMotion, type PillWatch } from './helpers';
import type { BackWay } from '../parts/NewPill';

export function usePassedNew(threadId: string): { passedIds: () => Set<string>; watch: RefObject<PillWatch | null> } {
  const passed = useRef<{ threadId: string; ids: Set<string> }>({ threadId, ids: new Set() });
  const passedIds = useCallback((): Set<string> => {
    if (passed.current.threadId !== threadId) passed.current = { threadId, ids: new Set() };
    return passed.current.ids;
  }, [threadId]);
  const watch = useRef<PillWatch | null>(null);
  return { passedIds, watch };
}

/** Called after the pane's sets are known; the pane's later layout effects (and every scroll) read what it set. */
export function useWatchNew(watch: RefObject<PillWatch | null>, arrivals: ReadonlySet<string>, atOpen: ReadonlySet<string>, article: (id: string) => HTMLElement | null): void {
  useLayoutEffect(() => {
    watch.current = { arrivals, atOpen, article };
  });
}

/** How long the thread's view must be still before a link's own landing scroll counts as over (Back waits for it). */
export const LANDED_QUIET_MS = 150;

/**
 * Back to where you were: the place on screen before a link within the thread (a quote line, a card's link, the open
 * questions, the tick rail, a link to a message). A second link keeps the first place. `known`: the messages there
 * were then; only one after them takes the pill from Back ("N new"). Pressing Back, "N new" or `n` forgets the place,
 * and so does another thread (the pane's reset, which also forgets what a thread opened on a message saved: it had no
 * place before); nothing is saved. While the link's own landing scrolls (`landing`: until the view has been still
 * LANDED_QUIET_MS, twice that before it starts, as a folded message opens first), the pill counts as without a place,
 * so Back never shows mid-landing.
 */
export function useReturnPlace(threadId: string, bodyRef: RefObject<HTMLElement | null>, threadRef: RefObject<{ thread_id: string; messages: readonly InboxMessageWire[] }>) {
  const [saved, setSaved] = useState<{ threadId: string; place: ThreadPlace; known: ReadonlySet<string>; landing: boolean } | null>(null);
  const here = saved?.threadId === threadId ? saved : null;
  const hereRef = useRef(here);
  hereRef.current = here;
  /** Stops watching the landing's scroll. */
  const unwatch = useRef<(() => void) | null>(null);
  useEffect(() => () => unwatch.current?.(), []);
  const actions = useMemo(() => {
    const forget = () => {
      unwatch.current?.();
      setSaved(null);
    };
    /** The landing is over once the view has been still a moment: Back may show. */
    const watchLanding = (body: HTMLElement) => {
      unwatch.current?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const quiet = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stop();
          setSaved((current) => (current?.landing ? { ...current, landing: false } : current));
        }, ms);
      };
      const moved = () => quiet(LANDED_QUIET_MS);
      const stop = () => {
        clearTimeout(timer);
        body.removeEventListener('scroll', moved);
        if (unwatch.current === stop) unwatch.current = null;
      };
      body.addEventListener('scroll', moved, { passive: true });
      unwatch.current = stop;
      quiet(LANDED_QUIET_MS * 2);
    };
    return {
      forget,
      save: () => {
        const body = bodyRef.current;
        const place = body && !hereRef.current ? capturePlace(body, null) : null;
        if (!body || !place) return;
        setSaved({ threadId: threadRef.current.thread_id, place, known: new Set(threadRef.current.messages.map((m) => m.id)), landing: true });
        watchLanding(body);
      },
      /**
       * What the pill shows: Back while the view is away from the place and nothing below came after the link; else the
       * news below, counted as without a place (at the place itself there is nowhere to go back to).
       */
      pill: (body: HTMLElement, below: readonly HTMLElement[]): { count: number; back: BackWay | null } => {
        const place = hereRef.current;
        if (!place || place.landing) return { count: below.length, back: null };
        const away = placeTop(body, place.place) - body.scrollTop;
        const back: BackWay | null = Math.abs(away) < 1 ? null : away < 0 ? 'up' : 'down';
        const fresh = below.some((a) => !place.known.has(a.getAttribute('data-message-article') ?? ''));
        return back && !fresh ? { count: 0, back } : { count: below.length, back: null };
      },
      /** The pill's Back: a smooth scroll to the place, as the pill's "N new" and a link land; focus on its message's head; the place forgotten. */
      goBack: () => {
        const body = bodyRef.current;
        const place = hereRef.current;
        forget();
        if (!body || !place) return;
        body.scrollBy?.({ top: placeTop(body, place.place) - body.scrollTop, behavior: reducedMotion() ? 'auto' : 'smooth' });
        place.place.el.closest('[data-message-article]')?.querySelector<HTMLElement>('[data-fold-head]')?.focus({ preventScroll: true });
      },
    };
  }, [bodyRef, threadRef]);
  return { here, ...actions };
}
