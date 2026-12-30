/**
 * Click Inbox to refresh, one read at a time (App.tsx `refreshInbox`): a click while a refresh reads waits for it (a
 * second read would light nothing and take the first one's light). Every click runs `press` first, even while a read
 * is out: it draws what the window already holds, and nudges the live stream (sharedEvents.ts `nudgeInboxEvents`), as
 * a read held on a dead connection must not keep a stream that missed a heartbeat from opening again.
 */
export function refreshGate<A extends unknown[]>(press: (...args: A) => void, run: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  let reading = false;
  return async (...args) => {
    press(...args);
    if (reading) return;
    reading = true;
    try {
      await run(...args);
    } finally {
      reading = false;
    }
  };
}
