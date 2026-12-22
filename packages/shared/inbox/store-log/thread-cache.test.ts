/** The thread cache's order and idle time follow reads too, not only writes: a thread read often never leaves first. */
import { expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxThreadCache, type InboxThreadCacheLimits } from "./thread-cache";

/** One message per thread, `T:1` in thread `T`; every read of a thread from its lines is counted. */
function cacheOf(limits: Partial<InboxThreadCacheLimits>, now?: () => number) {
  const reads: string[] = [];
  const cache = new InboxThreadCache(
    {
      threadOf: (_kind, id) => id.split(":")[0],
      read: (threadId, put) => {
        reads.push(threadId);
        put("message", `${threadId}:1`, { id: `${threadId}:1`, thread_id: threadId } as InboxMessage, 10);
      },
      pinned: () => false,
    },
    { maxThreads: Number.POSITIVE_INFINITY, maxBytes: Number.POSITIVE_INFINITY, idleMs: Number.POSITIVE_INFINITY, ...limits },
    now,
  );
  return { cache, reads };
}

test("reading A again makes B the least recently used: A, B, A, C evicts B and keeps A", () => {
  const { cache, reads } = cacheOf({ maxThreads: 2 });
  for (const thread of ["A", "B", "A", "C", "A"]) cache.messages.get(`${thread}:1`);
  expect([cache.state("A"), cache.state("B"), cache.state("C")]).toEqual(["resident", "absent", "resident"]);
  expect(reads).toEqual(["A", "B", "C"]);
});

test("a thread read every 50 ms stays through an idle sweep of 150 ms; one left alone goes", () => {
  let clock = 0;
  const { cache, reads } = cacheOf({ idleMs: 150 }, () => clock);
  cache.messages.get("A:1");
  cache.messages.get("B:1");
  for (let i = 0; i < 6; i++) {
    clock += 50;
    cache.messages.get("A:1");
    cache.sweep();
  }
  expect([cache.state("A"), cache.state("B")]).toEqual(["resident", "absent"]);
  expect(reads).toEqual(["A", "B"]);
});
