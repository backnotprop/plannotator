/**
 * A coordinator's batch and its pace (coordinator-batch.ts). What regresses if one fails: a wake that grows with the
 * number of threads; a question that stops an agent left out behind a hundred finished ones; eight threads with one
 * cause taking every line; an event marked as shown that was only counted; a burst of failures that wakes it every
 * minute for hours; a merge that wakes it alone.
 */
import { describe, expect, test } from "bun:test";
import { batchCauses, batchDue, batchGap, coordinatorBatch, COORDINATOR_BATCH_FULL_GAP_MS, COORDINATOR_BATCH_GAP_MS, COORDINATOR_BATCH_LINES, nextBatchPace } from "./coordinator-batch";
import { itemRows } from "./coordinator-item-rows";
import type { CoordinatorItem, CoordinatorItemKind } from "./coordinator-items";

const MIN = 60_000;
const NOW = Date.parse("2026-12-15T15:15:00Z");
const item = (n: number, kind: CoordinatorItemKind, more: Partial<CoordinatorItem> = {}): CoordinatorItem => ({ n, kind, at: NOW - 3 * MIN, thread: `msg_${n}`, key: `k${n}`, name: `Work ${n}`, project: ["web", "api", "billing"][n % 3]!, agent: "Codex", detail: "", state: "new", ...more });
const made = (items: CoordinatorItem[], older = 0) =>
  coordinatorBatch({ rows: itemRows(items), events: items.length, older, since: "15:10", now: NOW, waits: (i) => (i.kind === "question" || i.kind === "blocked" ? { on: "you", since: null } : null), place: () => null });
const long = "word ".repeat(60);

describe("what a batch says", () => {
  test("ten events or two thousand: the same size, and nothing that stops work left out behind what finished", () => {
    const many = Array.from({ length: 2000 }, (_, i) => item(i + 1, i === 1990 ? "blocked" : i === 1500 ? "failed" : i % 20 === 0 ? "question" : "finished", { detail: long, said: long, name: long }));
    const { body, shown, full } = made(many, 41);
    expect(body.length).toBeLessThan(2_400);
    expect(full).toBe(true);
    expect(body).toContain("i1991 blocked");
    expect(body).toContain("i1501 failed");
    expect(body).toContain("Batch since 15:10: 2,000 threads, 2,000 new events. 1 blocked, ");
    expect(body).toContain("41 older threads not handled.");
    // Every thread is in the counts: the shown ones and the rest are the whole.
    const rest = /Not shown: (.*?)\. By project/.exec(body)![1]!.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g)!.map(Number).reduce((a, b) => a + b, 0);
    expect(rest + shown.length).toBe(2000);
  });

  test("a kind with many does not push the others out, and a short batch shows every thread and is not full", () => {
    const { shown } = made([...Array.from({ length: 30 }, (_, i) => item(i + 1, "question")), item(50, "report"), item(51, "silent"), item(52, "finished")]);
    expect(shown).toHaveLength(COORDINATOR_BATCH_LINES);
    expect(shown).toEqual(expect.arrayContaining([50, 51, 52]));
    const short = made([item(1, "finished"), item(2, "merged")]);
    expect([short.full, short.shown, short.body.includes("Not shown")]).toEqual([false, [1, 2], false]);
  });

  test("threads that failed with the same words are one line; only that failure counts as shown", () => {
    const cause = "You've hit your usage limit. Resets at 3pm.";
    const failed = Array.from({ length: 12 }, (_, i) => item(i + 1, "failed", { detail: cause }));
    const { body, shown, threads } = made([item(90, "report", { thread: "msg_5", said: "I pushed the key." }), ...failed, item(40, "finished")]);
    expect(body.split("\n").filter((line) => line.includes("usage limit"))).toHaveLength(1);
    expect(body).toContain("11 more failed with the same words (");
    expect(body).toContain(`inbox --text "You've hit your usage limit. Resets at 3pm."`);
    expect(threads).toHaveLength(13);
    expect(shown).not.toContain(90);
  });
});

describe("when it goes", () => {
  test("a merge, passing checks, an opened PR and the person's own words make none go", () => {
    expect(batchCauses([item(1, "merged"), item(2, "passing"), item(3, "opened"), item(4, "answered"), item(5, "person"), item(6, "report")]).map((i) => i.n)).toEqual([6]);
  });

  test("5 minutes after the last one, a minute after the first news of a quiet stretch; 10 minutes once batches keep coming full, and 5 again after one that is not", () => {
    let pace = { full: 0, early: 0 };
    expect(batchDue({ last: NOW, first: NOW + MIN, urgent: false, pace })).toBe(NOW + COORDINATOR_BATCH_GAP_MS);
    expect(batchDue({ last: NOW, first: NOW + 60 * MIN, urgent: false, pace })).toBe(NOW + 61 * MIN);
    pace = nextBatchPace(pace, { full: true, urgent: false, since: COORDINATOR_BATCH_GAP_MS });
    expect(batchGap(pace)).toBe(COORDINATOR_BATCH_GAP_MS);
    pace = nextBatchPace(pace, { full: true, urgent: false, since: COORDINATOR_BATCH_GAP_MS });
    expect(batchGap(pace)).toBe(COORDINATOR_BATCH_FULL_GAP_MS);
    expect(batchGap(nextBatchPace(pace, { full: false, urgent: false, since: COORDINATOR_BATCH_FULL_GAP_MS }))).toBe(COORDINATOR_BATCH_GAP_MS);
  });

  test("an agent that cannot go on breaks the gap, but a stream of them comes down to the gap's own pace, and a quiet stretch starts anew", () => {
    let pace = { full: 0, early: 0 };
    let at = NOW;
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const next = batchDue({ last: at, first: at, urgent: true, pace });
      waits.push((next - at) / MIN);
      pace = nextBatchPace(pace, { full: false, urgent: true, since: next - at });
      at = next;
    }
    expect(waits).toEqual([1, 2, 4, 5, 5, 5]);
    pace = nextBatchPace(pace, { full: false, urgent: true, since: 30 * MIN });
    expect(batchDue({ last: at, first: at, urgent: true, pace })).toBe(at + 2 * MIN);
  });
});
