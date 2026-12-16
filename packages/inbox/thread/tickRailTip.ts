/**
 * The message rail pointer (the owner, 2026-12-13: "Once somebody has a message like longer than five or so, we can add
 * a driver.js thing for one time and just say, hey, if you want to use the content rail it's there. For all users they
 * should see that."): one small card at the thread's ⋯ button (parts/TickRailTipCard.tsx), the Sidebar and Search
 * tips' card (`.ib-tour-coach.ib-ctip`) with one button, Got it. No new library: the Inbox's own coach card. The "seen
 * once" is the Inbox's, kept where the other tips keep theirs (packages/shared/inbox/ticks-tip.ts, settings
 * `reveal.rail_tip`, the claim `POST /api/inbox/reveal` `id: "rail_tip"`). The rules the window keeps:
 *
 *  - The first thread of more than five messages (`RAIL_TIP_MESSAGES`, as the thread's head counts them) whose ⋯ menu
 *    offers Show message rail: the rail is off and would draw ticks there (a computer: no rail on a phone, beside a
 *    file or in Artifacts, so no pointer either), once the thread has been on screen `settleMs` in a visible, focused
 *    page. Never in the tour, on the first-run screen, while the page is older than the Inbox, or while another
 *    one-time dialog or tip is claimed or up (App's `revealBlocked`, `lineBusy`), never within the gap of one shown on
 *    this load (`oneTimeDialogShownThisLoad`), and never while a dialog, menu or popover is open (`PAGE_OVERLAYS`).
 *  - It shows only on the Inbox's yes (`step: "hold"`: held for this tab's key, kept in sessionStorage so a reload of
 *    the tab keeps it), and from then on the other one-time things hold back for the gap (`noteOneTimeDialogShown`,
 *    on the load's first drawing only).
 *  - Shown means seen (seenTip.ts): it counts once the card has been on screen `seenMs` in a visible, focused page, or
 *    the person closed it (Got it, Escape, a click or tap anywhere, opening the ⋯ menu). Then the page says so
 *    (`step: "seen"`) and it never comes again. Until then it is owed: leaving the thread, the rail turned on, or a
 *    reload takes it away unseen, and a later long thread asks again, calmly: on one load never twice on one thread,
 *    and never within `againMs` of the last card going; the Inbox makes the third drawing ever the last.
 *  - Never blocks: no scrim, no timer closes it, focus never moves to it; the window's polite region says it once a load.
 */
import { useEffect, useRef, useState } from 'react';
import { PAGE_OVERLAYS } from '../idleClock';
import { claimRevealOnce, noteOneTimeDialogShown, oneTimeDialogShownThisLoad } from '../reveal';
import { pageLooked, sayTipSeen, seenTipTabKey, useSeenTipTimer } from '../seenTip';
import { sayTickRail, setTickRailTipOwed, tickRailTipOffered, tickRailTipOwed, useTickRailTipOffered } from './tickRailPref';

export const TICK_RAIL_TIP_WORDS = {
  title: 'Message rail',
  line: 'Jump between messages in a long thread. Turn it on from this menu.',
  ok: 'Got it',
} as const;

/** What a screen reader hears once, through the window's polite region ("this menu" is the ⋯ button, named More). */
export const TICK_RAIL_TIP_SAID = `${TICK_RAIL_TIP_WORDS.title}. Jump between messages in a long thread. Turn it on from the thread’s More menu.`;

/** The pointer comes on a thread of more than this many messages. */
export const RAIL_TIP_MESSAGES = 5;

/** ms. A test shrinks them (and puts them back). */
export const TICK_RAIL_TIP_TIMES = {
  /** The thread on screen this long first, so the pointer never pops up as the thread opens. */
  settleMs: 1500,
  /** Something open over the page, or the page not looked at: it looks again this often. */
  recheckMs: 500,
  /** The card on screen this long in a visible, focused page: seen. Long enough to take in its one line. */
  seenMs: 2000,
  /** The way out (a 120 ms fade), then it is gone from the DOM. */
  leaveMs: 130,
  /** A card that went unseen comes back on this load no sooner than this, on another thread: quick j/k never flashes it. */
  againMs: 60_000,
};

/** This tab's key for the claim: a reload of the tab keeps it, so the hold it took is still its own. */
export const TICK_RAIL_TIP_KEY = 'plannotator-inbox-rail-tip-key';

/** A claim in flight, or the pointer seen on this load. */
let spentThisLoad = false;
let pageKey: string | null = null;
const key = () => (pageKey ??= seenTipTabKey(TICK_RAIL_TIP_KEY, 'rt'));
/** This load drew it already: later drawings neither start the others' gap again nor say it again. */
let drawnThisLoad = false;
/** The Inbox said yes but no thread was left to draw it on: the next claim renews that hold (`keep`), not a new one. */
let heldUndrawn = false;
/** When this load's last card went unseen, and the threads it was drawn on. */
let leftAt: number | null = null;
const drawnOn = new Set<string>();
/** The card up now, closed by the ⋯ menu as it opens (`closeTickRailTip`). */
let closeUp: (() => void) | null = null;
/** A test starts each case as a fresh load. */
export function resetTickRailTipForTests(): void {
  spentThisLoad = false;
  pageKey = null;
  drawnThisLoad = false;
  heldUndrawn = false;
  leftAt = null;
  drawnOn.clear();
  closeUp = null;
}

/** The thread's ⋯ menu opened (by any means): the pointer at it has done its work. */
export function closeTickRailTip(): void {
  closeUp?.();
}

export type TickRailTipStage = 'none' | 'open' | 'leaving';

/** `ready`: this thread (`threadId`) is long and its ⋯ menu offers Show message rail. */
export function useTickRailTip(threadId: string | undefined, ready: boolean) {
  const offered = useTickRailTipOffered();
  const [stage, setStage] = useState<TickRailTipStage>('none');
  const live = useRef(true);
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const threadRef = useRef(threadId);
  threadRef.current = threadId;
  /** The card is up and not seen yet (a ref for the timers, state for the seen timer). */
  const unseen = useRef(false);
  const [unseenUp, setUnseenUp] = useState(false);
  /** Away unseen: still owed, so a later long thread asks again. */
  const leftUnseen = () => {
    if (!unseen.current) return;
    unseen.current = false;
    spentThisLoad = false;
    leftAt = Date.now();
    if (live.current) setUnseenUp(false);
  };
  const markSeen = () => {
    if (!unseen.current) return;
    unseen.current = false;
    setUnseenUp(false);
    setTickRailTipOwed(false);
    sayTipSeen('rail_tip', key());
  };
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      leftUnseen();
    };
  }, []);

  useEffect(() => {
    if (!ready || !offered || spentThisLoad) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = () => {
      timer = null;
      if (spentThisLoad || !tickRailTipOffered() || !readyRef.current) return;
      // Once a load on a thread: the person left it there unseen.
      if (threadRef.current && drawnOn.has(threadRef.current)) return;
      // This load's own show holds the others back, not itself.
      if (!tickRailTipOwed() && oneTimeDialogShownThisLoad()) return;
      const calm = leftAt === null ? 0 : leftAt + TICK_RAIL_TIP_TIMES.againMs - Date.now();
      if (calm > 0 || !pageLooked() || document.querySelector(PAGE_OVERLAYS)) {
        timer = setTimeout(look, Math.max(calm, TICK_RAIL_TIP_TIMES.recheckMs));
        return;
      }
      spentThisLoad = true;
      void claimRevealOnce('rail_tip', key(), heldUndrawn ? 'keep' : 'hold').then(
        (answer) => {
          // Refused (the gap, another window holds it), or a yes with no long thread to draw it on: not shown, so
          // asked again by the next one; the same key is answered yes again while this tab holds it.
          if (!answer.show || !live.current || !readyRef.current) {
            heldUndrawn = answer.show;
            spentThisLoad = false;
            return;
          }
          heldUndrawn = false;
          unseen.current = true;
          setUnseenUp(true);
          if (threadRef.current) drawnOn.add(threadRef.current);
          if (!drawnThisLoad) noteOneTimeDialogShown();
          setTickRailTipOwed(true);
          setStage('open');
          if (!drawnThisLoad) sayTickRail(TICK_RAIL_TIP_SAID);
          drawnThisLoad = true;
        },
        () => {
          spentThisLoad = false;
        },
      );
    };
    timer = setTimeout(look, TICK_RAIL_TIP_TIMES.settleMs);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [ready, offered, threadId]);

  useSeenTipTimer({
    id: 'rail_tip',
    key,
    up: stage === 'open' && unseenUp,
    seenMs: TICK_RAIL_TIP_TIMES.seenMs,
    onSeen: markSeen,
    onLost: () => {
      if (!live.current || !unseen.current) return;
      leftUnseen();
      setStage('none');
    },
  });

  // The thread no longer offers Show (the rail turned on, a file opened beside it, another thread): the card goes,
  // owed if it was not seen.
  const drawnFor = useRef(threadId);
  useEffect(() => {
    if (stage === 'none') drawnFor.current = threadId;
    else if (!ready || drawnFor.current !== threadId) {
      leftUnseen();
      setStage('none');
    }
  }, [ready, stage, threadId]);

  useEffect(() => {
    if (stage !== 'leaving') return;
    const timer = setTimeout(() => live.current && setStage('none'), TICK_RAIL_TIP_TIMES.leaveMs);
    return () => clearTimeout(timer);
  }, [stage]);

  // The person closed it: seen, whatever the time on screen.
  const close = () => {
    markSeen();
    setStage((now) => (now === 'open' ? 'leaving' : now));
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (stage !== 'open') return;
    const mine = () => closeRef.current();
    closeUp = mine;
    return () => {
      if (closeUp === mine) closeUp = null;
    };
  }, [stage]);
  return { stage, close };
}
