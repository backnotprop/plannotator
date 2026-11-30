/**
 * The message rail tip (the owner, 2026-11-30: "users for the very first time should get a little like popover
 * tooltip ... that says, Hey, you can use the content rail to navigate. If you want to remove it, click this button or
 * keep it, etc. That way we don't piss off users"): one card beside the thread's rail (parts/TickRailTipCard.tsx), the
 * Sidebar and Search tips' card (`.ib-tour-coach.ib-ctip`) with two buttons, Hide it and Keep it. The "seen once" is
 * the Inbox's, kept where the other tips keep theirs (packages/shared/inbox/ticks-tip.ts, settings `reveal.ticks_tip`,
 * the claim `POST /api/inbox/reveal` `id: "ticks_tip"`). The rules the window keeps:
 *
 *  - The first thread that draws a rail (a computer: the rail is not on a phone, beside a file or in Artifacts), once
 *    the rail has been on screen `settleMs`. Never in the tour, on the first-run screen or while another one-time
 *    dialog or tip is claimed or up (App's `revealBlocked`, `lineBusy`), never within the gap of one shown on this
 *    load (`oneTimeDialogShownThisLoad`), and never while a dialog, menu or popover is open (`PAGE_OVERLAYS`): it waits.
 *  - It shows only on the Inbox's yes, and from then on the other one-time things hold back for the gap
 *    (`noteOneTimeDialogShown`). One claim per page; a yes that lands with no rail on screen is asked again (same
 *    key, no new stamp) by the next rail on this load. A reload before then loses it, as the other tips do.
 *  - Never once the rail was hidden on this load (thread/tickRailPref.ts): the person knows it.
 *  - Keep it, Escape (with nothing else open) and a right-click on the rail close it and the rail stays; Hide it hides
 *    the rail (thread/tickRailPref.ts, which says so in a toast with Undo). Leaving the thread takes it away too. Every
 *    way out is final. No timer.
 *  - Focus never moves to it; the window's polite region says it once.
 */
import { useEffect, useRef, useState } from 'react';
import { PAGE_OVERLAYS } from '../idleClock';
import { claimRevealOnce, noteOneTimeDialogShown, oneTimeDialogShownThisLoad } from '../reveal';
import { sayTickRail, setTickRailShown, tickRailTipOffered, useTickRailTipOffered } from './tickRailPref';

export const TICK_RAIL_TIP_WORDS = {
  eyebrow: 'New',
  title: 'Jump between messages',
  line: 'Click a tick on the right to go to that message.',
  hide: 'Hide it',
  keep: 'Keep it',
} as const;

/** What a screen reader hears once, through the window's polite region. */
export const TICK_RAIL_TIP_SAID = `${TICK_RAIL_TIP_WORDS.eyebrow}: ${TICK_RAIL_TIP_WORDS.title}. ${TICK_RAIL_TIP_WORDS.line}`;

/** ms. A test shrinks them (and puts them back). */
export const TICK_RAIL_TIP_TIMES = {
  /** The rail on screen this long first, so the tip never pops up as the thread opens. */
  settleMs: 1500,
  /** Something open over the page: it looks again this often. */
  recheckMs: 500,
  /** The way out (a 120 ms fade), then it is gone from the DOM. */
  leaveMs: 130,
};

let spentThisLoad = false;
const pageKey = `rt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
/** A test starts each case as a fresh load. */
export function resetTickRailTipForTests(): void {
  spentThisLoad = false;
}

export type TickRailTipStage = 'none' | 'open' | 'leaving';

/** `ready`: this rail is drawn and shown with its ticks. */
export function useTickRailTip(ready: boolean) {
  const offered = useTickRailTipOffered();
  const [stage, setStage] = useState<TickRailTipStage>('none');
  const live = useRef(true);
  const readyRef = useRef(ready);
  readyRef.current = ready;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (!ready || !offered || spentThisLoad) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = () => {
      timer = null;
      if (spentThisLoad || !tickRailTipOffered() || !readyRef.current || oneTimeDialogShownThisLoad()) return;
      if (document.visibilityState === 'hidden' || document.querySelector(PAGE_OVERLAYS)) {
        timer = setTimeout(look, TICK_RAIL_TIP_TIMES.recheckMs);
        return;
      }
      spentThisLoad = true;
      void claimRevealOnce('ticks_tip', pageKey).then(
        (answer) => {
          if (!answer.show) return;
          // A yes with no rail to draw it on (the person left the thread, or a file opened beside it): not shown, so
          // not spent on this load. The next rail asks again with this page's key, which the Inbox answers yes again
          // without a new stamp (ticksTipClaim), and no other window can take it meanwhile.
          if (!live.current || !readyRef.current) {
            spentThisLoad = false;
            return;
          }
          noteOneTimeDialogShown();
          setStage('open');
          sayTickRail(TICK_RAIL_TIP_SAID);
        },
        () => {},
      );
    };
    timer = setTimeout(look, TICK_RAIL_TIP_TIMES.settleMs);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [ready, offered]);

  // The rail went (hidden, a file opened beside the thread): so does the tip.
  useEffect(() => {
    if (!ready && stage !== 'none') setStage('none');
  }, [ready, stage]);

  useEffect(() => {
    if (stage !== 'leaving') return;
    const timer = setTimeout(() => live.current && setStage('none'), TICK_RAIL_TIP_TIMES.leaveMs);
    return () => clearTimeout(timer);
  }, [stage]);

  const close = () => setStage((now) => (now === 'open' ? 'leaving' : now));
  return {
    stage,
    /** Keep it, Escape, a right-click on the rail: the rail stays. */
    keep: close,
    /** Hide it: the rail goes, in every window (the toast says how to bring it back). */
    hide: () => {
      close();
      setTickRailShown(false);
    },
  };
}
