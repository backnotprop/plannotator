import { expect, test } from "bun:test";
import { inboxLateLine } from "./late-words";

const NOW = Date.parse("2026-12-25T02:06:05.000Z");

test("words that waited two hours or more say when they were written; newer ones say nothing", () => {
  expect(inboxLateLine("2026-12-25T00:06:06.000Z", NOW)).toBeNull();
  expect(inboxLateLine("2026-12-25T00:06:05.000Z", NOW)).toContain("written 2 hours ago, at 2026-12-25 00:06 UTC");
  expect(inboxLateLine("2026-12-23T06:07:19.000Z", NOW)).toContain("43 hours ago, at 2026-12-23 06:07 UTC");
  expect(inboxLateLine("2026-12-20T02:06:05.000Z", NOW)).toContain("5 days ago");
  expect(inboxLateLine("", NOW)).toBeNull();
});
