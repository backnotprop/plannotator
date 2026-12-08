/**
 * The one-time offer of Work and decisions on the page (shared/inbox/reveals.ts `thread_pane`, an `ahead` offer: the
 * Inbox names who and when the line allows it; only the page sees the moment). Its moment: a thread open that would
 * fill the pane (paneOffer.ts: an agent step in progress, or a question or action item open for the person), read for
 * `REVEAL_TIMES.readMs` (5 s), with no reply box open, no field focused and nothing else over the page, the page
 * `pageAgeMs` (60 s) old and past the first-run screen. A question waiting in the thread does not hold it back, as it
 * holds every other one-time dialog: it is what the pane is for.
 *
 * "Turn it on" turns the switch on as Settings does (App's `toggleExperimental(true, 'thread_pane')`) and opens the
 * pane on the thread behind the dialog. Not now, Escape and a click outside are the line's Not now and change nothing
 * else. App calls this once, beside the other reveals, and draws `dialog`.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { inboxApi, type SettingsModel } from '../api';
import { listIntroHeldBack } from '../app/focus';
import { REVEAL_TIMES, useLineReveal, type LineRevealInput, type RevealArmed } from '../reveal';
import { isEditableTarget } from '../shortcuts/guards';
import { askPaneOpen, paneFillOf, usePaneFillVersion, useWatchPaneFill } from './paneOffer';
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
  /** Turn the switch on, as Settings does. */
  turnOn: () => unknown;
}

/** Something typed or open over the page: a dialog, a menu, a toast, a reply box, a focused field. Never an open question. */
export function workDecisionsIntroHeldBack(): boolean {
  if (listIntroHeldBack() || isEditableTarget(document.activeElement)) return true;
  return document.querySelector('.ib-pm-pos:not(.ib-zx-pos), [data-inbox-toast], .ib-rbox') !== null;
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
  // The thread open now, once it has been open `readMs`: read.
  const [read, setRead] = useState<string | null>(null);
  useEffect(() => {
    setRead(null);
    if (!thread || !armed) return;
    const timer = setTimeout(() => setRead(thread), REVEAL_TIMES.readMs);
    return () => clearTimeout(timer);
  }, [thread, armed]);
  const here = (threadId: string | null) => threadId !== null && threadId === input.revealAt.thread && paneFillOf(threadId) && workDecisionsIntroHolds(input.settings());
  const reveal = useLineReveal({
    id: 'thread_pane',
    due: armed && read !== null && read === thread && paneFillOf(thread),
    ...input.revealAt,
    heldBack: workDecisionsIntroHeldBack,
    // No leave: the moment is the thread itself, open and read (`atOnce` while `due` holds).
    leaveCounts: () => false,
    atOnce: true,
    mayClaim: (pageAge) => input.latch !== null && !input.firstRun && pageAge >= REVEAL_TIMES.pageAgeMs,
    holds: () => here(input.revealAt.thread),
  });
  const dialog =
    reveal.stage === 'open' ? (
      <WorkDecisionsIntro
        phone={input.phone}
        onClose={() => {
          void inboxApi.revealNotNow('thread_pane').catch(() => {});
          reveal.close();
        }}
        onTurnOn={() => {
          if (reveal.target) askPaneOpen(reveal.target);
          reveal.close();
          void input.turnOn();
        }}
      />
    ) : null;
  return { reveal, dialog };
}
