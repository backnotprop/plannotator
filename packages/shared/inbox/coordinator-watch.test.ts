/**
 * The watch's words (coordinator-watch-words.ts): each line in the plan's form (WORDS-DRAFT v1 §3a, §3b, v2 §3c, §5),
 * third-party text quoted, and the bounds. What regresses if one fails: a note that tells a coordinator "finished" for a
 * turn that ended, a digest whose head line no longer picks its notice, a recap whose counts leave a thread out, a
 * duration the commands misread.
 */
import { describe, expect, test } from "bun:test";
import {
  COORDINATOR_DIGEST_NOTICE,
  COORDINATOR_REMINDER_NOTICE,
  COORDINATOR_WATCH_NOTE_LINES,
  COORDINATOR_WATCH_NOTICE,
  coordinatorDigest,
  coordinatorDuration,
  coordinatorDurationWords,
  coordinatorRecap,
  coordinatorReminderLine,
  coordinatorWatchLine,
  coordinatorWatchNote,
  coordinatorWatchNoticeOf,
} from "./coordinator-watch-words";

const quill = { id: "msg_01QUILL", name: "Fix broken links in the guides", agent: "Claude Code", project: "quill-docs", steps: { done: 4, total: 5 } };

describe("the change note", () => {
  test("each kind in the plan's form; finished says what says so", () => {
    expect(coordinatorWatchLine(quill, { kind: "finished", said: "PR #212 merged" })).toBe('Finished: "Fix broken links in the guides" (Claude Code in quill-docs, msg_01QUILL). PR #212 merged.');
    expect(coordinatorWatchLine(quill, { kind: "stale" })).toBe('Not moving: "Fix broken links in the guides" (Claude Code in quill-docs, msg_01QUILL). Nothing new for 3 h, steps 4/5.');
    expect(coordinatorWatchLine({ ...quill, project: 'x" (y)' }, { kind: "failed", why: 'codex said "no"\nretry' })).toBe('Failed: "Fix broken links in the guides" (Claude Code in x y, msg_01QUILL). "codex said \\"no\\" retry"');
  });

  test("past its lines, one overflow line; the closing line last", () => {
    const body = coordinatorWatchNote(Array.from({ length: COORDINATOR_WATCH_NOTE_LINES + 3 }, (_, i) => `line ${i}`));
    expect(body.split("\n")).toHaveLength(COORDINATOR_WATCH_NOTE_LINES + 3);
    expect(body).toContain("And 3 more: plannotator inbox coordinator list");
    expect(body.endsWith("· help: plannotator inbox coordinator --help]")).toBe(true);
    expect(coordinatorWatchNoticeOf(body)).toBe(COORDINATOR_WATCH_NOTICE);
  });
});

test("a digest: its head line picks its notice; changed threads first; nothing changed says so", () => {
  const base = { state: "working", pr: null, question: null, last_word: "20 min", line: null, wonder: null };
  const body = coordinatorDigest({ since: "09:15", last_here: "15 h", threads: [{ ...base, thread: { ...quill, id: "msg_A" }, changed: null }, { ...base, thread: quill, state: "merged", pr: "#212 merged", changed: "finished", line: { text: "PR open", age: "3 h" } }] });
  const [head, first, second] = body.split("\n");
  expect(head).toBe("2 open threads, 1 changed since 09:15. The person was last here 15 h ago and has not seen 1 of the changes.");
  expect(first).toBe('msg_01QUILL "Fix broken links in the guides": merged, Claude Code in quill-docs, steps 4/5, PR #212 merged, last word 20 min ago. Your line, 3 h old: "PR open". Changed: finished.');
  expect(second).toEndWith("Changed: nothing.");
  expect(coordinatorWatchNoticeOf(body)).toBe(COORDINATOR_DIGEST_NOTICE);
});

test("a reminder's line, and its notice", () => {
  const line = coordinatorReminderLine({ id: "rem_7k2", note: "tell Charlie the links fix is out", hit: { thread: quill, detail: "had #212 merged" }, at: null });
  expect(line).toBe('Reminder rem_7k2: "Fix broken links in the guides" (msg_01QUILL) had #212 merged. Your note: tell Charlie the links fix is out.');
  expect(coordinatorWatchNoticeOf(line)).toBe(COORDINATOR_REMINDER_NOTICE);
});

test("the recap counts every thread and its reminders", () => {
  expect(coordinatorRecap({ states: ["needs_person", "needs_person", "stuck", "unknown"], started: { open: 4, limit: 6 }, reminders: 2 })).toBe(
    "[Threads you coordinate now: 2 need the person, 1 stuck, 0 working, 0 in review, 0 merged or shipped, 1 not known. 4 of 6 started threads open. 2 reminders set. Each one: plannotator inbox coordinator list]",
  );
  expect(coordinatorRecap({ states: [], started: { open: 0, limit: 6 }, reminders: 1 })).toBe("[Threads you coordinate now: none open. 0 of 6 started threads open. 1 reminder set.]");
});

test("durations as the commands take and print them", () => {
  expect([coordinatorDuration("90s"), coordinatorDuration("45m"), coordinatorDuration("3h"), coordinatorDuration("2d"), coordinatorDuration("3 h"), coordinatorDuration("-1m")]).toEqual([90_000, 2_700_000, 10_800_000, 172_800_000, null, null]);
  expect([coordinatorDurationWords(1_800_000), coordinatorDurationWords(7_200_000), coordinatorDurationWords(90_000)]).toEqual(["30m", "2h", "90s"]);
});
