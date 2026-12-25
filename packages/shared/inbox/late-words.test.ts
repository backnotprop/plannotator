import { expect, test } from "bun:test";
import { inboxWakeText } from "./connection";
import { inboxLateLine } from "./late-words";

const NOW = Date.parse("2026-12-25T02:06:05.000Z");

test("words that waited two hours or more say when they were written; newer ones say nothing", () => {
  expect(inboxLateLine("2026-12-25T00:06:06.000Z", NOW)).toBeNull();
  expect(inboxLateLine("2026-12-25T00:06:05.000Z", NOW)).toContain("written 2 hours ago, at 2026-12-25 00:06 UTC");
  expect(inboxLateLine("2026-12-23T06:07:19.000Z", NOW)).toContain("43 hours ago, at 2026-12-23 06:07 UTC");
  expect(inboxLateLine("2026-12-20T02:06:05.000Z", NOW)).toContain("5 days ago");
  expect(inboxLateLine("", NOW)).toBeNull();
});

test("the line stands above who wrote it, never in their words: the still open sentence is said once", () => {
  const open = "Still open: 1 question.";
  const command = { type: "reply" as const, id: "msg_1", subject: "Ship it?", thread_id: "msg_0", body: `Go on.\n\n${open}`, context: { messages: 2, open_questions: 1, open_actions: 0, still_open_line: open, still_open_at: 8 } };
  const late = inboxLateLine("2026-12-23T06:07:19.000Z", NOW)!;
  const [first, ...rest] = inboxWakeText(command, NOW).split("\n");
  expect(inboxWakeText({ ...command, late }, NOW)).toBe([first, late, ...rest].join("\n"));
  expect(inboxWakeText({ ...command, late }, NOW)).not.toContain(open);
  expect(inboxWakeText({ ...command, moved: true, notice: "From the coordinator.", late }, NOW).split("\n").slice(1, 3)).toEqual([late, "From the coordinator."]);
});
