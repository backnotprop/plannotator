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
import { openPersonMessage } from '../coordinator/PersonMessage';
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

/** The last way out for a landing that never moves the view: far longer than any page takes to start its scroll. */
const LANDING_LATEST_MS = 10_000;
const ACTS = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/** How near the saved place the view must be for Back to be of no use: 48 px, or a quarter of a short view. */
const nearPlace = (body: HTMLElement): number => Math.min(48, body.clientHeight / 4);

interface SavedPlace {
  threadId: string;
  place: ThreadPlace;
  /** The message the place is in, and its top from the view's top then: found again when a fold or a render replaced the element. */
  messageId: string | null;
  articleOffset: number;
  landing: boolean;
  /** Last message at a coordinator quote press. Existing arrivals must not strand the person at the original. */
  quoteTail?: string;
}

const articleIn = (body: HTMLElement, id: string | null) => (id ? body.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(id)}"]`) : null);

/**
 * The scrollTop that puts the saved place back; when its element is gone, its message's top where it was (never above
 * the view's top). Kept within what the view can scroll: a place saved at the end with the reply box open is the end
 * once the view is taller, not a place below it Back can never reach.
 */
function savedTop(body: HTMLElement, saved: SavedPlace): number {
  const { el, selector } = saved.place;
  const live = (el !== body && el.isConnected && body.contains(el)) || (selector !== null && body.querySelector(selector) !== null);
  // Opening the saved preview hides its summary. Return to the top of that message instead.
  const article = live && !el.matches('.ib-co-person[open] > summary') ? null : articleIn(body, saved.messageId);
  const top = article
    ? body.scrollTop + article.getBoundingClientRect().top - body.getBoundingClientRect().top - Math.max(0, saved.articleOffset)
    : placeTop(body, saved.place);
  return Math.max(0, Math.min(body.scrollHeight - body.clientHeight, top));
}

/**
 * Back to where you were: the place on screen before a link within the thread (a quote line, a card's link, the open
 * questions, the tick rail, a link to a message; not decision mode's way into the thread). Each coordinator preview saves its own reply. Other links
 * keep the first place. An arrival not yet seen, wherever it came from, takes the pill from Back: below the view it is "N new";
 * in the view the pill stays off until it is seen there, so it is seen as without a place. Pressing Back, "N new" or
 * `n` forgets the place, and so does another thread (the pane's reset, which also forgets what a thread opened on a
 * message saved: it had no place before), and a landing that ends near the place (the link barely moved the thread);
 * nothing is saved. While a link's own landing scrolls (`landing`, `watchLanding`), the pill counts as without a place,
 * so Back never shows mid-landing; a second link waits again.
 */
export function useReturnPlace(threadId: string, bodyRef: RefObject<HTMLElement | null>, threadRef: RefObject<{ thread_id: string; messages: readonly { id: string }[] }>, draw: (messageId: string) => void) {
  const [saved, setSaved] = useState<SavedPlace | null>(null);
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
    /**
     * The landing is over once the view has moved away from the place and been still a moment: Back may show. Still at
     * the place, it may only be late (a busy page starts its scroll late), so the place is forgotten when the person
     * scrolls or presses something. Not at `scrollend`: a scroll the link was pressed in ends here first. `away`: the
     * view had left the place at its last scroll event. Chromium scrolls before it tells of the wheel that did it, so
     * where the view is at the wheel says nothing about the landing. A wheel from before the link may be told after it.
     */
    const watchLanding = (body: HTMLElement, away: boolean) => {
      unwatch.current?.();
      const since = performance.now();
      const atPlace = () => !!hereRef.current && Math.abs(savedTop(body, hereRef.current) - body.scrollTop) < nearPlace(body);
      const over = () => {
        stop();
        if (atPlace()) setSaved(null);
        else setSaved((now) => (now?.landing ? { ...now, landing: false } : now));
      };
      let timer = setTimeout(over, LANDING_LATEST_MS);
      const moved = () => {
        away = !atPlace();
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (atPlace()) timer = setTimeout(over, LANDING_LATEST_MS);
          else over();
        }, LANDED_QUIET_MS);
      };
      const acted = (event: Event) => {
        if (!away && event.timeStamp > since) forget();
      };
      const stop = () => {
        clearTimeout(timer);
        body.removeEventListener('scroll', moved);
        for (const type of ACTS) window.removeEventListener(type, acted, true);
        if (unwatch.current === stop) unwatch.current = null;
      };
      body.addEventListener('scroll', moved, { passive: true });
      for (const type of ACTS) window.addEventListener(type, acted, { capture: true, passive: true });
      unwatch.current = stop;
    };
    return {
      forget,
      save: () => {
        const body = bodyRef.current;
        if (!body) return;
        // A keyboard jump from a chat preview should return to that button, even halfway down a long message.
        const focus = body.ownerDocument.activeElement;
        const quote = focus instanceof HTMLElement && focus.matches('.ib-co-context [data-sent-quote], [data-reply-link]') ? focus : null;
        // Back on a new preview belongs to that reply, even when the previous jump still has a saved place.
        if (!quote && hereRef.current) {
          setSaved((now) => (now ? { ...now, landing: true } : now));
          watchLanding(body, Math.abs(savedTop(body, hereRef.current) - body.scrollTop) >= nearPlace(body));
          return;
        }
        const place = capturePlace(body, quote);
        if (!place) return;
        const article = place.el === body ? null : place.el.closest<HTMLElement>('[data-message-article]');
        const articleOffset = article ? article.getBoundingClientRect().top - body.getBoundingClientRect().top : 0;
        const quoteTail = quote ? threadRef.current.messages.at(-1)?.id : undefined;
        setSaved({ threadId: threadRef.current.thread_id, place, quoteTail, messageId: article?.getAttribute('data-message-article') ?? null, articleOffset, landing: true });
        watchLanding(body, false);
      },
      /**
       * What the pill shows: Back while the view is away from the place and no arrival is still to be seen below or in
       * the view (`watch`: the pane's arrivals); else the news below, counted as without a place (near the place itself
       * there is nowhere to go back to).
       */
      pill: (body: HTMLElement, below: readonly HTMLElement[], watch: PillWatch | null): { count: number; back: BackWay | null } => {
        const place = hereRef.current;
        if (!place || place.landing) return { count: below.length, back: null };
        const away = savedTop(body, place) - body.scrollTop;
        const back: BackWay | null = Math.abs(away) < nearPlace(body) ? null : away < 0 ? 'up' : 'down';
        // A batch already in the chat can still have unsighted rows at the destination, even under the
        // floating foot. Back wins for this jump only. A later arrival gets the usual new-message pill.
        if (back && place.quoteTail && place.quoteTail === threadRef.current.messages.at(-1)?.id) return { count: 0, back };
        if (!back || below.some((a) => a.hasAttribute('data-arrival'))) return { count: below.length, back: null };
        if (!watch) return { count: 0, back };
        // An arrival waits to be seen while its top is in the view (seen on sight reads its first lines there); one whose top is above it never will be there.
        const view = body.getBoundingClientRect();
        for (const id of watch.arrivals) {
          const article = watch.article(id);
          if (!article || article.hasAttribute('data-sighted')) continue;
          const { top } = article.getBoundingClientRect();
          if (top >= view.top - 1 && top < view.bottom) return { count: below.length, back: null };
        }
        return { count: 0, back };
      },
      /** The pill's Back: a smooth scroll to the place, as the pill's "N new" and a link land; focus on its message's head; the place forgotten. */
      goBack: () => {
        const body = bodyRef.current;
        const place = hereRef.current;
        forget();
        if (!body || !place) return;
        if (place.messageId) draw(place.messageId);
        openPersonMessage(articleIn(body, place.messageId));
        body.scrollBy?.({ top: savedTop(body, place) - body.scrollTop, behavior: reducedMotion() ? 'auto' : 'smooth' });
        const source = place.place.el;
        if (place.quoteTail && source.matches('[data-sent-quote], [data-reply-link]') && body.contains(source)) source.focus({ preventScroll: true });
        else articleIn(body, place.messageId)?.querySelector<HTMLElement>('[data-fold-head]')?.focus({ preventScroll: true });
      },
    };
  }, [bodyRef, threadRef]);
  return { here, ...actions };
}
