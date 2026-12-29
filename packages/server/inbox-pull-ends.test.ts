/** Old end times are read slowly: nothing after a start, a few a minute, unread threads only, each once, none after a rate limit. */
import { expect, test } from "bun:test";
import type { InboxListRow, InboxThreadPull } from "@plannotator/core/inbox-types";
import { createInboxPullEnds, PULL_ENDS_AFTER_START_MS, PULL_ENDS_AT_ONCE } from "./inbox-pull-ends";

function world(count: number, limitedAt = Infinity) {
  let now = 0;
  const asks: string[][] = [];
  const pulls = Array.from({ length: count }, (_, i) => ({ pull: `github.com/acme/harbor#${i}`, thread_id: i === 0 ? "msg_read" : "msg_unread", state: "merged" }) as InboxThreadPull);
  const rows = [{ thread_id: "msg_read", unread: false, resolved_at: null }, { thread_id: "msg_unread", unread: true, resolved_at: null }] as InboxListRow[];
  const ends = createInboxPullEnds({
    store: { allThreadPulls: () => pulls, listRows: () => rows } as never,
    states: { refresh: async (some: readonly InboxThreadPull[]) => void asks.push(some.map((p) => p.pull)), live: () => (asks.length >= limitedAt ? { problem: { code: "tool.rate_limited" } } : undefined) } as never,
    now: () => now,
  });
  ends.close();
  return { asks, tick: async (ms: number) => ((now += ms), await ends.tick()) };
}

test("a few at a time, minutes after the start, each once", async () => {
  const w = world(10);
  await w.tick(PULL_ENDS_AFTER_START_MS - 1);
  expect(w.asks).toEqual([]);
  for (let i = 0; i < 5; i++) await w.tick(60_000);
  expect(w.asks.map((some) => some.length)).toEqual([PULL_ENDS_AT_ONCE, 9 - PULL_ENDS_AT_ONCE]);
  expect(w.asks.flat()).not.toContain("github.com/acme/harbor#0");
});

test("GitHub's limit ends it for this run", async () => {
  const w = world(40, 1);
  for (let i = 0; i < 5; i++) await w.tick(PULL_ENDS_AFTER_START_MS);
  expect(w.asks).toHaveLength(1);
});
