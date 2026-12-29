/** Old end times are read slowly: nothing after a start, a few a minute, the newest unread threads first, a failed one an hour later, nothing for an hour after a rate limit. */
import { expect, test } from "bun:test";
import type { InboxListRow, InboxThreadPull } from "@plannotator/core/inbox-types";
import { createInboxPullEnds, PULL_ENDS_AFTER_START_MS, PULL_ENDS_AT_ONCE, PULL_ENDS_RETRY_MS } from "./inbox-pull-ends";

/** Thread `i` has PR `i`; the later ones are newer. Thread 0 is read. */
function world(count: number, options: { fails?: number; limitedOnce?: boolean } = {}) {
  let now = 0;
  const asks: number[][] = [];
  const pulls = Array.from({ length: count }, (_, i) => ({ pull: `#${i}`, thread_id: `msg_${i}`, state: "merged" }) as InboxThreadPull);
  const rows = pulls.map((pull, i) => ({ thread_id: pull.thread_id, unread: i > 0, resolved_at: null, last_at: `2026-12-01T10:${String(i).padStart(2, "0")}:00.000Z` }) as InboxListRow);
  const ends = createInboxPullEnds({
    store: { allThreadPulls: () => pulls, listRows: () => rows } as never,
    states: {
      refresh: async (some: readonly InboxThreadPull[]) => {
        asks.push(some.map((pull) => Number(pull.pull.slice(1))));
        if (options.limitedOnce && asks.length === 1) return;
        for (const pull of some) if (Number(pull.pull.slice(1)) !== options.fails) pull.ended_at = "2026-12-01T09:00:00.000Z";
      },
      live: () => (options.limitedOnce && asks.length === 1 ? { problem: { code: "tool.rate_limited" } } : undefined),
    } as never,
    now: () => now,
  });
  ends.close();
  return { asks, tick: async (ms: number) => ((now += ms), await ends.tick()) };
}

test("a few at a time, minutes after the start, the newest threads first; one that failed again after an hour", async () => {
  const w = world(10, { fails: 9 });
  await w.tick(PULL_ENDS_AFTER_START_MS - 1);
  expect(w.asks).toEqual([]);
  for (let i = 0; i < 5; i++) await w.tick(60_000);
  expect(PULL_ENDS_AT_ONCE).toBe(6);
  expect(w.asks).toEqual([[9, 8, 7, 6, 5, 4], [3, 2, 1]]);
  await w.tick(PULL_ENDS_RETRY_MS);
  expect(w.asks.at(-1)).toEqual([9]);
});

test("GitHub's limit stops every read for an hour", async () => {
  const w = world(40, { limitedOnce: true });
  await w.tick(PULL_ENDS_AFTER_START_MS);
  for (let i = 0; i < 59; i++) await w.tick(60_000);
  expect(w.asks).toHaveLength(1);
  await w.tick(60_000);
  expect(w.asks).toHaveLength(2);
});
