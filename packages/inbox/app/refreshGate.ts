/**
 * Click Inbox to refresh, one read at a time (App.tsx `refreshInbox`): a click while a refresh reads waits for it (a
 * second read would light nothing and take the first one's light). Every click first nudges the live stream
 * (sharedEvents.ts `nudgeInboxEvents`), even while a read is out: a read held on a dead connection must not keep a
 * stream that missed a heartbeat from opening again.
 */
export function refreshGate<A extends unknown[]>(nudge: () => void, run: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  let reading = false;
  return async (...args) => {
    nudge();
    if (reading) return;
    reading = true;
    try {
      await run(...args);
    } finally {
      reading = false;
    }
  };
}
