import { THREAD_READ_RETRY_MS } from '../app/constants';
import { machineAway } from '../data/machineStates';
import { machineOf } from '../inboxUrl';

/**
 * How long a failed read of a linked machine's thread waits before it is tried again while that machine is away
 * (asleep, connecting, out of date): each such read costs that machine's link a poke and up to 5 s on the server
 * (`MACHINE_AWAY_THREAD_WAIT_MS`), so it backs off to once a minute instead of THREAD_READ_RETRY_MS's every 5 s for as
 * long as the thread stays open. A `machines` frame saying that machine is online again reads it at once
 * (paneReads.ts `machineBack`), so the minute is only a floor for a frame that never came.
 */
export const AWAY_RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;

/** The wait before attempt `attempt + 1` of a read of `threadId` that failed. */
export function retryWait(threadId: string, attempt: number): number {
  const machine = machineOf(threadId);
  const ladder: readonly number[] = machine && machineAway(machine) ? AWAY_RETRY_MS : THREAD_READ_RETRY_MS;
  return ladder[Math.min(attempt, ladder.length - 1)]!;
}
