/**
 * The one-time offer of Work and decisions on the page (shared/inbox/reveals.ts `thread_pane`, an `ahead` offer: the
 * Inbox names who and when the line allows it; only the page sees the moment). Its moment: a thread open that would
 * fill the pane (paneOffer.ts: an agent step in progress, or a question or action item open for the person), and the
 * page idle on it (idleClock.ts, the clock the other one-time dialogs' idle moment uses: nothing moved, clicked, typed,
 * scrolled or touched for its 20 s, the tab in front), the page `pageAgeMs` (60 s) old and past the first-run screen.
 * It opens only while the page is still idle, so never under a pointer, a key or a scroll in progress.
 *
 * Held back (`workDecisionsIntroHeldBack`) while the person is in the middle of something: a reply box open, a field
 * or a question card's control focused (a choice, a radio, a checkbox), a choice picked in the thread and not sent or
 * a permission prompt waiting there (paneOffer.ts `paneHeldOf`), anything over the page (a dialog, a menu, a popover,
 * a toast, the tour). An open question nobody has touched does not hold it back, as it holds every other one-time
 * dialog: it is what the pane is for.
 *
 * "Turn it on" is every reveal's (revealTurnOn.ts via App's `turnOnFromReveal('thread_pane', …)`: the switch on at
 * once, back off with the "isn't on … Open Settings" toast when the save fails) and opens the pane on the thread open
 * when it is pressed. Not now, Escape and a click outside are the line's Not now and change nothing else. App calls
 * this once, beside the other reveals, and draws `dialog`.
 */
import { useRef, type ReactNode } from 'react';
import { inboxApi, type SettingsModel } from '../api';
import { listIntroHeldBack } from '../app/focus';
import { pageBusy, useIdleClock } from '../idleClock';
import { REVEAL_TIMES, useLineReveal, type LineRevealInput, type RevealArmed } from '../reveal';
import { isEditableTarget } from '../shortcuts/guards';
import { askPaneOpen, paneFillOf, paneHeldOf, usePaneFillVersion, useWatchPaneFill } from './paneOffer';
import { WorkDecisionsIntro } from './WorkDecisionsIntro';

type RevealAt = Pick<LineRevealInput, 'blocked' | 'rows' | 'toast' | 'thread' | 'clear' | 'place'>;

export interface WorkDecisionsIntroInput {
  /** What this load arms of the line (App's `lineLatch`): the offer is `next`, or in `ahead`. */
  latch: Pick<RevealArmed, 'next' | 'ahead'> | null;
  /** The reveals' shared inputs (App's `revealAt`); its `heldBack` is not used (it holds back on an open question). */
  revealAt: RevealAt;
  firstRun: boolean;
  phone: boolean;
  /** The settings as they are now (the switch). */
  settings: () => Pick<SettingsModel, 'experimental'> | null;
  /** Turn the switch on as a reveal does (App's `turnOnFromReveal('thread_pane', close)`): it calls `close` first. */
  turnOn: (close: () => void) => unknown;
}

/**
 * The person is in the middle of something: a dialog, menu, popover or toast over the page, a reply box open, a field
 * or a question card's control focused, or, in `thread`, a choice picked and not sent or a permission prompt waiting.
 * Never an open question alone.
 */
export function workDecisionsIntroHeldBack(thread: string | null): boolean {
  const active = document.activeElement;
  if (listIntroHeldBack() || pageBusy() || isEditableTarget(active) || active?.closest('[data-question-key]') || paneHeldOf(thread)) return true;
  return document.querySelector('.ib-pm-pos:not(.ib-zx-pos), [data-inbox-toast], .ib-rbox:not([hidden])') !== null;
}

/** Still worth offering: the switch is off and no environment variable decides it. */
export function workDecisionsIntroHolds(settings: Pick<SettingsModel, 'experimental'> | null): boolean {
  const value = settings?.experimental?.thread_pane;
  return !!value && !value.on && value.env === null;
}

export function useWorkDecisionsIntro(input: WorkDecisionsIntroInput): { reveal: ReturnType<typeof useLineReveal>; dialog: ReactNode } {
  const armed = input.latch !== null && (input.latch.next === 'thread_pane' || input.latch.ahead.includes('thread_pane'));
  useWatchPaneFill(armed);
  usePaneFillVersion();
  const thread = input.revealAt.thread;
  const heldBack = () => workDecisionsIntroHeldBack(input.revealAt.thread);
  // Its own count of the shared idle clock: App's holds on an open question, which this offer must not.
  const idle = useIdleClock({ enabled: armed && thread !== null, busy: () => !input.revealAt.clear || heldBack() });
  const claimed = useRef(false);
  const here = (threadId: string | null) => threadId !== null && threadId === input.revealAt.thread && paneFillOf(threadId) && workDecisionsIntroHolds(input.settings());
  const reveal = useLineReveal({
    id: 'thread_pane',
    due: armed && paneFillOf(thread),
    ...input.revealAt,
    // Claimed only while the page is idle and nothing is in hand. Once claimed (recorded as shown), it opens as soon as
    // nothing is in hand: asking for a new idle spell there could lose the offer to a thread change.
    heldBack: () => (!claimed.current && !idle) || heldBack(),
    // No leave: the moment is the page idle on the thread itself.
    leaveCounts: () => false,
    idle,
    idleCounts: (threadId) => threadId !== null && paneFillOf(threadId),
    mayClaim: (pageAge) => input.latch !== null && !input.firstRun && pageAge >= REVEAL_TIMES.pageAgeMs,
    holds: () => here(input.revealAt.thread),
  });
  claimed.current = reveal.stage === 'claimed';
  const dialog =
    reveal.stage === 'open' ? (
      <WorkDecisionsIntro
        phone={input.phone}
        onClose={() => {
          void inboxApi.revealNotNow('thread_pane').catch(() => {});
          reveal.close();
        }}
        onTurnOn={() => {
          // The thread open now, not the one the moment came from: the person may have moved on while it waited.
          if (input.revealAt.thread) askPaneOpen(input.revealAt.thread);
          void input.turnOn(reveal.close);
        }}
      />
    ) : null;
  return { reveal, dialog };
}
