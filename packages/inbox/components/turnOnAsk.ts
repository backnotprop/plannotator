import { useCallback, useRef, useState } from 'react';
import type { TurnOnResult } from '../notify';

/** Where a notifications Turn on / Allow stands on this page: asking, or what came of it when it was not an answer the page shows by itself. */
export type TurnOnTried = 'asking' | 'no-answer' | 'unavailable' | null;

/**
 * One Turn on (the line above the list, Settings, the sound dialog): busy while the browser is asked, then the
 * outcome. Allowed or blocked clear it (the permission itself redraws the control); no answer or a failed ask stay
 * said. A second press while it asks is ignored.
 */
export function useTurnOnAsk(): [TurnOnTried, (ask: () => Promise<TurnOnResult | void> | void) => void] {
  const [tried, setTried] = useState<TurnOnTried>(null);
  const asking = useRef(false);
  const run = useCallback((ask: () => Promise<TurnOnResult | void> | void) => {
    if (asking.current) return;
    asking.current = true;
    setTried('asking');
    const done = (next: TurnOnTried) => {
      asking.current = false;
      setTried(next);
    };
    // Asked inside the click itself: a browser grants the prompt only to a press it can see.
    let asked: Promise<TurnOnResult | void> | void;
    try {
      asked = ask();
    } catch {
      done('unavailable');
      return;
    }
    void Promise.resolve(asked).then(
        (answer) => done(answer === 'default' ? 'no-answer' : answer === 'unavailable' ? 'unavailable' : null),
        () => done('unavailable'),
      );
  }, []);
  return [tried, run];
}

/**
 * What a Turn on that ended without an answer says. No answer yet is still waiting on the browser (its question may
 * sit in the address bar, and a later answer counts): the button asks again. Safari has no icon to point at, so it
 * names Safari's settings (the browser test is `blockedSteps`', notifyStatus.ts).
 */
export function turnOnTriedText(tried: 'no-answer' | 'unavailable', browser: string, host: string): string {
  if (tried === 'unavailable') return 'This browser cannot show notifications.';
  return browser === 'Safari'
    ? "Waiting for Safari. If you don't see its question, allow notifications for this site in Safari's settings."
    : `Waiting for ${browser}. If you don't see its question, allow notifications from the icon left of ${host} in the address bar.`;
}

/**
 * The tour's "notify me again" Turn on (thread/ThreadSlot.tsx): an Allow or a Block ends the tour's ask, whether it
 * comes in time or after the wait; no answer leaves the ask, which says so.
 */
export function turnOnForTour(turnOn: (onAnswer: (answer: NotificationPermission) => void) => Promise<TurnOnResult>, endAsk: () => void): Promise<TurnOnResult> {
  return turnOn((answer) => {
    if (answer === 'granted' || answer === 'denied') endAsk();
  });
}
