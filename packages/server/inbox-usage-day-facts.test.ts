/**
 * The usage report's day facts from the per-day counts (usage-days.ts) against main's walk of every message
 * (tests/helpers/usage-facts-walk.ts), on a generated Inbox, every day it spans: the same facts with every thread
 * held and with the data opened again one thread at a time, and that second store reads no thread back.
 */
import { afterAll, expect, test } from "bun:test";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxSavedIndex } from "@plannotator/shared/inbox/store-log/saved-index-bun";
import { USAGE_MAX_DAYS_BACK } from "@plannotator/core/usage-metrics";
import { keptAgainstToday } from "../shared/inbox/store-log/kept-check";
import { everyThreadWorld, withReads } from "../../tests/helpers/every-thread-world";
import { walkUsageFacts } from "../../tests/helpers/usage-facts-walk";
import { inboxUsageFacts } from "./inbox-usage-facts";

const w = everyThreadWorld();
afterAll(() => w.remove());

const deps = { config: () => ({}), links: () => [], devices: () => [], env: {}, platform: "darwin" as const, budgetMs: Number.POSITIVE_INFINITY };
const sorted = (facts: Record<string, number>) => Object.entries(facts).sort(([a], [b]) => a.localeCompare(b));

test("every day's facts are the walk's, held and read back, and the read-back store reads no thread", () => {
  const messages = [...w.store.streamMessages()];
  const times = messages.flatMap((m) => [m.created_at, m.resolved_at ?? ""]).filter((t) => t).sort();
  const first = Date.parse(`${times[0]!.slice(0, 10)}T00:00:00Z`);
  const last = Date.parse(`${times.at(-1)!.slice(0, 10)}T00:00:00Z`) + 9 * 86_400_000;
  const days: string[] = [];
  for (let at = first - 86_400_000; at <= last; at += 86_400_000) days.push(new Date(at).toISOString().slice(0, 10));
  const evicted = w.evicted();
  const reaskThreads = new Set(messages.filter((m) => m.author.kind === "person" && (m.reask?.length ?? 0) > 0).map((m) => m.thread_id));
  let busy = 0;
  for (const day of days) {
    const walked = sorted(walkUsageFacts(day, { ...deps, store: w.store }));
    expect(sorted(inboxUsageFacts(day, { ...deps, store: w.store }))).toEqual(walked);
    const { value, reads } = withReads(evicted, () => inboxUsageFacts(day, { ...deps, store: evicted }));
    expect(sorted(value)).toEqual(walked);
    // Only a waiting thread with a Re-ask note is read (its note's rule reads the live sessions at the time).
    expect(reads).toBeLessThanOrEqual(reaskThreads.size);
    if (walked.some(([path, n]) => path === "inbox.threads.active" && n > 0)) busy++;
  }
  expect(busy).toBeGreaterThan(5);
});

test("opened later, from the files or from an index saved before, every day a report asks is the walk's", () => {
  const times = [...w.store.streamMessages()].map((m) => m.created_at).sort();
  expect(InboxStore.saveIndexFromFiles(w.dataDir, inboxSavedIndex, { now: w.now }).error).toBeNull();
  const held = { maxThreads: Infinity, maxBytes: Infinity, idleMs: Infinity };
  const lastDay = Date.parse(`${times.at(-1)!.slice(0, 10)}T00:00:00Z`);
  for (const after of [4, 7, 10]) {
    const at = lastDay + after * 86_400_000 + 12 * 3_600_000;
    const later = InboxStore.open(w.dataDir, { now: () => new Date(at), threadCache: held });
    // Some of the world's messages are before the counts' first day.
    expect(later.kept().indexes.usageDays.countsFrom > times[0]!.slice(0, 10)).toBe(true);
    const fromIndex = InboxStore.open(w.dataDir, { now: () => new Date(at), threadCache: held, savedIndex: inboxSavedIndex });
    expect(fromIndex.indexStatus().restored).toBe(true);
    // One thread in memory at a time: each is counted as it leaves, and a later line of it reads it back.
    const leaving = InboxStore.open(w.dataDir, { now: () => new Date(at), threadCache: { maxThreads: 1, maxBytes: 0, idleMs: 0 } });
    const { kept, today } = keptAgainstToday(leaving);
    expect(kept.usageDays).toEqual(today.usageDays);
    expect(kept.usageFirstAgent).toEqual(today.usageFirstAgent);
    for (let back = 0; back <= USAGE_MAX_DAYS_BACK; back++) {
      const day = new Date(at - back * 86_400_000).toISOString().slice(0, 10);
      const walked = sorted(walkUsageFacts(day, { ...deps, store: w.store }));
      expect(sorted(inboxUsageFacts(day, { ...deps, store: later }))).toEqual(walked);
      expect(sorted(inboxUsageFacts(day, { ...deps, store: fromIndex }))).toEqual(walked);
      expect(sorted(inboxUsageFacts(day, { ...deps, store: leaving }))).toEqual(walked);
    }
  }
});
