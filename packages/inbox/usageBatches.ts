/**
 * Whether the window's usage batch (usageApi.ts `countUsage`, `POST /api/inbox/usage/count`) is sent. Always on in
 * the window; only tests turn it off.
 *
 * The DOM test preload (packages/ui/test-setup/happy-dom.ts) turns it off. The batch goes about five seconds after the
 * list is shown or the window takes focus, by timing, not by anything a test did, so a test that reads its own requests
 * ("the last POST is mark-unread") could find the batch in their place. A test about the batch itself turns it back on,
 * and off again after. The counts are still kept (usageApi.ts `usageCountsWaitingForTests`); only the send is dropped.
 *
 * No imports: the preload loads this file alone, never the window's API client.
 */
let sent = true;

/** Whether a batch goes out (usageApi.ts `send`). */
export const usageBatchesSent = (): boolean => sent;

/** Tests only: send the window's usage batches (`true`), or drop each one unsent (`false`). */
export function sendUsageBatchesForTests(on: boolean): void {
  sent = on;
}
