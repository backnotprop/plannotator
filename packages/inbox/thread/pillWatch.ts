/**
 * What the thread pane's "↓ N new" pill reads on each scroll (thread/helpers.ts `newBelow`), kept out of the pane.
 *
 * `usePassedNew`: the new messages the person has had on screen this visit (the pill never counts them again), kept
 * per thread. `useWatchNew`: which messages can count at all, as the pane last drew them (set once each commit, so a
 * scroll between two draws reads what is on the page), and each one's article: a scroll with none left reads nothing,
 * and otherwise only those articles, never the whole thread. `useReturnPlace`: the place before a link within the
 * thread, which turns the pill into "Back" while nothing after the link is news.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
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

/**
 * Back to where you were: the place on screen before a link within the thread (a quote line, a card's link, the open
 * questions, the tick rail, a link to a message). A second link keeps the first place. `known`: the messages there
 * were then; only one after them takes the pill from Back ("N new"). Pressing Back or "N new" forgets the place, and
 * so does another thread (the pane's reset, which also forgets what a thread opened on a message saved: it had no
 * place before); nothing is saved.
 */
export function useReturnPlace(threadId: string, bodyRef: RefObject<HTMLElement | null>, threadRef: RefObject<{ thread_id: string; messages: readonly InboxMessageWire[] }>) {
  const [saved, setSaved] = useState<{ threadId: string; place: ThreadPlace; known: ReadonlySet<string> } | null>(null);
  const here = saved?.threadId === threadId ? saved : null;
  const hereRef = useRef(here);
  hereRef.current = here;
  const actions = useMemo(
    () => ({
      forget: () => setSaved(null),
      save: () => {
        const body = bodyRef.current;
        const place = body && !hereRef.current ? capturePlace(body, null) : null;
        if (place) setSaved({ threadId: threadRef.current.thread_id, place, known: new Set(threadRef.current.messages.map((m) => m.id)) });
      },
      /**
       * What the pill shows: Back while the view is away from the place and nothing below came after the link; else the
       * news below, counted as without a place (at the place itself there is nowhere to go back to).
       */
      pill: (body: HTMLElement, below: readonly HTMLElement[]): { count: number; back: BackWay | null } => {
        const place = hereRef.current;
        const away = place ? placeTop(body, place.place) - body.scrollTop : 0;
        const back: BackWay | null = Math.abs(away) < 1 ? null : away < 0 ? 'up' : 'down';
        const fresh = below.some((a) => !place?.known.has(a.getAttribute('data-message-article') ?? ''));
        return back && !fresh ? { count: 0, back } : { count: below.length, back: null };
      },
      /** The pill's Back: a smooth scroll to the place, as the pill's "N new" and a link land; focus on its message's head; the place forgotten. */
      goBack: () => {
        const body = bodyRef.current;
        const place = hereRef.current;
        setSaved(null);
        if (!body || !place) return;
        body.scrollBy?.({ top: placeTop(body, place.place) - body.scrollTop, behavior: reducedMotion() ? 'auto' : 'smooth' });
        place.place.el.closest('[data-message-article]')?.querySelector<HTMLElement>('[data-fold-head]')?.focus({ preventScroll: true });
      },
    }),
    [bodyRef, threadRef],
  );
  return { here, ...actions };
}
