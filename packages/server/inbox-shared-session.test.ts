import { expect, test } from "bun:test";
import { createSharedSessions } from "./inbox-shared-session";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-17T12:00:00Z");
const row = (thread_id: string, ago: number, resolved = false) => ({ thread_id, last_at: new Date(NOW - ago).toISOString(), resolved_at: resolved ? new Date(NOW).toISOString() : null });

test("only another open thread of the last days takes the line out; a coordinator's own chat always keeps it", () => {
  let wrote = [row("harbor", 0)];
  let asked: string[] = [];
  let now = NOW;
  const shared = createSharedSessions({ wrote: () => wrote, asked: () => asked, ownChat: (thread) => thread === "desk", now: () => now });
  expect(shared.elsewhere(["s"], "harbor")).toBe(false);

  // Archived, or quiet for longer than the last days: it does not count.
  wrote = [row("harbor", 0), row("fern-api", 0, true), row("quill-docs", 4 * DAY)];
  now += 60_000;
  expect(shared.elsewhere(["s"], "harbor")).toBe(false);

  // Asked in another thread, or written in one: the line goes, in every thread of the session but a coordinator's chat.
  asked = ["fern-api"];
  now += 60_000;
  expect(shared.elsewhere(["s"], "harbor")).toBe(true);
  expect(shared.elsewhere(["s"], "desk")).toBe(false);
  asked = [];
  wrote = [row("harbor", 0), row("quill-docs", DAY)];
  now += 60_000;
  expect(shared.elsewhere(["other", "s"], "harbor")).toBe(true);
});
