import { expect, test } from "bun:test";
import type { InboxListRow, InboxRankedThread } from "./inbox-types";
import { inboxRankingWithoutMarks, inboxRowWithoutMark } from "./inbox-priority";

const item = (thread_id: string, urgency: InboxRankedThread["urgency"], more: Partial<InboxRankedThread> = {}): InboxRankedThread => ({ thread_id, name: thread_id, project: "api", since: "2026-12-20T10:00:00.000Z", why: "holds up the release", urgency, blocks: [], blocked_by: [], by: { session: "ses_a" }, ...more });
const MARK = { pinned: true, by_person: true };
const mark = (thread_id: string): InboxRankedThread => ({ ...MARK, thread_id, name: thread_id, project: "api", since: "2026-12-01T10:00:00.000Z", why: null, urgency: null, blocks: [], blocked_by: [] });

test("an older computer's ranking: a mark alone goes, a marked item keeps its reasons and falls to its own place", () => {
  const read = inboxRankingWithoutMarks([mark("only marked"), { ...item("both", "low"), ...MARK }, item("urgent", "urgent"), item("wide", "high", { blocks: ["a", "b"] }), item("older", "high", { since: "2026-12-19T10:00:00.000Z" })]);
  expect(read.map((r) => r.thread_id)).toEqual(["urgent", "wide", "older", "both"]);
  expect(read.at(-1)).toMatchObject(item("both", "low"));
});

test("a ranking with no marks is unchanged; one that says only who ranked it stays, last", () => {
  const ranking = [item("a", "urgent"), item("b", "medium"), item("c", null, { why: null })];
  expect(inboxRankingWithoutMarks(ranking)).toEqual(ranking);
});

test("one the person added stays, with no reason of an agent's, and sorts as medium: under high, over low", () => {
  const added = { ...item("mine", null, { why: null, added: "2026-12-21T10:00:00.000Z" }), by: undefined };
  const read = inboxRankingWithoutMarks([item("low", "low"), added, item("high", "high"), item("blocks more", "medium", { blocks: ["x"] }), { ...mark("old") }]);
  expect(read.map((r) => r.thread_id)).toEqual(["high", "blocks more", "mine", "low"]);
});

test("a row loses its mark, and its place in the ranking when only the mark gave it one", () => {
  const row = (more: object) => ({ thread_id: "a", ...more }) as unknown as InboxListRow;
  const marked = { priority: { person: true, at: "2026-12-01T10:00:00.000Z", ask: null }, ranked: true };
  expect(inboxRowWithoutMark(row(marked), new Set())).toEqual(row({ priority: null }));
  expect(inboxRowWithoutMark(row(marked), new Set(["a"]))).toEqual(row({ priority: null, ranked: true }));
  const clean = row({ priority: null, ranked: true });
  expect(inboxRowWithoutMark(clean, new Set(["a"]))).toBe(clean);
  // An Inbox that never kept Priority says nothing of it, and still does not.
  expect("priority" in inboxRowWithoutMark(row({}), null)).toBe(false);
});
