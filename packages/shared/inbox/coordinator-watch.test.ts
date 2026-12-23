/**
 * The watch's words (coordinator-watch-words.ts): each line in the plan's form (WORDS-DRAFT v2 §3c, §5; a batch's: coordinator-batch.test.ts),
 * third-party text quoted, and the bounds. What regresses if one fails: a reminder that no longer
 * picks its notice, a recap whose counts leave a thread out, a
 * duration the commands misread.
 */
import { expect, test } from "bun:test";
import {
  COORDINATOR_MADE_NOTE,
  COORDINATOR_REMINDER_NOTICE,
  COORDINATOR_WATCH_NOTICE,
  coordinatorDuration,
  coordinatorDurationWords,
  coordinatorRecap,
  coordinatorReminderLine,
  coordinatorWatchNoticeOf,
} from "./coordinator-watch-words";
import { coordinatorWakeOf } from "./coordinator-words";
import { INBOX_MOVED_WAKE_INSTRUCTION, inboxWakeText } from "./connection";

const quill = { id: "msg_01QUILL", name: "Fix broken links in the guides", agent: "Claude Code", project: "quill-docs", steps: { done: 4, total: 5 } };

test("a reminder's line, and its notice; its time in the local form --at was typed in; one on a thread no longer held says it was dropped", () => {
  const line = coordinatorReminderLine({ id: "rem_7k2", note: "tell Charlie the links fix is out", hit: { thread: quill, detail: "had #212 merged" }, at: null });
  expect(line).toBe('Reminder rem_7k2: "Fix broken links in the guides" (msg_01QUILL) had #212 merged. Your note: tell Charlie the links fix is out.');
  expect(coordinatorWatchNoticeOf(line)).toBe(COORDINATOR_REMINDER_NOTICE);
  // `--at 2026-12-04T09:00` typed in New York is kept as 14:00 UTC; the wake names the time as it was typed.
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    expect(coordinatorReminderLine({ id: "rem_9p4", note: null, hit: null, at: "2026-12-04T14:00:00.000Z" })).toBe("Reminder rem_9p4: the time you set (2026-12-04T09:00) has come.");
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  expect(coordinatorReminderLine({ id: "rem_9p5", note: "check the harbor dry run", hit: null, at: null, dropped: "msg_01HARBOR" })).toBe("Reminder rem_9p5: dropped, because you no longer coordinate msg_01HARBOR. Your note: check the harbor dry run.");
});

test("the recap is the plan's line: a thread done or not known is left out of the counts, never called 'not known'", () => {
  expect(coordinatorRecap({ states: ["needs_person", "needs_person", "stuck", "unknown", "done", "merged"], started: { open: 4 }, reminders: 2 })).toBe(
    "[Threads you coordinate now: 2 need the person, 1 stuck, 0 working, 0 in review, 1 merged or shipped. 4 started threads open. 2 reminders set. Each one: plannotator inbox coordinator list]",
  );
  // None open: the help command, since a list would show nothing.
  expect(coordinatorRecap({ states: [], started: { open: 0 }, reminders: 1 })).toBe("[Threads you coordinate now: none open. 0 started threads open. 1 reminder set. Help: plannotator inbox coordinator --help]");
});

test("the note that the chat was just made a coordinator wakes it as the Inbox's notice, its words whole, never a watch change", () => {
  const wake = coordinatorWakeOf({ coordinator_note: { kind: "watch" } }, COORDINATOR_MADE_NOTE, "Codex")!;
  expect(wake.notice).toBe(INBOX_MOVED_WAKE_INSTRUCTION);
  expect(inboxWakeText({ id: "msg_01NOTE", thread_id: "msg_01CHAT", subject: "Release desk", body: wake.body, moved: wake.moved, notice: wake.notice }).split("\n")).toEqual([
    "Plannotator Inbox: Release desk (msg_01NOTE)",
    INBOX_MOVED_WAKE_INSTRUCTION,
    "",
    ...COORDINATOR_MADE_NOTE.split("\n"),
    "",
    "[thread msg_01CHAT]",
  ]);
  // A batch still takes its own line.
  expect(coordinatorWakeOf({ coordinator_note: { kind: "watch" } }, "Batch since 09:00: x", "Codex")!.notice).toBe(COORDINATOR_WATCH_NOTICE);
});

test("durations as the commands take and print them", () => {
  expect([coordinatorDuration("90s"), coordinatorDuration("45m"), coordinatorDuration("3h"), coordinatorDuration("2d"), coordinatorDuration("3 h"), coordinatorDuration("-1m")]).toEqual([90_000, 2_700_000, 10_800_000, 172_800_000, null, null]);
  expect([coordinatorDurationWords(1_800_000), coordinatorDurationWords(7_200_000), coordinatorDurationWords(90_000)]).toEqual(["30m", "2h", "90s"]);
});
