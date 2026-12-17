/**
 * The health answer's `timers` (inbox-perf.ts `inboxTimerStats`): every named section is counted whether or not the
 * debug log is on, so what keeps an idle Inbox busy can be read from the running server.
 */
import { expect, test } from "bun:test";
import { INBOX_TIMER_STATS_MINUTES, inboxTimerStats, runningLoopWatches, syncSection } from "./inbox-perf";

test("a section's runs are counted with the debug log off, and leave the answer after the last minutes", () => {
  expect(runningLoopWatches()).toBe(0);
  const name = `timer:test-${crypto.randomUUID()}`;
  const before = Date.now();
  for (let i = 0; i < 3; i++) syncSection(name, () => i);
  const now = inboxTimerStats(before).find((one) => one.name === name);
  expect(now?.runs).toBe(3);
  expect(now?.ms).toBeGreaterThanOrEqual(0);
  expect(now?.max_ms).toBeGreaterThanOrEqual(0);
  const later = inboxTimerStats(before + (INBOX_TIMER_STATS_MINUTES + 1) * 60_000).find((one) => one.name === name);
  expect(later).toBeUndefined();
});
